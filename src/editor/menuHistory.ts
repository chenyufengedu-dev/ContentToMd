export type HistoryAction = 'undo' | 'redo'

/** 删掉选中的图片后，WebKit 会让正文失去焦点，这时仍找回正在显示的可编辑正文。 */
function historyTarget(): Element | null | undefined {
  const active = document.activeElement
  if (active && active !== document.body) return active.closest('.ProseMirror')
  const bodies = document.querySelectorAll('.ProseMirror[contenteditable="true"]')
  return [...bodies].find((body) => body.checkVisibility())
}

/**
 * 执行 Mac 菜单的撤销、重做。
 * 删图等由编辑器用程序完成的修改不在系统的撤销记录里，所以正文要交给编辑器自己的记录。
 */
export function runMenuHistory(action: HistoryAction) {
  const body = historyTarget()
  if (!body) {
    document.execCommand(action)
    return
  }
  const inputType = action === 'undo' ? 'historyUndo' : 'historyRedo'
  body.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
}
