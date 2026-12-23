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

/**
 * 官方解析待办和编号列表时，按固定字数切掉下面各行的缩进，遇到 Tab 或 1 个空格会把正文、代码切掉。
 * 解析前先把缩进整理成切得准的宽度；原文另外按行取回。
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
  let owner: { cut: number; shift?: number } | undefined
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
      push(' '.repeat(fence.target) + body, i)
      if (new RegExp(`^ {0,3}${fence.mark}+\\s*$`).test(body)) fence = undefined
      continue
    }
    let aligned = width
    if (marker) owner = { cut: marker[1].length + marker[2].length }
    else if (owner && width) {
      // 列表项下面的内容，官方只把第一行的缩进去干净，后面几行会多出空格、错开一层，太深的还会被当成代码。
      // 整体左移，让第一行正好对齐到会切掉的宽度
      owner.shift ??= Math.max(0, width - owner.cut)
      aligned = Math.max(Math.min(width, owner.cut), width - owner.shift)
    }
    aligned = Math.ceil(aligned / step) * step
    const text = marker ? expanded.slice(marker[0].length) : expanded.slice(width)
    const mark = /^(`{3,}|~{3,})/.exec(text)?.[1]
    if (mark && marker && step === 1) {
      // 「1. ```」官方会当成普通文字，挪到下一行才认得出是代码块
      push(expanded.slice(0, marker[0].length), i)
      push(' '.repeat(owner!.cut) + text, i)
      fence = { mark, lead: '', width: marker[0].length, target: owner!.cut }
      continue
    }
    push(' '.repeat(aligned) + expanded.slice(width), i)
    if (mark && !marker) fence = { mark, lead, width, target: aligned }
  }
  return { lines: out, from }
}
