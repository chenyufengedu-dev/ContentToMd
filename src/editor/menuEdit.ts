import type { Editor } from '@tiptap/core'
import { pastePlain } from './markdownPaste'

/**
 * 执行 Mac 菜单的「粘贴为纯文本」（Cmd+Shift+V）。
 * WebKit 只在菜单有对应项时才把粘贴交给页面，所以由菜单读出剪贴板文字后调用这里。
 * 正文交给编辑器原样粘贴；输入框按普通文字插入；没有正在编辑的地方就不动。
 */
/** 当前焦点所在的正文编辑器（Tiptap 把编辑器实例挂在正文元素的 editor 上） */
function focusedEditor(): Editor | undefined {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return undefined
  return active.closest<HTMLElement & { editor?: Editor }>('.ProseMirror')?.editor
}

export function runMenuPastePlain(text: string) {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !text) return
  const editor = focusedEditor()
  if (editor) {
    pastePlain(editor, text)
    return
  }
  if (active.matches('input, textarea') || active.isContentEditable) document.execCommand('insertText', false, text)
}

/**
 * 执行 Mac 菜单的「全选」（Cmd+A）。
 * 系统自带的全选由 WebKit 自己做，正文以小标题开头时，起点落在不可编辑的序号圆圈上，选不中；
 * 正文交给编辑器自己全选，其他地方（输入框、页面）照旧交给系统
 */
export function runMenuSelectAll() {
  const editor = focusedEditor()
  if (editor) editor.commands.selectAll()
  else document.execCommand('selectAll')
}
