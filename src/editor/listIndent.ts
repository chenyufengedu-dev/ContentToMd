/** 开头的空白展开成空格，Tab 对齐到 4 格 */
function expandLead(line: string): string {
  const lead = /^[ \t]*/.exec(line)![0]
  if (!lead.includes('\t')) return line
  let width = 0
  for (const c of lead) width = c === '\t' ? (Math.floor(width / 4) + 1) * 4 : width + 1
  return ' '.repeat(width) + line.slice(lead.length)
}

/** 去掉代码块里一行开头属于缩进的部分，多出来的空白是代码自己的，原样留下 */
function stripLead(line: string, lead: string, width: number): string {
  if (lead && line.startsWith(lead)) return line.slice(lead.length)
  const expanded = expandLead(line)
  return expanded.slice(Math.min(width, expanded.length - expanded.trimStart().length))
}

/** 代码里长得像编号项的行前面加的记号，免得官方把代码块拆成列表；整篇解析完由 dropGuard 去掉。这个字符 Unicode 规定不用于正常文字 */
const GUARD = '\uFDD0'

/** 一行开头连续的列表符号，如「- 」「1. 」「- [ ] 」 */
const MARKERS = /^(?:(?:[-+*]|\w+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)+/

/** 整篇解析完后去掉记号。要原地改：解析途中段落里的文字还没填好，复制会丢掉它们 */
export function dropGuard(value: unknown): void {
  if (!value || typeof value !== 'object') return
  const node = value as Record<string, unknown>
  for (const key of Object.keys(node)) {
    const v = node[key]
    if (typeof v === 'string') {
      if (v.includes(GUARD)) node[key] = v.replaceAll(GUARD, '')
    } else dropGuard(v)
  }
}

/** 符号后面直接跟代码块时，下面各行去掉多少缩进：看结尾的 ``` 在哪；比符号后面还浅的，按 near 算 */
function codeWidth(lines: string[], from: number, mark: string, near: number, far: number): number {
  const end = lines.slice(from).find((line) => new RegExp(`^\\s*${mark}+\\s*$`).test(line))
  const lead = end === undefined ? 0 : /^ */.exec(expandLead(end))![0].length
  return lead >= far ? lead : near
}

/**
 * 官方解析待办和编号列表时，按固定字数切掉下面各行的缩进，遇到 Tab 或 1 个空格会把正文、代码切掉；
 * 编号项的缩进前深后浅时，还会漏掉其中几项。解析前先把缩进整理好；原文另外按行取回。
 * @param item 列表项的写法，第 1、2 组分别是缩进和符号
 * @param step 缩进必须是它的倍数（待办每层固定切 2 格），1 表示不要求
 * @returns 整理后的各行，以及每一行来自原文第几行
 */
export function alignListIndent(src: string, item: RegExp, step: number): { lines: string[]; from: number[] } {
  const lines = src.split('\n')
  const out: string[] = []
  const from: number[] = []
  const push = (line: string, i: number) => {
    out.push(line)
    from.push(i)
  }
  let fence: { mark: string; lead: string; width: number; target: number } | undefined
  let blank = false
  // 当前这一行外面的各层列表项：原来的缩进、下面的内容会切掉多少、自己移了多少、内容再左移多少
  const owners: { raw: number; cut: number; moved: number; shift?: number }[] = []
  // 编号项各层的缩进：原文里的，和整理后的
  const levels: { raw: number; to: number }[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) {
      blank = true
      push(line, i)
      continue
    }
    const lead = /^[ \t]*/.exec(line)![0]
    const expanded = expandLead(line)
    const width = expanded.length - expanded.trimStart().length
    const marker = fence ? null : item.exec(expanded)
    // 顶格的普通内容：在空行后面，或代码块没有结尾，都说明列表到这里就结束了，后文照原样
    if (!lead && !marker && (blank || fence)) {
      for (let k = i; k < lines.length; k++) push(lines[k], k)
      break
    }
    blank = false
    if (fence) {
      const body = stripLead(line, fence.lead, fence.width)
      const guard = step === 1 && item.test(body) ? GUARD : ''
      push(' '.repeat(fence.target) + guard + body, i)
      if (new RegExp(`^ {0,3}${fence.mark}+\\s*$`).test(body)) fence = undefined
      continue
    }
    // 回到外层时，接着用外层的移法，同级的内容才会对齐
    let left: (typeof owners)[number] | undefined
    while (owners.length && owners.at(-1)!.raw >= width) left = owners.pop()
    if (!marker && !owners.length && left) owners.push(step === 1 ? left : { ...left, moved: 0 })
    const owner = owners.at(-1)
    let aligned = width
    if (owner && width) {
      // 列表项下面的内容，官方只把第一行的缩进去干净，后面几行会多出空格、错开一层，太深的还会被当成代码。
      // 整体左移，让第一行正好对齐到会切掉的宽度
      const w = Math.max(1, width + owner.moved)
      owner.shift ??= Math.max(0, w - owner.cut)
      aligned = Math.max(Math.min(w, owner.cut), w - owner.shift)
    }
    if (marker) {
      if (step === 1) {
        // 比上一层浅、又不和任何一层对齐的，算最近那一层的同级项
        let last: { raw: number; to: number } | undefined
        while (levels.length && levels.at(-1)!.raw > width) last = levels.pop()
        if (last && levels.at(-1)?.raw !== width) levels.push({ raw: width, to: last.to })
        else if (levels.at(-1)?.raw !== width)
          levels.push({ raw: width, to: Math.max(aligned, (levels.at(-1)?.to ?? -1) + 1) })
        aligned = levels.at(-1)!.to
      }
      // 先凑成倍数再记下移了多少，下面的内容才会跟着移
      aligned = Math.ceil(aligned / step) * step
      owners.push({ raw: width, cut: aligned + marker[2].length, moved: aligned - width })
    }
    aligned = Math.ceil(aligned / step) * step
    const text = expanded.slice(marker ? marker[0].length : width)
    const mark = /^(`{3,}|~{3,})/.exec(text)?.[1]
    if (mark && marker) {
      // 「1. ```」「- [ ] ```」官方会当成普通文字，挪到下一行才认得出是代码块
      const target = Math.ceil(owners.at(-1)!.cut / step) * step
      push(' '.repeat(aligned) + expanded.slice(width, marker[0].length), i)
      push(' '.repeat(target) + text, i)
      const far = marker[0].length
      fence = {
        mark,
        lead: '',
        width: codeWidth(lines, i + 1, mark, step === 1 ? far : width + 2, far),
        target,
      }
      continue
    }
    push(' '.repeat(aligned) + expanded.slice(width), i)
    if (marker) continue
    const inner = MARKERS.exec(text)?.[0].length ?? 0
    const open = /^(`{3,}|~{3,})/.exec(text.slice(inner))?.[1]
    if (open) fence = { mark: open, lead: inner ? '' : lead, width: width + inner, target: aligned + inner }
  }
  return { lines: out, from }
}
