import { z } from 'zod'
import { splitSentences, type Sentence } from './sourceMatch'

// from/to 是原稿里的 UTF-16 偏移；start/end 是整份媒体中的秒数。
const SPAN = z.object({
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
  start: z.number().nonnegative(),
  end: z.number().positive(),
})
type Span = z.infer<typeof SPAN>
export const TIMING = z.array(SPAN.extend({ words: z.array(SPAN).optional() }))
export type Cue = z.infer<typeof TIMING>[number]
export interface TranscriptRow extends Sentence {
  cue?: Cue
}

const PART = z.object({
  text: z.string().optional(),
  word: z.string().optional(),
  start: z.unknown(),
  end: z.unknown(),
  words: z.unknown().optional(),
})
const LETTERS = /[\p{L}\p{N}\p{M}]/gu

/** 顺序核对全文，不能用 indexOf 猜重复词的位置。标点和空格一直按原稿显示。 */
function align(text: string, raw: unknown, key: 'text' | 'word', duration: number) {
  if (!Array.isArray(raw) || !raw.length) return []
  const chars = [...text.matchAll(LETTERS)]
  let cursor = 0,
    lastEnd = 0
  const spans: Cue[] = []
  for (const part of raw) {
    const result = PART.safeParse(part)
    if (!result.success) return []
    const { start, end, words } = result.data
    const value = result.data[key]
    if (typeof value !== 'string') return []
    const first = cursor
    for (const m of value.matchAll(LETTERS)) {
      if (chars[cursor]?.[0] !== m[0]) return []
      cursor++
    }
    if (cursor === first) continue
    if (typeof start !== 'number' || typeof end !== 'number' || !(start >= lastEnd && end > start && end <= duration))
      continue
    lastEnd = end
    const from = first === 0 && key === 'text' ? 0 : chars[first].index
    const last = chars[cursor - 1]
    const to = key === 'word' ? last.index + last[0].length : (chars[cursor]?.index ?? text.length)
    const span: Cue = { from, to, start, end }
    if (key === 'text' && Array.isArray(words)) {
      const nested = align(text.slice(from, to), words, 'word', duration)
        .filter((w) => w.start >= start && w.end <= end)
        .map((w) => ({ ...w, from: w.from + from, to: w.to + from }))
      if (nested.length) span.words = nested
    }
    spans.push(span)
  }
  return cursor === chars.length ? spans : []
}

/** 只有完整对齐句首和句尾的词时间才能代替段时间。 */
function bySentence(text: string, words: Span[], segment?: Cue) {
  const cues: Cue[] = []
  const offset = segment?.from ?? 0
  const sentences = splitSentences(text.slice(offset, segment?.to))
  if (segment && sentences.length <= 1) return []
  let i = 0
  for (const s of sentences) {
    const from = offset + s.start,
      to = offset + s.end
    const first = i
    while (i < words.length && words[i].from < to) i++
    if (i === first) continue
    const leading = words[first],
      trailing = words[i - 1]
    if (leading.from < from || trailing.to > to) continue
    if (text.slice(from, leading.from).match(LETTERS) || text.slice(trailing.to, to).match(LETTERS)) continue
    cues.push({ from, to, start: leading.start, end: trailing.end, words: words.slice(first, i) })
  }
  // 一段内只有部分句子对齐时保留段时间，避免其余句子失去回听入口。
  return segment && cues.length !== sentences.length ? [] : cues
}

export function transcribeTiming(
  text: string,
  data: { segments?: unknown; words?: unknown },
  duration: number,
  offset: number,
  seconds: number,
): Cue[] {
  const segments = align(text, data.segments, 'text', duration)
  const words = align(text, data.words, 'word', duration)
  if (!segments.length && !words.length) return []
  let i = 0
  const shift = (s: Span): Span => ({
    from: s.from + offset,
    to: s.to + offset,
    start: s.start + seconds,
    end: s.end + seconds,
  })
  const cues = segments.length
    ? segments.flatMap((segment) => {
        const inside: Span[] = []
        while (i < words.length && words[i].from < segment.to) {
          const word = words[i++]
          if (
            word.from >= segment.from &&
            word.to <= segment.to &&
            word.start >= segment.start &&
            word.end <= segment.end
          )
            inside.push(word)
        }
        const matched = inside.length ? inside : segment.words
        if (!matched?.length) return [segment]
        const sentences = bySentence(text, matched, segment)
        return sentences.length ? sentences : [{ ...segment, words: matched }]
      })
    : bySentence(text, words)
  return cues.map((part) => {
    const cue: Cue = shift(part)
    if (part.words?.length) cue.words = part.words.map(shift)
    return cue
  })
}

/** 旧草稿和不完整的转写也保留全部可读文字。等待播放器读到时长后才允许跳转。 */
export function transcriptRows(text: string, timing: Cue[] | undefined, duration: number) {
  const rows: TranscriptRow[] = []
  let offset = 0,
    until = 0
  function plain(end: number) {
    for (const s of splitSentences(text.slice(offset, end)))
      rows.push({ ...s, start: s.start + offset, end: s.end + offset })
  }
  const result = TIMING.safeParse(timing)
  if (result.success)
    for (const cue of result.data) {
      if (
        cue.from < offset ||
        cue.to <= cue.from ||
        cue.to > text.length ||
        cue.start < until ||
        cue.end <= cue.start ||
        cue.end > duration
      )
        continue
      let previous = cue.from,
        last = cue.start
      if (cue.words)
        cue.words = cue.words.filter((w) => {
          if (
            w.from < previous ||
            w.to <= w.from ||
            w.to > cue.to ||
            w.start < last ||
            w.end <= w.start ||
            w.end > cue.end
          )
            return false
          previous = w.to
          last = w.end
          return true
        })
      plain(cue.from)
      rows.push({ text: text.slice(cue.from, cue.to), start: cue.from, end: cue.to, cue })
      offset = cue.to
      until = cue.end
    }
  plain(text.length)
  return rows
}

/** 对已按时间排序的可回听行二分查找。停顿期间不高亮下一句。 */
export function currentRow(timed: TranscriptRow[], seconds: number) {
  let low = 0,
    high = timed.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if ((timed[mid].cue?.start ?? Infinity) <= seconds) low = mid + 1
    else high = mid
  }
  const cue = timed[low - 1]?.cue
  return cue && seconds < cue.end ? low - 1 : -1
}
