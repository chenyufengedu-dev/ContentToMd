import { Node } from '@tiptap/core'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import type { Component } from 'vue'
import { imageFilePath, markdownImageAlt, readImageHtml, readWikiImage, sizedImageHtml } from '../core/imageMarkup'

export type ImageAttrs = {
  src: string
  alt: string
  width: number | null
  zoom: number | null
  wiki: boolean
  source: string
  /** 第一次调整大小或裁剪前的样子；有它才显示“恢复”，恢复时原样换回 */
  original: Omit<ImageAttrs, 'original'> | null
}

/** 调整大小或裁剪后的属性：记下第一次改之前的样子，供“恢复”用 */
export function editedImageAttrs(attrs: Record<string, unknown>, change: Partial<ImageAttrs>): ImageAttrs {
  const current = attrs as ImageAttrs
  const { original, ...before } = current
  return { ...current, zoom: null, ...change, original: original ?? before }
}

export function restoredImageAttrs(attrs: Record<string, unknown>): ImageAttrs {
  const current = attrs as ImageAttrs
  return current.original ? { ...current.original, original: null } : current
}

/**
 * 写回 Markdown：没改过的图原样写回（保留 Obsidian、Typora 等原来的写法）；
 * 改过的：Obsidian 图片写 ![[图|宽度]]，其他写各编辑器都认的 <img width>，没宽度时写标准 Markdown 图片
 */
export function imageMarkup(attrs: Record<string, unknown>): string {
  const a = attrs as ImageAttrs
  if (!a.original) return a.source
  if (a.wiki) return `![[${a.src}${a.width ? `|${Math.round(a.width)}` : ''}]]`
  const path = imageFilePath(a.src)
  if (a.width) return sizedImageHtml(path, a.alt, Math.round(a.width))
  const alt = a.alt.replace(/[[\]]/g, '')
  return `![${alt}](${/[\s()]/.test(path) ? `<${path}>` : path})`
}

export type ImageActions = {
  load: (src: string, wiki?: boolean) => Promise<Blob | undefined>
  /** 图片文件读不到时格子里写什么；不给时写“图片文件不存在” */
  missingLabel?: () => string
  /** 以下由确认页提供；不给时正文图片只显示，不带操作 */
  view?: Component
  open?: (url: string) => void
  copy?: (blob: Blob) => void
  /** 打开裁剪框；确认后返回裁好的新图在正文里的路径，取消返回 null */
  crop?: (blob: Blob) => Promise<string | null>
  /** 导入笔记里有缺失本机图片时，重选原笔记一次找回整篇缺失图片 */
  locateOrigin?: () => void
  /** 失效图片单张替换：选一张新图并返回正文占位路径，取消返回 null */
  replace?: (oldSrc: string) => Promise<string | null>
}

export const InlineImage = Node.create<ImageActions>({
  name: 'image',
  inline: true,
  group: 'inline',
  atom: true,
  // 整张图可以拖到别的位置（落在某个字后面）
  draggable: true,
  addOptions: () => ({ load: async () => undefined }),
  addAttributes: () => ({
    src: { default: '' },
    alt: { default: '' },
    width: { default: null },
    zoom: { default: null },
    wiki: { default: false },
    source: { default: '' },
    original: { default: null, rendered: false },
  }),
  parseHTML: () => [
    {
      tag: 'img',
      getAttrs(dom) {
        if (!(dom instanceof HTMLImageElement)) return false
        // 编辑器复制、剪切时会给图片加 data-pm-slice 等内部标记；去掉再认，粘贴回来的图才不会丢
        const clean = dom.cloneNode() as HTMLImageElement
        for (const name of clean.getAttributeNames()) if (name.startsWith('data-')) clean.removeAttribute(name)
        const parsed = readImageHtml(clean.outerHTML)
        if (!parsed) return false
        // 从 Obsidian 写法复制出来的图，粘贴回来仍写成 ![[图|宽度]]
        if (dom.dataset.wiki === 'true')
          return { ...parsed, wiki: true, source: `![[${parsed.src}${parsed.width ? `|${parsed.width}` : ''}]]` }
        return { ...parsed, source: clean.outerHTML }
      },
    },
  ],
  renderHTML: ({ node }) => [
    'img',
    { src: node.attrs.src, alt: node.attrs.alt, width: node.attrs.width, 'data-wiki': node.attrs.wiki ? 'true' : null },
  ],
  markdownTokenizer: {
    name: 'image',
    level: 'inline',
    start: (src) => src.indexOf('![['),
    tokenize(src) {
      const wiki = readWikiImage(src)
      return wiki ? { type: 'image', href: wiki.path, raw: wiki.markup, wiki: true, width: wiki.width } : undefined
    },
  },
  parseMarkdown: (token, helpers) =>
    helpers.createNode('image', {
      src: token.href,
      ...(token.wiki ? { wiki: true, width: token.width } : markdownImageAlt(token.text ?? '')),
      source: token.raw,
    }),
  renderMarkdown: (node) => (node.attrs ? imageMarkup(node.attrs) : ''),
  addNodeView() {
    if (this.options.view) return VueNodeViewRenderer(this.options.view)
    const load = this.options.load
    return ({ node }) => {
      const dom = document.createElement('span')
      dom.className = 'inline-note-image'
      const fallback = document.createElement('span')
      fallback.textContent = node.attrs.alt || '图片未加载'
      const image = document.createElement('img')
      image.hidden = true
      image.alt = node.attrs.alt
      if (node.attrs.width) image.width = node.attrs.width
      if (node.attrs.zoom) image.style.zoom = node.attrs.zoom + '%'
      image.addEventListener('load', () => {
        image.hidden = false
        fallback.hidden = true
      })
      dom.append(fallback, image)
      let disposed = false
      let url: string | undefined
      void load(node.attrs.src, node.attrs.wiki)
        .then((blob) => {
          if (disposed || !blob) return
          url = URL.createObjectURL(blob)
          image.src = url
        })
        .catch(() => {
          // 附件找不到时保留图片的说明和 Markdown 引用。
        })
      return {
        dom,
        destroy() {
          disposed = true
          if (url) URL.revokeObjectURL(url)
        },
      }
    }
  },
})
