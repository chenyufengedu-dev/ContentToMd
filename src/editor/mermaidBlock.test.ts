// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './extensions'

it('流程图代码块读进来是流程图块，写出原样不变', () => {
  const md = '前文\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n后文'
  const editor = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' })
  expect(editor.view.dom.querySelector('.mermaid-block')).not.toBeNull()
  expect(editor.getMarkdown()).toBe(md)
  editor.destroy()
})

it('普通代码块不当成流程图', () => {
  const editor = new Editor({
    extensions: editorExtensions(),
    content: '```js\nlet a = 1\n```',
    contentType: 'markdown',
  })
  expect(editor.view.dom.querySelector('.mermaid-block')).toBeNull()
  expect(editor.view.dom.querySelector('.code-block pre code.language-js')).not.toBeNull()
  editor.destroy()
})
