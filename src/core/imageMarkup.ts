import { parseFragment } from 'parse5'

export function imageWidth(value: string | undefined): number | undefined {
  const width = value && /^[1-9]\d*(?:px)?$/i.test(value) ? Number.parseInt(value) : undefined
  return Number.isSafeInteger(width) ? width : undefined
}

export function markdownImageAlt(alt: string) {
  const match = /^(.*)\|([1-9]\d*)$/.exec(alt)
  const width = imageWidth(match?.[2])
  return { alt: width ? (match?.[1] ?? alt) : alt, width }
}

export function readWikiImage(source: string) {
  const match = /^!\[\[([^\]|\r\n]+)(?:\|([1-9]\d*))?\]\]/.exec(source)
  const path = match?.[1]
  if (!path || !/\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i.test(path)) return null
  return { path, width: imageWidth(match[2]), markup: match[0] }
}

/** 编辑器与导入前的缺图检查识别同一组 Obsidian 嵌入。 */
export const wikiImageTokenizer = {
  name: 'image',
  level: 'inline' as const,
  start: (src: string) => src.indexOf('![['),
  tokenize(src: string) {
    const wiki = readWikiImage(src)
    return wiki ? { type: 'image', href: wiki.path, raw: wiki.markup, wiki: true, width: wiki.width } : undefined
  },
}

/** 只认一个简单的图片标签，其他 HTML 仍由源码编辑器保留。 */
export function readImageHtml(html: string) {
  if (!/^<img[\s>]/i.test(html.trim())) return null
  const [image, other] = parseFragment(html.trim()).childNodes
  if (other || !image || !('tagName' in image) || image.tagName !== 'img') return null
  if (image.attrs.some(({ name }) => !['src', 'alt', 'width', 'title', 'style'].includes(name))) return null
  const attrs = Object.fromEntries(image.attrs.map(({ name, value }) => [name, value]))
  const width = imageWidth(attrs.width)
  const zoom =
    attrs.style === undefined ? undefined : Number(/^\s*zoom:\s*(\d+(?:\.\d+)?)%\s*;?\s*$/i.exec(attrs.style)?.[1])
  if (
    !attrs.src ||
    (attrs.width !== undefined && width === undefined) ||
    (zoom !== undefined && (!Number.isFinite(zoom) || zoom <= 0))
  )
    return null
  return { src: attrs.src, alt: attrs.alt ?? '', title: attrs.title, width, zoom }
}

export function imageFilePath(src: string): string {
  try {
    return decodeURIComponent(src)
  } catch {
    // 旧 Markdown 也可能直接引用文件名中的百分号。
    return src
  }
}

export function rebaseImageHtml(html: string, rebase: (path: string) => string): string {
  const parsed = readImageHtml(html)
  if (!parsed) return html
  const original = imageFilePath(parsed.src)
  const path = rebase(original)
  if (path === original) return html
  const [image] = parseFragment(html, { sourceCodeLocationInfo: true }).childNodes.filter((node) => 'tagName' in node)
  const src = image?.sourceCodeLocation?.attrs?.src
  if (!src) return html
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  return html.slice(0, src.startOffset) + `src="${encoded}"` + html.slice(src.endOffset)
}

function altAttribute(alt: string) {
  const caption = alt.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `alt="${caption}"`
}

/** 为已有的 Typora 图片补图注，保留原有的缩放比例和标题。 */
export function addImageCaption(html: string, caption: string) {
  if (readImageHtml(html)?.alt !== '') return html
  const [image] = parseFragment(html, { sourceCodeLocationInfo: true }).childNodes.filter((node) => 'tagName' in node)
  const alt = image?.sourceCodeLocation?.attrs?.alt
  const attr = altAttribute(caption.replace(/\s+/g, ' ').trim())
  return alt
    ? html.slice(0, alt.startOffset) + attr + html.slice(alt.endOffset)
    : html.replace(/<img/i, (tag) => tag + ' ' + attr)
}

export function sizedImageHtml(path: string, alt: string, width: number): string {
  const src = path.split('/').map(encodeURIComponent).join('/')
  return `<img src="${src}" ${altAttribute(alt)} width="${width}" />`
}
