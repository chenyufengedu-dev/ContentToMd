import { validRange, type MediaRange } from './audio'
import { TIMING, type Cue } from './transcript'

interface ReplaySource {
  text: string
  media: string
  size: number
  range?: MediaRange
}

/** 提取内容只保存用户确认的正文。仅分段或空白变化时，按原顺序重排 UTF-16 位置。 */
export function timingForText(original: string, text: string, timing?: Cue[]): Cue[] | undefined {
  if (!timing?.length || !text.trim()) return
  if (original === text) return timing
  if (original.replace(/\s/g, '') !== text.replace(/\s/g, '')) return
  const positions = new Uint32Array(original.length + 1)
  let j = 0
  for (let i = 0; i < original.length; i++) {
    while (j < text.length && /\s/.test(text[j])) j++
    positions[i] = j
    if (!/\s/.test(original[i])) j++
  }
  positions[original.length] = text.length
  const move = (s: Cue) => ({ from: positions[s.from], to: positions[s.to], start: s.start, end: s.end })
  return timing.map((s) => ({ ...move(s), words: s.words?.map(move) }))
}

// 时间已经是原片秒数。只保存通过校验的数字，不把转写、文件名或整理请求写进回听附件。
function checked(source: ReplaySource, value: unknown) {
  if (!source.text.trim() || !source.media || !(source.size > 0) || !validRange(source.range)) return
  if (!Array.isArray(value) || !value.length || value.length > source.text.length) return
  let words = 0
  for (const cue of value) {
    if (!cue || typeof cue !== 'object' || Array.isArray(cue)) return
    if (cue.words !== undefined) {
      if (!Array.isArray(cue.words)) return
      words += cue.words.length
      if (words > source.text.length) return
    }
  }
  const result = TIMING.safeParse(value)
  if (!result.success || !result.data.length) return
  let offset = 0
  let until = source.range?.start ?? 0
  for (const s of result.data) {
    if (
      s.from < offset ||
      s.to <= s.from ||
      s.to > source.text.length ||
      s.start < until ||
      s.end <= s.start ||
      (source.range && s.end > source.range.end)
    )
      return
    offset = s.to
    until = s.end
  }
  return result.data
}

async function signature({ text, media, size, range }: ReplaySource, cues: unknown) {
  const path = media.replace(/^(?:\.\.?\/)+/, '').normalize()
  const payload = JSON.stringify([text, path, size, range?.start, range?.end, cues])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

// 与 read_cover 单次分块读取上限一致。极长录音优先保留句子时间。
const MAX_BYTES = 4 * 1024 * 1024
export async function encodeReplay(source: ReplaySource, timing: Cue[]) {
  let cues = checked(source, timing)
  if (!cues) return
  if (JSON.stringify(cues).length + 128 > MAX_BYTES)
    cues = cues.map(({ from, to, start, end }) => ({ from, to, start, end }))
  const raw = JSON.stringify({ v: 1, cues, key: await signature(source, cues) })
  if (raw.length <= MAX_BYTES) return raw
}

export async function decodeReplay(source: ReplaySource, raw: string) {
  if (raw.length > MAX_BYTES) return
  try {
    const data = JSON.parse(raw)
    if (data?.v !== 1 || typeof data.key !== 'string') return
    if (data.key === (await signature(source, data.cues))) return checked(source, data.cues)
  } catch {
    // 同步未完成或附件已损坏时照常打开原稿。
  }
}
