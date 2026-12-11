// 粘贴纯文本 Markdown 时自动排版（标题、代码块、流程图、列表、表格、加粗、高亮等）。
// 网页富文本、编辑器内部复制、代码块内粘贴、Ctrl+Shift+V 粘贴纯文本、以及不含 Markdown 语法的普通文字都保持原样
import { Extension, type Editor } from '@tiptap/core'
import { Fragment, Slice, type Schema } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey } from '@tiptap/pm/state'

const HEADING_PATTERN = /^[ \t]{0,3}#{1,6}[ \t]+\S/m // 标题
const FENCE_PATTERN = /^[ \t]{0,3}(?:`{3,}|~{3,})/m // 围栏代码块 / Mermaid
const TABLE_PATTERN = /^\|.+\|\r?\n\|[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?/m // 表格

const MARKDOWN_PATTERNS = [
  HEADING_PATTERN,
  FENCE_PATTERN,
  /^[ \t]{0,3}>[ \t]?\S/m, // 引用 / 提示框
  /^[ \t]{0,3}[-*+][ \t]+(?:\[[ xX]\][ \t]+)?\S/m, // 无序列表 / 任务列表
  /^[ \t]{0,3}\d+\.[ \t]+\S/m, // 有序列表
  /^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/m, // 分隔线
  TABLE_PATTERN,
  /\*\*(?![\s*]).+?(?<![\s\\])\*\*/, // 加粗
  /~~(?!\s).+?(?<!\s)~~/, // 删除线
  /==(?!\s).+?(?<!\s)==/, // 高亮
  /(?:^|[^`])`[^`\n]+`(?!`)/, // 行内代码
  /!?\[[^\]\n]*\]\([^)\n]+\)/, // 链接 / 图片
  /!\[\[[^\]\n]+\]\]/, // Obsidian 图片
]

/** 富文本 HTML 常见语义标签或 ProseMirror 内部标记：出现时优先走富文本粘贴，不改按纯文本 Markdown 解析 */
const RICH_HTML =
  /data-pm-slice|<(?:h[1-6]|strong|b|em|i|mark|del|s|ul|ol|li|blockquote|pre|code|table|tr|td|th|a|img|hr)\b/i

/**
 * 纯文本里出现这些写法，说明它本身就是 Markdown 源码（网页转成的纯文本不会带 # 标题、``` 围栏、表格分隔行）。
 * Typora 等编辑器复制时同时给源码和渲染后的网页，这时用源码排版，网页里的代码块和流程图会被拆坏
 */
const SOURCE_PATTERNS = [HEADING_PATTERN, FENCE_PATTERN, TABLE_PATTERN]
/** 编辑器内部复制一律走富文本；别处的富文本只有在纯文本不像源码时才走富文本 */
const prefersRichHtml = (html: string, text: string) =>
  /data-pm-slice/.test(html) || (RICH_HTML.test(html) && !SOURCE_PATTERNS.some((pattern) => pattern.test(text)))

/** 判断一段纯文本是否包含常见 Markdown 语法；不含时交回编辑器按普通纯文本粘贴 */
export function looksLikeMarkdown(text: string): boolean {
  return MARKDOWN_PATTERNS.some((pattern) => pattern.test(text))
}

/** 把纯文本 Markdown 借助当前编辑器已注册的解析规则转成可粘贴的 Slice */
export function parseMarkdownSlice(editor: Editor, text: string): Slice | null {
  if (!editor.markdown || !looksLikeMarkdown(text)) return null
  try {
    const json = editor.markdown.parse(text.replace(/\r\n?/g, '\n'))
    if (!json.content?.length) return null
    const doc = editor.schema.nodeFromJSON(json)
    if (!doc.childCount) return null
    const inlineParagraph = doc.childCount === 1 && doc.firstChild?.type.name === 'paragraph'
    const open = inlineParagraph ? 1 : 0
    return new Slice(doc.content, open, open)
  } catch {
    return null
  }
}

