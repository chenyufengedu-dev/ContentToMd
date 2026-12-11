// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './extensions'
import { runMenuPastePlain, runMenuSelectAll } from './menuEdit'

vi.mock('mermaid', () => ({
  default: { initialize: vi.fn(), render: vi.fn().mockResolvedValue({ svg: '<svg />' }) },
}))

const execCommand = vi.fn()
document.execCommand = execCommand

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
  execCommand.mockClear()
})

function createEditor(content = '') {
  const element = document.body.appendChild(document.createElement('div'))
  return new Editor({
    element,
    extensions: editorExtensions(),
    content,
    contentType: 'markdown',
    editorProps: { handleScrollToSelection: () => true },
  })
}

// jsdom 不让可编辑的 div 拿到焦点，直接指定当前焦点
const focusBody = (editor: Editor) => vi.spyOn(document, 'activeElement', 'get').mockReturnValue(editor.view.dom)

it('菜单「粘贴为纯文本」：正文里符号原样，只有网址变链接', () => {
  const editor = createEditor()
  focusBody(editor)
  runMenuPastePlain('**粗** 和 ==高亮== 见 https://example.com')
  expect(editor.getText()).toBe('**粗** 和 ==高亮== 见 https://example.com')
  expect(editor.view.dom.querySelector('strong')).toBeNull()
  expect(editor.view.dom.querySelector('a')?.getAttribute('href')).toBe('https://example.com')
})

it('菜单「粘贴为纯文本」：代码块里原样插入', () => {
  const editor = createEditor('```ts\n\n```')
  editor.commands.setTextSelection(2)
  focusBody(editor)
  runMenuPastePlain('# 不是标题')
  expect(editor.view.dom.querySelector('code')?.textContent).toContain('# 不是标题')
})

it('菜单「粘贴为纯文本」：输入框里按普通文字插入，没有焦点时什么都不做', () => {
  const input = document.body.appendChild(document.createElement('input'))
  input.focus()
  runMenuPastePlain('标签')
  expect(execCommand).toHaveBeenCalledWith('insertText', false, '标签')
  input.blur()
  execCommand.mockClear()
  runMenuPastePlain('标签')
  expect(execCommand).not.toHaveBeenCalled()
})

it('菜单「全选」：正文以小标题开头时由编辑器全选整篇', () => {
  const editor = createEditor('### 记录问题\n\n正文')
  focusBody(editor)
  runMenuSelectAll()
  const { from, to } = editor.state.selection
  expect(from).toBe(0)
  expect(to).toBe(editor.state.doc.content.size)
  expect(execCommand).not.toHaveBeenCalled()
})

it('菜单「全选」：输入框或页面上交给系统全选', () => {
  const input = document.body.appendChild(document.createElement('input'))
  input.focus()
  runMenuSelectAll()
  expect(execCommand).toHaveBeenCalledWith('selectAll')
})
