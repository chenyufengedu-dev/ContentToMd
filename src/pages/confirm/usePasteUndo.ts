import { ref, onBeforeUnmount } from 'vue'
import type { Editor } from '@tiptap/vue-3'
import { toast } from '../../components/useToast'

export function usePasteUndo(getEditor: () => Editor | undefined) {
  // ---- 粘贴排版后的「仅粘贴文本，不排版 Markdown」：放在正文容器里贴着刚贴进来那段的末尾；
  // 随着正文一起滚动、不会盖住顶部标题栏，靠右时自动折到下方右对齐，继续打字、点别处或 12 秒后消失 ----
  const bodyWrap = ref<HTMLElement>()
  const pasteUndoEl = ref<HTMLButtonElement>()
  const pasteUndo = ref<{ x: number; y: number; atBlock: boolean; revert: () => boolean } | null>(null)
  let pasteUndoTimer: number | undefined
  let pasteUndoListenTimer: number | undefined
  /** 按钮停留多久；鼠标放在上面时不计时，移开后重新计时 */
  const PASTE_UNDO_MS = 12000
  function holdPasteUndo() {
    window.clearTimeout(pasteUndoTimer)
  }
  function releasePasteUndo() {
    window.clearTimeout(pasteUndoTimer)
    if (pasteUndo.value) pasteUndoTimer = window.setTimeout(hidePasteUndo, PASTE_UNDO_MS)
  }
  /** 按当前位置重新摆按钮（窗口变窄重排、流程图画完块变高时调用） */
  let placePasteUndo: (() => void) | undefined
  let pasteUndoResize: ResizeObserver | undefined
  function hidePasteUndo() {
    window.clearTimeout(pasteUndoTimer)
    window.clearTimeout(pasteUndoListenTimer)
    pasteUndoResize?.disconnect()
    pasteUndoResize = undefined
    getEditor()?.off('update', hidePasteUndo)
    getEditor()?.off('selectionUpdate', hidePasteUndo)
    placePasteUndo = undefined
    if (pasteUndo.value) pasteUndo.value = null
  }
  function showPasteUndo(revert: () => boolean, at: number, block: boolean) {
    const e = getEditor()
    if (!e) return
    hidePasteUndo()
    // 坐标相对 .body-wrap 计算（按钮用 position: absolute 放进正文流里，滚出可视区时自然被纸面裁掉，不盖顶栏）。
    // 每次都按位置重新找那一块：流程图贴完会重建一次，旧的元素已经不在页面上
    placePasteUndo = () => {
      const wrap = bodyWrap.value?.getBoundingClientRect()
      if (!wrap) return
      const dom = block ? (e.view.nodeDOM(at) as HTMLElement | null) : null
      if (dom) {
        const r = dom.getBoundingClientRect()
        const x = Math.min(wrap.width, Math.max(0, r.right - wrap.left))
        pasteUndo.value = { x, y: r.bottom - wrap.top + 4, atBlock: true, revert }
      } else {
        const c = e.view.coordsAtPos(at)
        const width = pasteUndoEl.value?.offsetWidth || 236
        const rightX = c.right - wrap.left + 8
        if (rightX + width <= wrap.width) {
          pasteUndo.value = { x: Math.max(0, rightX), y: c.top - wrap.top - 2, atBlock: false, revert }
        } else {
          // 靠右放不下时落到当前行下方并右对齐正文容器，避免伸出右侧栏或窗口外
          pasteUndo.value = { x: wrap.width, y: c.bottom - wrap.top + 4, atBlock: true, revert }
        }
      }
    }
    // 贴得多时把贴进来的最后一块滚进视野，并给下面的按钮留出位置；
    // 流程图贴完才画出来、块会变高，所以刚贴完的一小会儿里块变大就再滚一次
    const revealUntil = Date.now() + 1500
    const reveal = () => {
      const last = block ? (e.view.nodeDOM(at) as HTMLElement | null) : null
      if (!last || Date.now() > revealUntil) return
      last.style.scrollMarginBottom = '48px'
      last.scrollIntoView({ block: 'nearest' })
      last.style.scrollMarginBottom = ''
    }
    placePasteUndo()
    reveal()
    if (typeof ResizeObserver !== 'undefined') {
      pasteUndoResize = new ResizeObserver(() => {
        reveal()
        placePasteUndo?.()
      })
      pasteUndoResize.observe(e.view.dom)
    }
    // 粘贴后编辑器还会自己补一两步整理，等它们过去再开始听「继续打字、点别处」
    pasteUndoListenTimer = window.setTimeout(() => {
      if (!pasteUndo.value || getEditor() !== e) return
      e.on('update', hidePasteUndo)
      e.on('selectionUpdate', hidePasteUndo)
    })
    pasteUndoTimer = window.setTimeout(hidePasteUndo, PASTE_UNDO_MS)
  }
  function undoPasteFormat() {
    const current = pasteUndo.value
    hidePasteUndo()
    if (current && !current.revert()) toast('粘贴后正文又改过，没法改为原文。', { kind: 'error' })
  }
  onBeforeUnmount(hidePasteUndo)

  return {
    bodyWrap,
    pasteUndo,
    pasteUndoEl,
    holdPasteUndo,
    releasePasteUndo,
    undoPasteFormat,
    hidePasteUndo,
    showPasteUndo,
  }
}
