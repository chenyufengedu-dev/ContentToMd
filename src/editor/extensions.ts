// 确认页正文编辑器的扩展：所见即所得编辑，进出都是 Markdown（与笔记文件格式一致）
import StarterKit from '@tiptap/starter-kit'
import Paragraph from '@tiptap/extension-paragraph'
import { Markdown } from '@tiptap/markdown'
import type { marked } from 'marked'
import { TableKit } from '@tiptap/extension-table'
import { TaskItem } from '@tiptap/extension-list'
import { LinkedBlock } from './linkedBlock'
import { Callout } from './callout'
import { Highlight } from './highlight'
import { InlineImage, type ImageActions } from './inlineImage'
import { ImageCaret } from './imageCaret'
import { CjkStrong } from './cjkStrong'
import { createMarked, listExtensions } from './lists'
import { MarkdownPaste, type MarkdownPasteOptions } from './markdownPaste'
import { MermaidCodeBlock } from './mermaidBlock'
import { NumberedHeading } from './numberedHeading'
import { fixSpecialBlocks, preserveSyntaxExtensions } from './preserveMarkdown'

// 官方段落遇到“只有一张图”的段落会把图拆出来当独立块，那是给块级图片用的。
// 这里的图片是行内节点，拆出来文档结构就不合法（图在最后一段时整篇正文显示空白），所以仍包在段落里
const ImageParagraph = Paragraph.extend({
  parseMarkdown(token, helpers) {
    const tokens = token.tokens ?? []
    if (tokens.length === 1 && tokens[0].type === 'image')
      return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens))
    return this.parent?.(token, helpers) ?? []
  },
})

export const editorExtensions = (
  loadImage?: ImageActions['load'],
  imageActions?: Omit<ImageActions, 'load'>,
  onMarkdownPasted?: MarkdownPasteOptions['onFormatted'],
) => [
  // 保留已有 Markdown 的代码和链接；链接在编辑区只编辑，不直接打开。
  StarterKit.configure({
    underline: false,
    paragraph: false,
    heading: false,
    codeBlock: false,
    link: false,
    bulletList: false,
    listItem: false,
    orderedList: false,
    // 拖图片、拖文字时，落点显示一条主题色的竖线（默认是看不清的细灰线）
    dropcursor: { color: 'var(--accent)', width: 2, class: 'drop-cursor' },
  }),
  ...preserveSyntaxExtensions(),
  ImageParagraph,
  NumberedHeading,
  MarkdownPaste.configure({ onFormatted: onMarkdownPasted }),
  MermaidCodeBlock,
  // 默认共用一份全局解析规则，每开一篇笔记就多攒一份，越开越慢；每个编辑器单独用一份
  Markdown.configure({ marked: createMarked() as unknown as typeof marked }),
  CjkStrong,
  TableKit.configure({ table: { renderWrapper: true } }),
  ...listExtensions(),
  TaskItem.configure({ nested: true }),
  LinkedBlock,
  Callout,
  Highlight,
  ImageCaret,
  loadImage ? InlineImage.configure({ load: loadImage, ...imageActions }) : InlineImage,
]

/**
 * 编辑器导出的 Markdown 会把方括号转义成 \[，Obsidian 的提示框（> [!info]- 图片中的文字）就认不出了。
 * 只还原引用开头的提示框标记，正文里别处的转义不动
 */
export const fixCallouts = fixSpecialBlocks
