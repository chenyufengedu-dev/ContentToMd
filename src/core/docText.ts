// F15、F16：读取 PDF 和 Word（.docx）里的文字，之后和 MD / TXT 一样整理（方案第 5 节、US7）。
// 两个库都只在放入这类文件时才加载，平时不占内存。PDF 用带兼容处理的 legacy 版：新版要求较新的浏览器内核，旧一点的 WebView2 会读不出
import type { PDFPageProxy } from 'pdfjs-dist'

export interface DocText {
  text: string
  /** PDF 的页数；Word 没有 */
  pages?: number
  /** 从 1 开始，按原始顺序记录没有文字层内容的页。 */
  emptyPages?: number[]
}

/** 超过这个字数提示“内容较长，整理可能需要更久、花费更多”（US7） */
export const LONG_TEXT_CHARS = 8000

/** PDF 的后台读取程序放在哪里由界面告诉我们（打包后是一个单独的文件）；不设置时库自己找 */
let pdfWorkerSrc = ''
export const setPdfWorker = (url: string) => (pdfWorkerSrc = url)

interface PdfLine {
  text: string
  y: number
  height: number
}

async function pageText(page: PDFPageProxy) {
  const view = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const lines: PdfLine[] = []
  let line: PdfLine | undefined
  for (const item of content.items) {
    if (!('str' in item)) continue
    if (!line && item.str.trim()) {
      const [, y] = view.convertToViewportPoint(item.transform[4], item.transform[5])
      line = { text: '', y, height: item.height }
      lines.push(line)
    }
    if (line) line.text += item.str
    if (item.hasEOL) line = undefined
  }

  const [first, second] = lines
  const last = lines.at(-1)
  const number = String(page.pageNumber)
  const footer = !!last && lines.length > 1 && last.y >= view.height * 0.9 && last.text.trim() === number
  let header = ''
  // 还要有独立正文。只有页码或重复的短页眉才参与相邻页核对，避免误删大字标题和正文数字。
  if (
    second &&
    lines.length > (footer ? 2 : 1) &&
    first.y >= 0 &&
    first.y <= view.height * 0.1 &&
    first.height > 0 &&
    first.height <= second.height &&
    second.y - first.y >= 1.6 * second.height
  ) {
    const title = first.text.trim()
    // 与下文同字号、同行距，或下一行像英文续句时，优先保留重复的句首。
    const third = footer && lines.length === 3 ? undefined : lines[2]
    const sameSpacing = third && third.y > second.y && second.y - first.y <= 1.1 * (third.y - second.y)
    const continuation = first.height === second.height && (sameSpacing || /^[a-z]/.test(second.text.trim()))
    if (title === number && !sameSpacing) header = 'page-number'
    else if (!continuation && title.length <= 48 && !STANDALONE.test(title) && !SENTENCE_END.test(title))
      header = 'text:' + title
  }
  // 只保留一页的排版数据。短标题前有明显留白时阻止跨行拼接。
  const text = lines
    .map(({ text, y, height }, i) => {
      const prev = lines[i - 1]
      const size = prev && Math.max(height, prev.height)
      return size > 0 && y - prev.y > 2 * size && text.trim().length < 12 && !/[\\/]/.test(prev.text)
        ? '\n' + text
        : text
    })
    .join('\n')
  return { text, header, top: first ? first.y / view.height : 0, footer }
}

/** 取出文字，按页面宽度硬换行的句子合并成段；没有文字的页（比如扫描页）是空的 */
export async function readPdf(buf: ArrayBuffer): Promise<DocText> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  if (pdfWorkerSrc) pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: 0 })
  const doc = await task.promise
  try {
    const pages: Awaited<ReturnType<typeof pageText>>[] = []
    const emptyPages: number[] = []
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await pageText(await doc.getPage(i))
      if (!page.text) emptyPages.push(i)
      pages.push(page)
    }
    const body = pages.map((page, i) => {
      let text = page.text
      const adjacent = [pages[i - 1], pages[i + 1]]
      if (page.header && adjacent.some((p) => p?.header === page.header && Math.abs(p.top - page.top) <= 0.01))
        text = text.slice(text.indexOf('\n') + 1).trimStart()
      if (page.footer && adjacent.some((p) => p?.footer)) text = text.slice(0, text.lastIndexOf('\n')).trimEnd()
      return text
    })
    return { text: mergeHardWraps(body.join('\n')), pages: doc.numPages, emptyPages }
  } finally {
    await task.destroy()
  }
}

/** 取出标题、段落和表格里的文字（不要图片和样式）。用浏览器版：能直接读内存里的文件内容 */
export async function readDocx(buf: ArrayBuffer): Promise<DocText> {
  const m = await import('mammoth/mammoth.browser')
  const r = await (m.default ?? m).extractRawText({ arrayBuffer: buf })
  return { text: r.value.trim() }
}

/** 短标题和数字也可能是课件正文，只有整份未读到文字才拦截。 */
export function isScanned(d: DocText): boolean {
  return !d.text.trim()
}

export function pageRanges(pages: number[]): string {
  const ranges: string[] = []
  for (let i = 0; i < pages.length; i++) {
    const first = pages[i]
    while (pages[i + 1] === pages[i] + 1) i++
    ranges.push(first === pages[i] ? String(first) : `${first}–${pages[i]}`)
  }
  return ranges.join('、')
}

const SENTENCE_END = /[。！？”」…!?.:：;；)）"]$/
const STANDALONE =
  /^(?:[-–—]?\s*\d+\s*[-–—]?|第\s*\d+\s*页|\d+\s*\/\s*\d+)$|^(?:第[一二三四五六七八九十百零〇\d]+[章节篇]|[一二三四五六七八九十百\d]+、|\d+[.．](?=\s|[\u3400-\u9fff])|\d+(?:\.\d+)+\.?\s+)/
const SHORT_HEADING = /^[\u3400-\u9fff]{3,8}$/
/** 不是可打印的 ASCII 字符（中文、全角标点等） */
const NON_ASCII = /[^ -~]/
const joinLines = (a: string, b: string) => (NON_ASCII.test(a.slice(-1)) || NON_ASCII.test(b[0]) ? '' : ' ')

/**
 * PDF 里的文字是按页面宽度硬换行的，句子被切成一行一行。把没写完的行接到下一行，
 * 句子结尾或很短的行（标题、页码）单独成段；中文直接接，英文接行时补一个空格
 */
export function mergeHardWraps(text: string): string {
  const paras: string[] = []
  let cur = ''
  const lines = text.split('\n')
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim()
    // 短行也可能是句尾或文件名的后半截。没有下文或上行含路径时，按原来的换行规则处理。
    const heading = SHORT_HEADING.test(line) && lines[i + 1]?.trim() && !/[\\/]/.test(cur)
    if (STANDALONE.test(line) || heading) {
      if (cur) paras.push(cur)
      paras.push(line)
      cur = ''
      continue
    }
    if (!line) {
      if (cur) paras.push(cur)
      cur = ''
      continue
    }
    cur = cur ? cur + joinLines(cur, line) + line : line
    if (SENTENCE_END.test(line) || line.length < 12) {
      paras.push(cur)
      cur = ''
    }
  }
  if (cur) paras.push(cur)
  return paras.join('\n')
}
