// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { editorExtensions } from './extensions'

function at(editor: Editor, pos: number) {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)))
  return {
    caret: editor.view.dom.querySelectorAll('.image-caret').length,
    hidden: editor.view.dom.classList.contains('hide-native-caret'),
  }
}

it('光标在纯图片位置（行首、图间、行尾）画假光标，挨着普通文字或选中整图时恢复原生状态', () => {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(),
    content: '文字![](x.png)\n\n![](a.png) ![](b.png)',
    contentType: 'markdown',
  })
  // 第一段：1..3 是「文字」，3 是「文字」后紧挨 x.png，4 是 x.png 后（行尾）
  expect(at(editor, 2)).toEqual({ caret: 0, hidden: false })
  expect(at(editor, 3)).toEqual({ caret: 0, hidden: false })
  expect(at(editor, 4)).toEqual({ caret: 1, hidden: true })

  // 第二段从 6 开始：图 a 占 6，空格占 7，图 b 占 8；9 是图 b 后面（行尾）
  expect(at(editor, 6)).toEqual({ caret: 1, hidden: true })
  expect(at(editor, 7)).toEqual({ caret: 1, hidden: true })
  expect(at(editor, 8)).toEqual({ caret: 1, hidden: true })
  expect(at(editor, 9)).toEqual({ caret: 1, hidden: true })

  // 选中整张图（NodeSelection）时不画假光标，由图片自己的选中框标示
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 6)))
  expect(editor.view.dom.querySelectorAll('.image-caret')).toHaveLength(0)
  expect(editor.view.dom.classList.contains('hide-native-caret')).toBe(false)

  editor.destroy()
})

it('假光标高度只量图片本体（.pic-crop），不算下方按钮高度', () => {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(),
    content: '![](a.png)',
    contentType: 'markdown',
  })
  const nodeDom = editor.view.nodeDOM(1) as HTMLElement
  const crop = document.createElement('span')
  crop.className = 'pic-crop'
  Object.defineProperty(crop, 'offsetHeight', { value: 160 })
  Object.defineProperty(nodeDom, 'offsetHeight', { value: 196 })
  nodeDom.append(crop)

  at(editor, 2)
  const caret = editor.view.dom.querySelector('.image-caret') as HTMLElement | null
  expect(caret?.style.height).toBe('160px')

  editor.destroy()
})

it('删掉图片前面的段落再撤销，不报错', () => {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions(),
    content: '段落\n\n![](a.png)\n\n末段',
    contentType: 'markdown',
  })
  editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
  editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.child(0).nodeSize))
  expect(() => editor.commands.undo()).not.toThrow()
  expect(editor.state.doc.child(0).textContent).toBe('段落')
  editor.destroy()
})
