// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './extensions'
import { moveVertically } from './numberedHeading'

vi.mock('mermaid', () => ({
  default: { initialize: vi.fn(), render: vi.fn().mockResolvedValue({ svg: '<svg />' }) },
}))

afterEach(() => {
  document.body.replaceChildren()
})

function createEditor(content: string) {
  const element = document.body.appendChild(document.createElement('div'))
  return new Editor({
    element,
    extensions: editorExtensions(),
    content,
    contentType: 'markdown',
    editorProps: { handleScrollToSelection: () => true },
  })
}

it('小标题的序号是不可编辑的单独元素，文字放在占满整行的文字区里', () => {
  const editor = createEditor('### 记录问题\n\n正文')
  const heading = editor.view.dom.querySelector('h3')
  const num = heading?.querySelector('.heading-num')
  expect(num?.getAttribute('contenteditable')).toBe('false')
  expect(heading?.querySelector('.heading-text')?.textContent).toBe('记录问题')
  expect(editor.getMarkdown()).toContain('### 记录问题')
})

it('把空段落设成小标题后也有序号和文字区，打的字进小标题', () => {
  const editor = createEditor('')
  editor.chain().focus().setHeading({ level: 3 }).insertContent('安德森').run()
  const heading = editor.view.dom.querySelector('h3')
  expect(heading?.querySelector('.heading-num')).not.toBeNull()
  expect(heading?.querySelector('.heading-text')?.textContent).toBe('安德森')
  expect(editor.getJSON().content?.[0]).toMatchObject({ type: 'heading', attrs: { level: 3 } })
})

it('一、二级标题不加序号；小标题改回正文后序号消失', () => {
  const editor = createEditor('## 大标题\n\n### 小标题')
  expect(editor.view.dom.querySelector('h2 .heading-num')).toBeNull()
  editor
    .chain()
    .setTextSelection(editor.state.doc.content.size - 2)
    .setParagraph()
    .run()
  expect(editor.view.dom.querySelector('.heading-num')).toBeNull()
})

it('点序号圆圈：光标放到小标题文字开头', () => {
  const editor = createEditor('正文\n\n### 记录问题')
  editor.commands.setTextSelection(1)
  const num = editor.view.dom.querySelector<HTMLElement>('h3 .heading-num')
  num?.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
  const { $head } = editor.state.selection
  expect($head.parent.type.name).toBe('heading')
  expect($head.parentOffset).toBe(0)
})

it('上下键进出小标题由编辑器移动光标；与小标题无关的上下移动仍交给浏览器', () => {
  const editor = createEditor('### 第一节\n\n### 第二节\n\n正文一\n\n正文二')
  const view = editor.view
  // jsdom 没有排版：认为光标已在块的边缘，坐标查不到时按块首尾落位
  view.endOfTextblock = () => true
  view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 0 })
  view.posAtCoords = () => null
  const second = editor.state.doc.child(0).nodeSize + 1
  editor.commands.setTextSelection(second)
  expect(moveVertically(view, -1)).toBe(true)
  expect(editor.state.selection.$head.parent.textContent).toBe('第一节')
  expect(editor.state.selection.$head.parentOffset).toBe(3)
  expect(moveVertically(view, 1)).toBe(true)
  expect(editor.state.selection.$head.parent.textContent).toBe('第二节')
  expect(editor.state.selection.$head.parentOffset).toBe(0)
  const lastPara = editor.state.doc.content.size - 1
  editor.commands.setTextSelection(lastPara)
  expect(moveVertically(view, -1)).toBe(false)
})
