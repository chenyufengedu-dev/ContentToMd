// 导入笔记：用户在别处写好的 Markdown，正文原样收进收藏库，只让 AI 补标题、领域、标签等（方案 F38）
import { Marked } from 'marked'
import { redactLocalPaths } from './modelPrivacy'
import { imageFilePath, readImageHtml, wikiImageTokenizer } from './imageMarkup'
import { rebaseBodyAttachments, withoutThoughtMetadata } from './note'

export interface ImportedFacts {
  /** 笔记自带的标题（开头的一级标题或属性里的 title），没有时为空，由 AI 起 */
  title: string
  tags: string[]
  keywords: string[]
  collectionThought?: string
}

/** 只认开头的一级标题。四格缩进是代码，结尾的井号前有空格才是标记。 */
export function takeLeadingTitle(body: string, keepHeading = false): { title: string; body: string } {
  const match = /^(?:[ \t]*\r?\n)* {0,3}#[ \t]+(.+)(?:\r?\n|$)/.exec(body)
  if (!match) return { title: '', body }
  const title = match[1]
    .trim()
    .replace(/[ \t]#+$/, '')
    .trimEnd()
  return { title, body: keepHeading ? body : body.slice(match[0].length).replace(/^\s*\n/, '') }
}

/** 本机图片：不是网址、data:、也不是收藏库根目录写法；Windows 盘符路径算本机 */
export const isLocalPath = (path: string) => /^[a-z]:[\\/]/i.test(path) || !/^[a-z][a-z0-9+.-]*:/i.test(path)

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ico: 'image/x-icon',
}

/** 按扩展名补图片的 MIME 类型（SVG 缺少 image/svg+xml 会在 <img> 里显示空白） */
export function imageMimeType(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(imageFilePath(path))?.[1]?.toLowerCase()
  return (ext && IMAGE_MIME[ext]) || ''
}

/** 笔记自带的标签、关键词排在前面，AI 补的跟在后面，去重后限量 */
export const mergeLabels = (own: string[], suggested: string[], max: number) =>
  [...new Set([...own, ...suggested].map((x) => x.trim()).filter(Boolean))].slice(0, max)

const imageParser = new Marked({
  extensions: [{ ...wikiImageTokenizer, tokenizer: wikiImageTokenizer.tokenize }],
})

/** 仅用于比较引用，不改笔记。相对路径开头的 .. 不能和当前目录混为一谈。 */
function imagePathKey(path: string) {
  const root = /^(?:[a-z]:)?\//i.exec(path)?.[0] ?? ''
  const parts: string[] = []
  for (const part of path.slice(root.length).split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.length && parts.at(-1) !== '..') parts.pop()
    else if (!root) parts.push(part)
  }
  return root + parts.join('/')
}

/** 只数正文实际嵌入的图片，不解析磁盘路径或读取外部文件。 */
export function localImagePaths(body: string): string[] {
  const paths = new Set<string>()
  imageParser.walkTokens(imageParser.lexer(body), (token) => {
    const src = token.type === 'image' ? token.href : token.type === 'html' ? readImageHtml(token.raw)?.src : undefined
    if (!src) return
    const path = imageFilePath(src).replaceAll('\\', '/')
    if (isLocalPath(path) && !path.startsWith('//') && imageMimeType(path)) paths.add(imagePathKey(path))
  })
  return [...paths]
}

/** 模型只收到脱敏的本地路径。保留它没带回的笔记附件，避免保存后被当成废弃文件清理。 */
export function keepBodyAttachments(before: string, after: string) {
  if (!before.includes('附件/') && !before.includes('%')) return after
  const keep = new Map<string, string>()
  function collect(body: string, old: boolean) {
    imageParser.walkTokens(imageParser.lexer(body), (token) => {
      const src =
        token.type === 'image' || token.type === 'link'
          ? token.href
          : token.type === 'html'
            ? readImageHtml(token.raw)?.src
            : undefined
      if (!src) return
      const path = imageFilePath(src)
      if (!/^(?:\.\.?\/)*附件\//.test(path)) return
      if (old) keep.set(path, token.raw)
      else keep.delete(path)
    })
  }
  collect(before, true)
  if (!keep.size) return after
  collect(after, false)
  return [after, ...keep.values()].join('\n\n')
}

/** 仅处理发给模型的副本，先处理完整 Markdown，再截断或分段。 */
export function modelText(input: string) {
  return redactLocalPaths(withoutLocalLinks(input))
}

/** 旧草稿按只隐藏链接的副本分段，恢复进度时需要核对当时的切法。 */
export function withoutLocalLinks(input: string) {
  const text = withoutThoughtMetadata(input)
  if (!text.includes(']') && !text.includes('<')) return text
  return (
    rebaseBodyAttachments(text, (path) => (isLocalPath(path) || /^file:/i.test(path) ? 'local-file' : path), true)
      // Obsidian 的嵌入和双链只留文件名。
      .replace(/\[\[[^[\]|\r\n]*[\\/]/g, '[[')
  )
}