/** 网址：http(s):// 开头，到空白或常见收尾标点为止 */
const URL_PATTERN = /https?:\/\/[^\s<>"'）】》，。；！？]+/g

function trimUrlEnding(url: string): string {
  let excessClosers = (url.match(/\)/g)?.length ?? 0) - (url.match(/\(/g)?.length ?? 0)
  let end = url.length
  while (end > 0) {
    const char = url[end - 1]
    if (char === ')' && excessClosers > 0) excessClosers--
    else if (!'.,;:!?'.includes(char)) break
    end--
  }
  const target = url.slice(0, end)
  return target.length > target.indexOf('://') + 3 ? target : ''
}

/**
 * 原样文字变成段落：一行一段，# ** ``` 等符号一律不转换，只把网址变成链接（方便点开）。
 * Ctrl+Shift+V 和「仅粘贴文本」共用，两处「原样」效果一样
 */
function plainParagraphs(schema: Schema, text: string) {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n{2,}$/, '\n')
    .split('\n')
  const link = schema.marks.link
  return lines.map((line) => {
    const parts = []
    let last = 0
    for (const match of line.matchAll(URL_PATTERN)) {
      const url = trimUrlEnding(match[0])
      if (!url) continue
      const at = match.index
      if (at > last) parts.push(schema.text(line.slice(last, at)))
      parts.push(schema.text(url, link ? [link.create({ href: url })] : []))
      last = at + url.length
    }
    if (last < line.length) parts.push(schema.text(line.slice(last)))
    return schema.nodes.paragraph.create(null, parts)
  })
}

/**
 * 按 Ctrl+Shift+V（Mac 上 Cmd+Shift+V）原样粘贴：不走编辑器自带的粘贴规则（会把 **粗**、==高亮== 转成格式）。
 * Mac 的 Cmd+Shift+V 经顶部「编辑」菜单调用（WebKit 不会为它触发 paste 事件）；代码块里按文字原样插入
 */
export function pastePlain(editor: Editor, text: string) {
  if (editor.state.selection.$from.parent.type.spec.code) {
    editor.view.dispatch(editor.state.tr.insertText(text).scrollIntoView())
    return
  }
  const paragraphs = plainParagraphs(editor.state.schema, text)
  editor.view.dispatch(editor.state.tr.replaceSelection(new Slice(Fragment.from(paragraphs), 1, 1)).scrollIntoView())
}

/**
 * 排版粘贴进来的 Markdown，并告诉页面（页面就地显示「仅粘贴文本」按钮）。
 * 仅粘贴文本：撤销这次粘贴（粘贴单独记成一步撤销），再在原来的光标处把原样文字贴进去，一行一段；
 * 不按位置区间替换——贴进空标题等情况下算出来的区间会伸进后面的段落，把别的内容一起改坏。
 * 粘贴后正文又改过就不动，返回 false
 */
function pasteFormatted(editor: Editor, slice: Slice, text: string) {
  const { view } = editor
  const { from, to } = view.state.selection
  // 粘贴单独成一步撤销，不和前面刚打的字并在一起，「仅粘贴文本」撤销时只撤这次粘贴
  const tr = closeHistory(view.state.tr.replaceSelection(slice))
  // 直接从步骤映射取本次实际插入的区间：光标在非空段开头粘贴整块时，replaceSelection 会在段前插入，
  // 原先的 from/to 都会跟着旧段落一起后移，单靠 map(from)/map(to) 会算成空区间
  let start = Infinity
  let end = -1
  for (let i = 0; i < tr.mapping.maps.length; i++) {
    const rest = tr.mapping.slice(i + 1)
    tr.mapping.maps[i].forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      start = Math.min(start, rest.map(newStart, -1))
      end = Math.max(end, rest.map(newEnd, 1))
    })
  }
  if (end < start) {
    start = tr.mapping.map(from, -1)
    end = tr.mapping.map(to)
  }
  // 整块粘贴时找本次粘贴范围内最后一块在新正文里的位置（取最后一个匹配，避免内容里有重复块时停在中间）
  const lastNode = slice.openStart === 0 ? slice.content.lastChild : null
  const $start = tr.doc.resolve(start)
  const from0 = $start.depth > 0 ? $start.before(1) : start
  let lastBlock: number | null = null
  let fallbackBlock: number | null = null
  if (lastNode) {
    tr.doc.forEach((node, pos) => {
      if (pos >= from0 && pos + node.nodeSize <= end) {
        fallbackBlock = pos
        if (node.eq(lastNode)) lastBlock = pos
      }
    })
    lastBlock ??= fallbackBlock
  }
  view.dispatch(tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
  // 粘贴完马上记下正文；之后有任何改动（哪怕紧接着打的字）都不再转换，免得撤销时把新写的字一起撤掉
  const after = view.state.doc
  const revert = () => {
    if (editor.isDestroyed || editor.state.doc !== after || !editor.commands.undo()) return false
    const { schema } = editor.state
    const open = slice.openStart === 0 ? 0 : 1
    const paragraphs = plainParagraphs(schema, text)
    const plain = editor.state.tr.replaceSelection(new Slice(Fragment.from(paragraphs), open, open))
    editor.view.dispatch(plain.scrollIntoView())
    editor.commands.focus()
    return true
  }
  options(editor)?.onFormatted?.(revert, lastBlock ?? tr.selection.to, lastBlock !== null)
}

