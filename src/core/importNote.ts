// 导入笔记：用户在别处写好的 Markdown，正文原样收进收藏库，只让 AI 补标题、领域、标签等（方案 F38）
import { imageFilePath } from './imageMarkup'
import { INLINE_IMAGE_FILE_PREFIX, rebaseBodyAttachments } from './note'

export interface ImportedFacts {
  /** 笔记自带的标题（开头的一级标题或属性里的 title），没有时为空，由 AI 起 */
  title: string
  tags: string[]
  keywords: string[]
}

/** 正文开头的一级标题当作标题，从正文里拿掉（标题由软件单独写） */
export function takeLeadingTitle(body: string): { title: string; body: string } {
  const match = /^\s*#[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/.exec(body)
  if (!match) return { title: '', body }
  return { title: match[1].trim(), body: body.slice(match[0].length).replace(/^\s*\n/, '') }
}

/** 本机图片：不是网址、data:、也不是收藏库根目录写法；Windows 盘符路径算本机 */
export const isLocalPath = (path: string) => /^[a-z]:[\\/]/i.test(path) || !/^[a-z][a-z0-9+.-]*:/i.test(path)

const IMPORT_IMAGE_MIME: Record<string, string> = {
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

/** 导入图片时按扩展名补 MIME 类型（SVG 缺少 image/svg+xml 会在 <img> 里显示空白） */
export function imageMimeType(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(imageFilePath(path))?.[1]?.toLowerCase()
  return (ext && IMPORT_IMAGE_MIME[ext]) || ''
}

/**
 * 正文里引用的本机图片读出来，换成占位链接（保存时写进附件，链接改成真实路径）；读不到的保持原样
 */
export async function collectBodyImages(
  body: string,
  read: (path: string) => Promise<Blob>,
): Promise<{ body: string; images: { src: string; file: File }[] }> {
  const paths = new Set<string>()
  rebaseBodyAttachments(body, (path) => (isLocalPath(path) && paths.add(path), path), true)
  const replaced = new Map<string, string>()
  const images: { src: string; file: File }[] = []
  for (const path of paths) {
    const file = imageFilePath(path)
    const name = file.split(/[\\/]/).pop() ?? 'image'
    const ext = /\.[a-z0-9]+$/i.exec(name)?.[0] ?? ''
    try {
      const blob = await read(file)
      const src = `附件/${INLINE_IMAGE_FILE_PREFIX}${crypto.randomUUID()}${ext}`
      images.push({ src, file: new File([blob], name, { type: blob.type }) })
      replaced.set(path, src)
    } catch {
      // 找不到的图片留着原链接，编辑页显示成失效图片
    }
  }
  return { body: rebaseBodyAttachments(body, (path) => replaced.get(path) ?? path, true), images }
}

/** 笔记自带的标签、关键词排在前面，AI 补的跟在后面，去重后限量 */
export const mergeLabels = (own: string[], suggested: string[], max: number) =>
  [...new Set([...own, ...suggested].map((x) => x.trim()).filter(Boolean))].slice(0, max)

/** 正文里引用的本机图片路径（去重），用来提示「笔记里有几张本机图片」 */
export function localImagePaths(body: string): string[] {
  const paths = new Set<string>()
  rebaseBodyAttachments(body, (path) => (isLocalPath(path) && imageMimeType(path) && paths.add(path), path), true)
  return [...paths]
}
