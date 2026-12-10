// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { DecorationSet, type ViewMutationRecord } from '@tiptap/pm/view'
import { editorExtensions } from './extensions'

const render = vi.fn()
const initialize = vi.fn()
vi.mock('mermaid', () => ({
  default: { initialize, render },
}))

afterEach(() => {
  vi.clearAllMocks()
  document.body.replaceChildren()
})

it('流程图代码块读进来是流程图块，写出原样不变', () => {
  render.mockResolvedValue({ svg: '<svg><g /></svg>' })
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
  expect(editor.view.dom.querySelector('.code-block[data-lang="js"] pre code.language-js')).not.toBeNull()
  editor.destroy()
})

it('渲染出流程图后点图进入编辑态；语法出错时给出提示并清理残留容器', async () => {
  render.mockResolvedValueOnce({ svg: '<svg data-ok="1"></svg>' })
  const host = document.createElement('div')
  document.body.append(host)
  const editor = new Editor({
    element: host,
    extensions: editorExtensions(),
    content: '```mermaid\nflowchart LR\n  A --> B\n```',
    contentType: 'markdown',
    editorProps: { handleScrollToSelection: () => true },
  })
  await vi.waitFor(() => expect(host.querySelector('.mermaid-preview svg[data-ok="1"]')).not.toBeNull())
  expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ suppressErrorRendering: true }))

  const preview = host.querySelector<HTMLElement>('.mermaid-preview')!
  preview.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  await vi.waitFor(() => expect(host.querySelector('.mermaid-block')?.classList.contains('is-editing')).toBe(true))
  editor.destroy()

  // 语法错误时清理 Mermaid 在 body 上留下的 #d<id> 包装元素
  render.mockImplementationOnce(async (id: string) => {
    const wrapper = document.createElement('div')
    wrapper.id = `d${id}`
    const svg = document.createElement('svg')
    svg.id = id
    wrapper.append(svg)
    document.body.append(wrapper)
    throw new Error('syntax error')
  })
  const badHost = document.createElement('div')
  document.body.append(badHost)
  const badEditor = new Editor({
    element: badHost,
    extensions: editorExtensions(),
    content: '```mermaid\n???\n```',
    contentType: 'markdown',
  })
  await vi.waitFor(() => expect(badHost.querySelector('.mermaid-preview.mermaid-error')).not.toBeNull())
  expect(badHost.querySelector('.mermaid-preview')?.textContent).toContain('流程图有语法错误')
  expect(document.body.querySelector('[id^="dmermaid-"]')).toBeNull()
  badEditor.destroy()
})

it('修改代码块外框或 code 的属性会被忽略，不会触发编辑器反复重建死循环', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = new Editor({
    element: host,
    extensions: editorExtensions(),
    content: '```ts\nconst a = 1\n```',
    contentType: 'markdown',
  })
  const node = editor.state.doc.firstChild!
  const factory = editor.view.props.nodeViews?.codeBlock
  if (!factory) throw new Error('缺少 codeBlock 视图工厂')
  const view = factory(node, editor.view, () => 0, [], DecorationSet.empty)
  const block = view.dom as HTMLElement
  const code = view.contentDOM as HTMLElement
  const preview = block.querySelector<HTMLElement>('.mermaid-preview')!
  const textNode = document.createTextNode('const a = 1')
  code.append(textNode)
  const check = (type: ViewMutationRecord['type'], target: Node) =>
    view.ignoreMutation?.({ type, target } as ViewMutationRecord)
  expect(check('attributes', block)).toBe(true)
  expect(check('attributes', code)).toBe(true)
  expect(check('childList', preview)).toBe(true)
  expect(check('characterData', textNode)).toBe(false)
  expect(check('selection', code)).toBe(false)
  view.destroy?.()
  editor.destroy()
})
