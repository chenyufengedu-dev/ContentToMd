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
  let at = 0
  let col = 0
  for (; col < width && /[ \t]/.test(line[at] ?? ''); at++)
    col = line[at] === '\t' ? (Math.floor(col / 4) + 1) * 4 : col + 1
  if (col <= width) return line.slice(at)
  // 一个 Tab 横跨在分界上，只能换成空格再切
  const expanded = expandLead(line)
  return expanded.slice(Math.min(width, expanded.length - expanded.trimStart().length))
}

/** 代码里长得像编号项的行前面加的记号，免得官方把代码块拆成列表；整篇解析完由 dropGuard 去掉。这个字符 Unicode 规定不用于正常文字 */
const GUARD = '\uFDD0'
/**
 * 更深一层的编号行前面加的记号。官方不管它在谁下面，一律挂到外层编号上，后面平级的圆点还会并进它里面；
 * 加了记号就只当成这一项的内容，解析到里层时再按列表处理。前面的「>」让官方知道正文到这里断开
 */
const NESTED = `>${GUARD}`
/** 解析里层内容前去掉这两种记号 */
export const dropGuards = (src: string) => src.replaceAll(NESTED, '').replaceAll(GUARD, '')
/** 圆点列表的代码里暂时代替 Tab 的字符：官方会把列表里的 Tab 都换成空格，整篇解析完再换回来 */
const TAB = '\uFDD1'

/** 一行开头连续的列表符号，如「- 」「1. 」「- [ ] 」 */
const MARKERS = /^(?:(?:[-+*]|\w+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)+/

/** 整篇解析完后去掉记号。要原地改：解析途中段落里的文字还没填好，复制会丢掉它们 */
export function dropGuard(value: unknown): void {
  if (!value || typeof value !== 'object') return
  const node = value as Record<string, unknown>
  for (const key of Object.keys(node)) {
    const v = node[key]
    if (typeof v === 'string') {
      if (v.includes(GUARD) || v.includes(TAB)) node[key] = dropGuards(v).replaceAll(TAB, '\t')
    } else dropGuard(v)
  }
}

/** 圆点列表里代码自己的 Tab 换成记号，缩进用的不换；字数不变，官方按字数往后读 */
export function guardCodeTabs(src: string): string {
  if (!src.includes('\t')) return src
  const lines = src.split('\n')
  let fence: { end: RegExp; lead: string; width: number; from: number } | undefined
  const widthOf = (line: string) => /^ */.exec(expandLead(line))![0].length
  // 最外层的当前这一项，内容从第几格开始
  let inside = Infinity
  for (const [i, line] of lines.entries()) {
    if (fence) {
      if (!fence.end.test(line)) continue
      // 没有结尾，或有一行缩进不够时不换：官方要靠行首的 Tab 判断列表到哪里结束
      const whole = lines.slice(fence.from, i + 1).every((code) => !code.trim() || widthOf(code) >= inside)
      for (let k = fence.from; whole && k < i; k++) {
        const body = stripLead(lines[k], fence.lead, fence.width)
        if (lines[k].endsWith(body))
          lines[k] = lines[k].slice(0, lines[k].length - body.length) + body.replaceAll('\t', TAB)
      }
      fence = undefined
      continue
    }
    // 空行后面顶格的普通内容，说明列表到这里就结束了
    if (/^\S/.test(line) && !MARKERS.test(line) && i > 0 && !lines[i - 1].trim()) break
    const lead = /^[ \t]*/.exec(line)![0]
    const text = line.slice(lead.length)
    const inner = MARKERS.exec(text)?.[0].length ?? 0
    const width = widthOf(line)
    if (inner && width < inside) inside = width + /^\S+/.exec(text)![0].length + 1
    const mark = /^(`{3,}|~{3,})/.exec(text.slice(inner))?.[1]
    if (mark)
      fence = {
        end: new RegExp(`^\\s*${mark}+\\s*$`),
        lead: inner ? '' : lead,
        width: width + inner,
        from: i + 1,
      }
  }
  return lines.join('\n')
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
  // 这一层编号的缩进，比它深的编号留给里层解析；前深后浅的，跟着变浅
  let level = Infinity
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
    const found = fence ? null : item.exec(expanded)
    const marker = width > level ? null : found
    // 顶格的普通内容：在空行后面，或代码块没有结尾，都说明列表到这里就结束了，后文照原样
    if (!lead && !marker && (blank || fence)) {
      for (let k = i; k < lines.length; k++) push(lines[k], k)
      break
    }
    blank = false
    const listed = !fence && MARKERS.test(expanded.slice(width))
    // 和这层编号平级的圆点，不属于上一个编号项。顶格写官方才知道列表到这里结束，后文照原样
    if (step === 1 && listed && !found && width <= level) {
      push(expanded.slice(width), i)
      for (let k = i + 1; k < lines.length; k++) push(lines[k], k)
      break
    }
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
      const shift = Math.max(0, w - owner.cut)
      owner.shift ??= shift
      // 后面的列表项比第一行浅：它下面更深的内容改按它来移，才不会和它并成一层
      if (listed) owner.shift = Math.min(owner.shift, shift)
      aligned = Math.max(Math.min(w, owner.cut), w - owner.shift)
    }
    if (marker) {
      if (step === 1) {
        level = width
        aligned = 0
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
    push(' '.repeat(aligned) + (found && !marker ? NESTED : '') + expanded.slice(width), i)
    if (marker) continue
    const inner = MARKERS.exec(text)?.[0].length ?? 0
    const open = /^(`{3,}|~{3,})/.exec(text.slice(inner))?.[1]
    if (open) fence = { mark: open, lead: inner ? '' : lead, width: width + inner, target: aligned + inner }
  }
  return { lines: out, from }
}
