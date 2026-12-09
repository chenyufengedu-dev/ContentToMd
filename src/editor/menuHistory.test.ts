// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './extensions'
import { runMenuHistory } from './menuHistory'

const execCommand = vi.fn()
document.execCommand = execCommand

afterEach(() => {
  document.body.innerHTML = ''
  execCommand.mockClear()
})

it('菜单撤销能恢复正文里删掉的图片，重做再次删掉', () => {
  const element = document.body.appendChild(document.createElement('div'))
  const content = '第一段\n\n![封面](附件/封面.png)\n\n第二段'
  const editor = new Editor({
    element,
    extensions: editorExtensions(),
    content,
    contentType: 'markdown',
    // jsdom 没有排版，跳过滚动到光标
    editorProps: { handleScrollToSelection: () => true },
  })
  let position = -1
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image') position = pos
  })
  editor.chain().setNodeSelection(position).deleteSelection().run()
  editor.view.dom.focus()
  expect(editor.getMarkdown()).not.toContain('封面.png')

  runMenuHistory('undo')
  expect(editor.getMarkdown()).toContain('附件/封面.png')
  runMenuHistory('redo')
  expect(editor.getMarkdown()).not.toContain('封面.png')
  expect(execCommand).not.toHaveBeenCalled()
  editor.destroy()
})

it('删图后正文失去焦点时，撤销显示中的可编辑正文，不动只读预览和隐藏的正文', () => {
  document.body.innerHTML = `
    <div class="ProseMirror" contenteditable="false"></div>
    <div class="ProseMirror" contenteditable="true" data-hidden></div>
    <div class="ProseMirror" contenteditable="true" data-shown></div>`
  // jsdom 没有排版，用标记代替是否显示
  HTMLElement.prototype.checkVisibility = function () {
    return !this.hasAttribute('data-hidden')
  }
  const received: string[] = []
  document.body.addEventListener('beforeinput', (event) => {
    received.push(`${Object.keys((event.target as HTMLElement).dataset)[0]} ${event.inputType}`)
  })
  runMenuHistory('undo')
  expect(received).toEqual(['shown historyUndo'])
  expect(execCommand).not.toHaveBeenCalled()
})

it('光标在普通输入框时交给系统自带的撤销', () => {
  document.body.appendChild(document.createElement('input')).focus()
  runMenuHistory('undo')
  expect(execCommand).toHaveBeenCalledExactlyOnceWith('undo')
})
