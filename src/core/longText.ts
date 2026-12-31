// 长文的处理策略（2026-10-22 用《三体》片段实测后定的，见 docs/进度.md）：
// 要点提炼一次装整段，最多 10 万字；原文精修要把全文重写一遍，一次装太长会被 AI 悄悄改成摘要，
// 所以分成每块约 3000 字、同时最多 3 块并行精修，最多 5 万字（更长的要等太久）
import type { Mode } from './note'
import { exampleBoundary } from './modelPrivacy'

export const MAX_CHARS: Record<Mode, number> = {
  要点提炼: 100000,
  原文精修: 50000,
  视觉收藏: 100000,
  提取内容: 100000,
}

/** 原文精修：不超过这个字数就一次整理，超过了才分块 */
export const REFINE_SINGLE_MAX = 4000
/** 分块时每块约多少字 */
export const REFINE_CHUNK = 3000
/** 分块精修同时最多跑几块 */
export const CONCURRENCY = 3

const wan = (n: number) => `${n / 10000} 万字`

/** 这份文字对这种整理方式太长时，返回给用户看的说明；没问题返回 null */
export function lengthProblem(mode: Mode, chars: number): string | null {
  const max = MAX_CHARS[mode]
  if (chars <= max) return null
  const n = chars.toLocaleString()
  if (mode === '原文精修')
    return `原文精修最多 ${wan(max)}，当前 ${n} 字。请改用要点提炼（最多 ${wan(MAX_CHARS.要点提炼)}），或拆分内容。`
  return `内容超过 ${wan(max)}（当前 ${n} 字），请拆分后导入。`
}

const WAIT = (time: string) => `预计约 ${time}，实际耗时取决于内容和服务响应。`

/** 告诉用户要等多久；没有文字时不提示。原文精修按每块 3000 字、同时 3 块、每轮约 30 秒估；短内容按实测 */
export function estimateWait(mode: Mode, chars: number): string | null {
  if (!chars) return null
  if (chars <= REFINE_CHUNK) return WAIT('10～30 秒')
  if (mode === '原文精修') {
    const rounds = Math.ceil(Math.ceil(chars / REFINE_CHUNK) / CONCURRENCY)
    return WAIT(rounds === 1 ? '30～60 秒' : `${Math.max(1, Math.round((rounds * 30) / 60))} 分钟`)
  }
  return WAIT(chars > 50000 ? '1～2 分钟' : '30～60 秒')
}
/** 几张图片一起整理，实测两张约 10～40 秒 */
export const estimateImageWait = (count: number) => WAIT(count > 4 ? '30～90 秒' : '10～40 秒')

/** 一整段特别长时在句子结尾拆开，攒到不超过 target；一句就超过 target 的硬切 */
function splitSentences(p: string, target: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const s of p.split(/(?<=[。！？!?…])/)) {
    if (cur && cur.length + s.length > target) {
      out.push(cur)
      cur = ''
    }
    cur += s
    while (cur.length > target) {
      const end = exampleBoundary(cur, target)
      out.push(cur.slice(0, end))
      cur = cur.slice(end)
    }
  }
  if (cur) out.push(cur)
  return out
}

/** 把各行按 target 装满；每一份前后都补上 head、foot，让代码块和表格各自完整 */
function wrapLines(lines: string[], head: string[], foot: string[], target: number): string[] {
  const room = Math.max(1, target - [...head, ...foot].join('\n').length - 2)
  const out: string[] = []
  let cur: string[] = []
  let length = 0
  const flush = () => {
    if (cur.length) out.push([...head, ...cur, ...foot].join('\n'))
    cur = []
    length = 0
  }
  for (const line of lines) {
    if (length + line.length + 1 > room) flush()
    cur.push(line)
    length += line.length + 1
  }
  flush()
  return out
}

/** 拆成不能从中间断开的小块：代码块、表格各算一块，其余一行一块 */
function splitBlocks(text: string, target: number): string[] {
  const lines = text.split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length;) {
    const fence = /^\s*(`{3,}|~{3,})/.exec(lines[i])?.[1]
    let end = i + 1
    if (fence) {
      const closing = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`)
      while (end < lines.length && !closing.test(lines[end])) end++
      // 没有结尾标记的不当成代码块，免得后面的正文全算进来
      if (end < lines.length) {
        const block = lines.slice(i, end + 1)
        if (block.join('\n').length <= target) out.push(block.join('\n'))
        else out.push(...wrapLines(block.slice(1, -1), [block[0]], [lines[end]], target))
        i = end + 1
        continue
      }
      end = i + 1
    } else if (lines[i].includes('|') && /^[\s|:-]*-[\s|:-]*$/.test(lines[end] ?? '') && lines[end].includes('|')) {
      while (end < lines.length && lines[end].includes('|')) end++
      const block = lines.slice(i, end)
      if (block.join('\n').length <= target) out.push(block.join('\n'))
      else out.push(...wrapLines(block.slice(2), block.slice(0, 2), [], target))
      i = end
      continue
    }
    out.push(...(lines[i].length > target ? splitSentences(lines[i], target) : [lines[i]]))
    i = end
  }
  return out
}

/** 按段落攒成每块约 target 字，段落、代码块和表格不拆开；单个段落比 target 还长时在句子结尾拆，代码块和表格在行间拆 */
export function splitTextChunks(text: string, target = REFINE_CHUNK): string[] {
  if (!text.trim()) return []
  const pieces = splitBlocks(text, target)
  const chunks: string[] = []
  let cur = ''
  for (const p of pieces) {
    if (!cur) cur = p
    else if (cur.length + 1 + p.length <= target) cur += `\n${p}`
    else {
      chunks.push(cur)
      cur = p
    }
  }
  if (cur) chunks.push(cur)
  return chunks
}

/** 精修的输出比原文短了四成以上，说明 AI 把它悄悄改成了摘要 */
export const isCondensed = (srcLen: number, outLen: number) => outLen < srcLen * 0.6

/** 同时最多跑 limit 个，结果按原来的顺序返回；有一个失败，后面没开始的不再开始，已经在跑的等它们做完（花了钱的结果不丢），再报错 */
export async function mapPool<T, R>(items: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  let failure: { error: unknown } | undefined
  const worker = async () => {
    while (!failure && next < items.length) {
      const i = next++
      try {
        out[i] = await fn(items[i], i)
      } catch (e) {
        failure ??= { error: e }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (failure) throw failure.error
  return out
}
