import { searchPattern, type SearchArea, type SearchTarget } from '../core/library'

export interface NoteMatch {
  area: SearchArea
  element: HTMLElement
  text: string
  range?: Range
  offset: number
  length: number
  image?: number
}

// 一个词可能横跨多个加粗、链接和标注节点。用只读 Range 画高亮，不给编辑器插入标记。
function* matches(element: HTMLElement, area: SearchArea, pattern: RegExp, image?: number): Generator<NoteMatch> {
  const nodes: Text[] = []
  let text = ''
  if (element instanceof HTMLTextAreaElement) text = element.value
  else if (element instanceof HTMLImageElement) text = element.alt
  else {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text) || !node.length || node.parentElement?.closest('.heading-num,[aria-hidden="true"]'))
        continue
      nodes.push(node)
      text += node.data
    }
  }
  let index = 0,
    base = 0
  for (const m of text.matchAll(pattern)) {
    const offset = m.index
    let range: Range | undefined
    if (nodes.length) {
      while (base + nodes[index].length <= offset) base += nodes[index++].length
      range = new Range()
      range.setStart(nodes[index], offset - base)
      const end = offset + m[0].length
      while (base + nodes[index].length < end) base += nodes[index++].length
      range.setEnd(nodes[index], end - base)
    }
    yield { element, area, text, offset, length: m[0].length, range, image }
  }
}

export function noteMatches(root: HTMLElement, query: string, extracted: boolean): NoteMatch[] {
  const pattern = searchPattern(query)
  if (!pattern) return []
  const found: NoteMatch[] = []
  const scan = (selector: string, area: SearchArea) => {
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
      for (const m of matches(el, area, pattern)) found.push(m)
    }
  }
  scan('.title-line textarea', '标题')
  scan('.summary textarea', '摘要')
  for (const el of root.querySelectorAll<HTMLElement>('.pic[data-picture]')) {
    const img = el.querySelector('img')
    if (img && el.style.display !== 'none')
      for (const m of matches(img, '图片文字', pattern, Number(el.dataset.picture))) found.push(m)
  }
  scan('.body-raw,.tiptap :is(p,pre,h1,h2,h3,h4,h5,h6)', extracted ? '图片文字' : '正文')
  scan('.props .domain .value', '领域')
  for (const el of root.querySelectorAll<HTMLElement>('[data-note-field]')) {
    // 只有应用自己的模板为属性和原文标注区域，正文由上面的段落选择器处理。
    if (el.closest('.tiptap')) continue
    for (const m of matches(el, el.dataset.noteField as SearchArea, pattern)) found.push(m)
  }
  return found
}

export function targetIndex(found: NoteMatch[], target?: SearchTarget) {
  if (!target) return 0
  const same = (m: NoteMatch) => m.area === target.area && (!m.image || !target.image || m.image === target.image)
  if (target.text.includes('|')) {
    const rowText = (text: string) =>
      text
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean)
        .join(' ')
    const expected = rowText(target.text)
    const row = found.findIndex((m) => {
      const tr = same(m) && m.element.closest('tr')
      return (
        tr &&
        Array.from(tr.cells, (c) => c.textContent?.trim())
          .filter(Boolean)
          .join(' ') === expected
      )
    })
    if (row >= 0) return row
  }
  const exact = found.findIndex((m) => same(m) && m.text.trim() === target.text.trim())
  if (exact >= 0) return exact
  // 列表项、表格和软换行在编辑器里可能被拆分或合并。
  const part = found.findIndex((m) => {
    if (!same(m)) return false
    if (target.text.includes(m.text.trim())) return true
    const start = m.text.lastIndexOf(target.text, m.offset)
    return start >= 0 && m.offset < start + target.text.length
  })
  return part >= 0 ? part : Math.max(0, found.findIndex(same))
}

const ALL = 'note-find'
const CURRENT = 'note-current'

export function clearMatches() {
  if (typeof CSS === 'undefined' || !CSS.highlights) return
  CSS.highlights.delete(ALL)
  CSS.highlights.delete(CURRENT)
}
export function paintMatches(all: NoteMatch[], active?: NoteMatch) {
  clearMatches()
  if (!active || typeof Highlight === 'undefined' || typeof CSS === 'undefined' || !CSS.highlights) return
  const marks = new Highlight()
  for (const match of all) if (match.range && match !== active) marks.add(match.range)
  CSS.highlights.set(ALL, marks)
  if (active.range) CSS.highlights.set(CURRENT, new Highlight(active.range))
}
