// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { createApp, ref } from 'vue'
import { useAppearance } from '../components/appearance'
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

it('流程图跟随软件的深浅色重新绘制，切换字号不重绘或更改导出内容', async () => {
  const appearance = ref<'dark' | 'light'>('dark')
  const size = ref<15 | 19>(15)
  const app = createApp({
    setup() {
      useAppearance(() => ({ appearance: appearance.value, readingSize: size.value }))
      return () => null
    },
  })
  app.mount(document.createElement('div'))
  const content = '```mermaid\nflowchart LR\n  A --> B\n```'
  render.mockResolvedValue({ svg: '<svg />' })
  const editor = new Editor({ extensions: editorExtensions(), content, contentType: 'markdown' })
  try {
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ theme: 'dark' })))
    appearance.value = 'light'
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ theme: 'neutral' })))
    size.value = 19
    await vi.waitFor(() => expect(document.documentElement.style.getPropertyValue('--fs-reading')).toBe('19px'))
    expect(render).toHaveBeenCalledTimes(2)
    expect(editor.getMarkdown()).toBe(content)
  } finally {
    editor.destroy()
    app.unmount()
  }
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

it('代码块关闭拼写检查和系统自动替换，输入引号与连字符按原字符写入，普通正文不受影响', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const editor = new Editor({
    element: host,
    extensions: editorExtensions(),
    content: '普通正文\n\n```sh\n\n```',
    contentType: 'markdown',
  })
  const pre = host.querySelector<HTMLElement>('.code-block pre')!
  const code = host.querySelector<HTMLElement>('.code-block code')!
  expect(pre.getAttribute('spellcheck')).toBe('false')
  expect(pre.getAttribute('autocorrect')).toBe('off')
  expect(pre.getAttribute('autocapitalize')).toBe('off')
  expect(code.getAttribute('spellcheck')).toBe('false')
  expect(code.getAttribute('autocorrect')).toBe('off')
  expect(code.getAttribute('autocapitalize')).toBe('off')

  // 光标进入代码块：引号和连字符由编辑器直接写入原字符，阻止系统智能替换
  const codePos = editor.state.doc.nodeSize - 3
  editor.commands.setTextSelection(codePos)
  for (const ch of ['"', 'a', ' ', 'b', '"', ' ', '-', '-', 'a', 'l', 'l', ' ', "'", 'x', "'"]) {
    const keydown = new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true })
    const blocked = !editor.view.dom.dispatchEvent(keydown)
    if (ch === '"' || ch === "'" || ch === '-') expect(blocked).toBe(true)
    else editor.view.dispatch(editor.state.tr.insertText(ch))
  }
  expect(editor.getMarkdown()).toContain('```sh\n"a b" --all \'x\'\n```')

  // 代码块里拦截系统的自动替换事件
  const replacementInCode = new InputEvent('beforeinput', {
    inputType: 'insertReplacementText',
    data: '—',
    bubbles: true,
    cancelable: true,
  })
  expect(editor.view.dom.dispatchEvent(replacementInCode)).toBe(false)

  // 光标回到普通正文：不拦截引号、连字符和系统替换
  editor.commands.setTextSelection(2)
  const quoteInProse = new KeyboardEvent('keydown', { key: '"', bubbles: true, cancelable: true })
  expect(editor.view.dom.dispatchEvent(quoteInProse)).toBe(true)
  const replacementInProse = new InputEvent('beforeinput', {
    inputType: 'insertReplacementText',
    data: '“',
    bubbles: true,
    cancelable: true,
  })
  expect(editor.view.dom.dispatchEvent(replacementInProse)).toBe(true)
  editor.destroy()
})
