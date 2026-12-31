// 只从已经脱敏的副本中取材，不改写笔记正文。
export const EXCERPT_LIMIT = 12000
const GAP = '\n\n［中间有省略］\n\n'
const heading = /^(?: {0,3}#{1,6}[ \t]+|第[一二三四五六七八九十百千\d]+[章节篇]|[一二三四五六七八九十]+、)/m
const decision =
  /更正|修订|作废|撤销|取消|改为|变更|最终|决定|结论|生效|以此为准|\b(?:correction|decision|superseded|conclusion)\b/i
const condition =
  /总结|注意事项|例外|除非|仅限|只有|仅对|方可|才可|前提|不得|截止|\b(?:summary|exception|deadline|only if)\b/i

// 只在判断路径时跳过独立的日期、单价，摘录仍用原句。带目录或扩展名的数字不放行。
const dateOrRate =
  /(?<![\w./-])(?:(?:\d{4}\/)?(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])|\d+(?:\.\d+)?元\/[人次组件份天月年])(?![\w/-]|\.\S)/g

// 切点附近出现标题或结论时，前后都留出上下文。不能把“不取消”截成“取消”。
const cue = new RegExp(decision.source + '|' + condition.source, 'i')

/** 给分段汇总保留少量原句。优先留后文的修订，再按原序核对，避免截掉否定词。 */
export function mergeEvidence(sentences: string[]): string {
  const chosen = new Map<string, number>()
  let remaining = 600
  for (const pattern of [decision, condition]) {
    for (let i = sentences.length - 1; i >= 0 && chosen.size < 6; i--) {
      const sentence = sentences[i]
      if (sentence.length > Math.min(150, remaining) || chosen.has(sentence) || !pattern.test(sentence)) continue
      if (/<<<|>>>|file:|[\\/]/i.test(sentence.replace(dateOrRate, ''))) continue
      chosen.set(sentence, i)
      remaining -= sentence.length + 1
    }
  }
  return sentences.filter((s, i) => chosen.get(s) === i).join('\n')
}

function breakPoint(text: string, start: number, size: number) {
  const last = size - Math.min(80, Math.floor(size / 3))
  const marker = text.slice(start + last, start + size + 24).search(cue)
  const limit = marker >= 0 ? last + marker - 24 : size
  const part = text.slice(start, start + limit)
  for (let i = limit - 1; i >= size / 2; i--) {
    if ('。！？!?\n'.includes(part[i]) || (part[i] === '.' && part[i + 1] === ' ')) return i + 1
  }
  return /[\uD800-\uDBFF]$/.test(part) ? limit - 1 : limit
}

// 按原文位置切片，优先在段落或句末断开。特别长的文章缩短每片，给更多章节留位置。
function passages(text: string) {
  const sections = text.split(new RegExp('(?=' + heading.source + ')', 'm'))
  const size = text.length > 50000 ? 220 : 360
  const opening = Math.min(size, Math.max(96, Math.floor(6000 / sections.length)))
  const parts: string[] = []
  for (const section of sections) {
    for (let start = 0; start < section.length;) {
      const target = start === 0 ? opening : size
      const length = start + target >= section.length ? section.length - start : breakPoint(section, start, target)
      parts.push(section.slice(start, start + length))
      start += length
    }
  }
  return parts
}

export function importExcerpt(text: string): string {
  if (text.length <= EXCERPT_LIMIT) return text
  const parts = passages(text)
  const selected = new Set<number>()
  let remaining = EXCERPT_LIMIT

  // 同类候选太多时均匀选取，避免前几章耗完整篇预算。为每处跳读预留省略标记。
  function pick(indices: number[], budget: number) {
    if (budget <= 0) return
    const available = indices.filter((i) => !selected.has(i))
    const cost = available.reduce((n, i) => n + parts[i].length + GAP.length, 0)
    const stride = Math.max(1, cost / budget)
    for (let j = (stride - 1) / 2; j < available.length; j += stride) {
      const i = available[Math.floor(j)]
      const length = parts[i].length + GAP.length
      if (length > remaining || length > budget) continue
      selected.add(i)
      remaining -= length
      budget -= length
    }
  }

  const all = parts.map((_, i) => i)
  let offset = 0
  const edges = all.filter((i) => {
    const start = offset
    offset += parts[i].length
    return start < 1200 || offset > text.length - 1600
  })
  pick([0, parts.length - 1], EXCERPT_LIMIT)
  pick(edges, 4800)
  pick(
    all.filter((i) => decision.test(parts[i])),
    3600,
  )
  pick(
    all.filter((i) => condition.test(parts[i])),
    1400,
  )
  const chapters = all.filter((i) => heading.test(parts[i]))
  pick(chapters, remaining * 0.8)
  // 标题前一片就是前一章的收尾。
  pick(
    chapters.filter((i) => i > 0).map((i) => i - 1),
    remaining / 2,
  )
  pick(all, remaining)

  let result = ''
  for (const i of all) {
    if (!selected.has(i)) continue
    if (i && !selected.has(i - 1)) result += GAP
    result += parts[i]
  }
  return result
}