/** 右键菜单粘贴复用同一套 Markdown 解析（富文本 HTML、代码块内或非 Markdown 返回 false，走原粘贴逻辑） */
export function pasteMarkdownText(editor: Editor, text: string, html?: string): boolean {
  if (editor.view.state.selection.$from.parent.type.spec.code) return false
  if (html && prefersRichHtml(html, text)) return false
  const slice = parseMarkdownSlice(editor, text)
  if (!slice) return false
  pasteFormatted(editor, slice, text)
  return true
}

function vscodeMode(data: DataTransfer): string | undefined {
  const raw = data.getData('vscode-editor-data')
  if (!raw) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'mode' in parsed && typeof parsed.mode === 'string') return parsed.mode
  } catch {
    return undefined
  }
  return undefined
}

const options = (editor: Editor) =>
  editor.extensionManager.extensions.find((e) => e.name === 'markdownPaste')?.options as
    MarkdownPasteOptions | undefined

export interface MarkdownPasteOptions {
  /**
   * 粘贴的 Markdown 排好版后调用：revert 把这段换回原文；
   * block 为 true 时 at 是贴进来最后一块的位置，false（只嵌进当前段落几个字）时 at 是这几个字末尾的位置
   */
  onFormatted?: (revert: () => boolean, at: number, block: boolean) => void
}

export const MarkdownPaste = Extension.create<MarkdownPasteOptions>({
  name: 'markdownPaste',
  addOptions: (): MarkdownPasteOptions => ({}),
  // 排在 CodeBlock 内置的 VS Code 粘贴处理之前，让复制 .md 文件时先按 Markdown 排版（图片和其他语言代码仍放行）
  priority: 200,
  addProseMirrorPlugins() {
    const editor = this.editor
    let shiftHeld = false
    return [
      new Plugin({
        key: new PluginKey('markdownPaste'),
        props: {
          handleDOMEvents: {
            keydown(_view, event) {
              shiftHeld = event.shiftKey
              return false
            },
            keyup(_view, event) {
              shiftHeld = event.shiftKey
              return false
            },
            blur() {
              shiftHeld = false
              return false
            },
          },
          // 粘贴纯文本 Markdown，或从 VS Code / 编辑器复制 .md（附带纯样式 div/span HTML 与 mode=markdown）时自动排版；
          // 按 Shift 粘贴纯文本、代码块内粘贴、图片粘贴、网页富文本粘贴、以及复制非 markdown 代码文件都走原逻辑
          handlePaste(view, event) {
            const data = event.clipboardData
            if (!data || view.state.selection.$from.parent.type.spec.code) return false
            if (data.files?.length) return false
            const mode = vscodeMode(data)
            if (shiftHeld) {
              // 原样粘贴：符号不转换、网址变链接；也挡住 CodeBlock 内置的 VS Code 粘贴处理器把它包成代码块
              const plain = data.getData('text/plain')
              if (!plain) return false
              pastePlain(editor, plain)
              return true
            }
            const text = data.getData('text/plain')
            if (!text) return false
            const html = data.getData('text/html')
            if (mode && mode !== 'markdown') return false
            if (html && mode !== 'markdown' && prefersRichHtml(html, text)) return false
            const parsed = parseMarkdownSlice(editor, text)
            if (!parsed) return false
            pasteFormatted(editor, parsed, text)
            return true
          },
        },
      }),
    ]
  },
})
