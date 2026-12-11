import Heading from '@tiptap/extension-heading'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/**
 * 小标题（三级标题）前的序号圆圈做成不可编辑的单独元素，文字放进占满整行的文字区。
 * 不用 CSS 的 ::before：空小标题里只剩序号伪元素时，Mac 的 WebKit 光标画错位置、点不进标题，
 * 用输入法输入时还可能把小标题变回正文。不可编辑的标记 + 单独的文字区是 ProseMirror 编辑器的通行做法（同待办勾选框）。
 * 序号和「原文金句」的引号仍由样式按位置计数显示
 */

const isNumbered = (node: PMNode | null | undefined) => node?.type.name === 'heading' && node.attrs.level === 3

/** 光标上下移出当前文字块后要进的相邻文字块 */
function adjacentTextblock(state: EditorState, dir: -1 | 1) {
  const { $head } = state.selection
  if ($head.depth < 1) return null
  const edge = dir < 0 ? $head.before() : $head.after()
  const found = TextSelection.findFrom(state.doc.resolve(edge), dir, true)
  return found?.$head.parent.isTextblock ? found.$head : null
}

/**
 * 上下键进出小标题由编辑器自己移动光标。
 * WebKit 自带的上下移动会把光标先落到序号圆圈旁（不可编辑处），编辑器再拉回原处，看上去光标闪一下又回去；
 * 只接管「从小标题移出」和「移进小标题」这两种，其余仍交给浏览器（保留按视觉行移动）
 */
export function moveVertically(view: EditorView, dir: -1 | 1): boolean {
  const { state } = view
  const { selection } = state
  if (!(selection instanceof TextSelection) || !selection.empty) return false
  if (!view.endOfTextblock(dir < 0 ? 'up' : 'down')) return false
  const target = adjacentTextblock(state, dir)
  if (!target || (!isNumbered(selection.$head.parent) && !isNumbered(target.parent))) return false
  const start = target.start()
  const end = target.end()
  let pos = dir < 0 ? end : start
  // 按当前光标的横向位置落到目标块最靠近的一行（上移落最后一行，下移落第一行）
  const block = view.nodeDOM(target.before())
  const text = block instanceof HTMLElement ? (block.querySelector(':scope > .heading-text') ?? block) : null
  if (text) {
    const rect = text.getBoundingClientRect()
    const caret = view.coordsAtPos(selection.head)
    if (rect.width > 0 && rect.height > 0) {
      const left = Math.min(Math.max(caret.left, rect.left + 1), rect.right - 1)
      const top = dir < 0 ? rect.bottom - 4 : rect.top + 4
      const hit = view.posAtCoords({ left, top })
      if (hit && hit.pos >= start && hit.pos <= end) pos = hit.pos
    }
  }
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos)).scrollIntoView())
  return true
}

export const NumberedHeading = Heading.extend({
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement(`h${node.attrs.level}`)
      if (node.attrs.level !== 3) return { dom, contentDOM: dom }
      const num = document.createElement('span')
      num.className = 'heading-num'
      num.setAttribute('contenteditable', 'false')
      num.setAttribute('aria-hidden', 'true')
      // 点序号圆圈：光标放到小标题文字开头（不让浏览器把光标落到别处）
      num.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return
        event.preventDefault()
        const pos = getPos()
        if (typeof pos !== 'number' || !editor.isEditable) return
        editor
          .chain()
          .focus()
          .setTextSelection(pos + 1)
          .run()
      })
      const contentDOM = document.createElement('span')
      contentDOM.className = 'heading-text'
      dom.append(num, contentDOM)
      return {
        dom,
        contentDOM,
        // 级别变了就重建（改成一、二级标题时不该再有序号）
        update: (updated) => updated.type === node.type && updated.attrs.level === node.attrs.level,
        ignoreMutation: (mutation) => mutation.type !== 'selection' && num.contains(mutation.target),
      }
    }
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        key: new PluginKey('numberedHeadingArrows'),
        props: {
          handleKeyDown(view, event) {
            if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return false
            if (event.key === 'ArrowUp') return moveVertically(view, -1)
            if (event.key === 'ArrowDown') return moveVertically(view, 1)
            return false
          },
        },
      }),
    ]
  },
})
