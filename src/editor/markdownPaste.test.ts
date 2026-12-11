// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './extensions'
import { looksLikeMarkdown, pasteMarkdownText } from './markdownPaste'

vi.mock('mermaid', () => ({
  default: { initialize: vi.fn(), render: vi.fn().mockResolvedValue({ svg: '<svg />' }) },
}))

afterEach(() => {
  document.body.replaceChildren()
})

function createEditor(content = '', onFormatted?: (revert: () => boolean, at: number, block: boolean) => void) {
  const host = document.createElement('div')
  document.body.append(host)
  return new Editor({
    element: host,
    extensions: editorExtensions(undefined, undefined, onFormatted),
    content,
    contentType: 'markdown',
    editorProps: { handleScrollToSelection: () => true },
  })
}

function dispatchPaste(editor: Editor, text: string, html = '', shiftKey = false, extra: Record<string, string> = {}) {
  if (shiftKey) {
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true, bubbles: true }))
  }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      files: [],
      types: ['text/plain', ...(html ? ['text/html'] : []), ...Object.keys(extra)],
      getData: (type: string) =>
        type in extra ? extra[type] : type === 'text/html' ? html : type === 'text/plain' ? text : '',
    },
  })
  editor.view.dom.dispatchEvent(event)
  if (shiftKey) {
    editor.view.dom.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', shiftKey: false, bubbles: true }))
  }
}

it('能分辨常见 Markdown 语法和普通纯文本', () => {
  expect(looksLikeMarkdown('# 标题\n\n正文')).toBe(true)
  expect(looksLikeMarkdown('```ts\nconst a = 1\n```')).toBe(true)
  expect(looksLikeMarkdown('包含**加粗**和==高亮==')).toBe(true)
  expect(looksLikeMarkdown('- 第一项\n- 第二项')).toBe(true)
  expect(looksLikeMarkdown('> [!IMPORTANT]\n> 提示内容')).toBe(true)
  expect(looksLikeMarkdown('| 名称 | 数值 |\n| --- | --- |\n| A | 1 |')).toBe(true)
  expect(looksLikeMarkdown('![[相册/a.png|240]]')).toBe(true)

  expect(looksLikeMarkdown('普通的一句话')).toBe(false)
  expect(looksLikeMarkdown('第一行文字\n第二行文字')).toBe(false)
  expect(looksLikeMarkdown('#话题没有空格')).toBe(false)
  expect(looksLikeMarkdown('价格 100 - 200 元，增长 1.5 倍')).toBe(false)
})

it('Ctrl+V 粘贴 Markdown 源码会自动排版为标题、代码块和流程图，并可一次撤销', () => {
  const editor = createEditor('')
  const sample = [
    '# 代码块与流程图测试样本',
    '',
    '### 1. TypeScript 代码块',
    '',
    '```ts',
    'export const radius = { R3: 3.2 }',
    '```',
    '',
    '### 2. Mermaid 流程图',
    '',
    '```mermaid',
    'flowchart LR',
    '  A --> B',
    '```',
  ].join('\n')

  dispatchPaste(editor, sample)

  expect(editor.view.dom.querySelector('h1')?.textContent).toBe('代码块与流程图测试样本')
  expect(editor.view.dom.querySelector('h3')?.textContent).toBe('1. TypeScript 代码块')
  expect(editor.view.dom.querySelector('.code-block[data-lang="ts"] code')?.textContent).toBe(
    'export const radius = { R3: 3.2 }',
  )
  expect(editor.view.dom.querySelector('.mermaid-block')).not.toBeNull()

  expect(editor.commands.undo()).toBe(true)
  expect(editor.getText()).toBe('')
  editor.destroy()
})

it('粘贴单段行内 Markdown 会嵌进当前段落，不把句子拆断', () => {
  const editor = createEditor('前面后面')
  editor.commands.setTextSelection(3)
  dispatchPaste(editor, '**「加粗」**和==重点==')
  expect(editor.getHTML()).toBe('<p>前面<strong>「加粗」</strong>和<mark>重点</mark>后面</p>')
  editor.destroy()
})

it('普通纯文本保留换行，不误按 Markdown 合并成一行', () => {
  const editor = createEditor('')
  dispatchPaste(editor, '第一行普通文字\n第二行普通文字')
  expect(editor.getHTML()).toBe('<p>第一行普通文字</p><p>第二行普通文字</p>')
  editor.destroy()
})

it('在代码块里粘贴 Markdown 保持原样，按 Shift 粘贴纯文本也不转排版', () => {
  const editor = createEditor('```md\n\n```')
  editor.commands.setTextSelection(1)
  dispatchPaste(editor, '# 保持原样\n\n**不加粗**')
  expect(editor.view.dom.querySelector('h1')).toBeNull()
  expect(editor.view.dom.querySelector('code')?.textContent).toContain('# 保持原样')
  editor.destroy()

  const plainEditor = createEditor('')
  dispatchPaste(plainEditor, '# 原样粘贴', '', true)
  expect(plainEditor.view.dom.querySelector('h1')).toBeNull()
  expect(plainEditor.getText()).toBe('# 原样粘贴')
  plainEditor.destroy()
})

it('剪贴板同时带富文本 HTML 时仍走富文本粘贴；右键纯文本粘贴也能排版 Markdown', () => {
  const editor = createEditor('')
  // 网页复制：纯文本里没有 # 标题、``` 围栏等源码写法，走富文本
  dispatchPaste(editor, '保留富文本 **不按源码**', '<p><em>保留富文本</em></p>')
  expect(editor.view.dom.querySelector('h1')).toBeNull()
  expect(editor.getHTML()).toBe('<p><em>保留富文本</em></p>')

  editor.commands.setContent('')
  expect(pasteMarkdownText(editor, '### 右键粘贴标题\n\n- 条目一')).toBe(true)
  expect(editor.view.dom.querySelector('h3')?.textContent).toBe('右键粘贴标题')
  expect(editor.view.dom.querySelector('li')?.textContent).toBe('条目一')
  editor.destroy()
})

it('从代码编辑器复制 Markdown 时自动排版，按 Shift 仍贴纯文本；复制代码文件仍成代码块', () => {
  const editor = createEditor('')
  const plainDivHtml =
    '<div><span># 从编辑器复制</span></div><div><span>```ts</span></div><div><span>const x = 1</span></div><div><span>```</span></div>'
  dispatchPaste(editor, '# 从编辑器复制\n\n```ts\nconst x = 1\n```', plainDivHtml, false, {
    'vscode-editor-data': JSON.stringify({ mode: 'markdown' }),
  })
  expect(editor.view.dom.querySelector('h1')?.textContent).toBe('从编辑器复制')
  expect(editor.view.dom.querySelector('.code-block[data-lang="ts"] code')?.textContent).toBe('const x = 1')

  editor.commands.setContent('')
  dispatchPaste(editor, '# Shift 保持纯文本', '<div><span># Shift 保持纯文本</span></div>', true, {
    'vscode-editor-data': JSON.stringify({ mode: 'markdown' }),
  })
  expect(editor.view.dom.querySelector('h1')).toBeNull()
  expect(editor.getText()).toBe('# Shift 保持纯文本')

  editor.commands.setContent('')
  dispatchPaste(editor, 'const y = 2', '<div><span>const y = 2</span></div>', false, {
    'vscode-editor-data': JSON.stringify({ mode: 'typescript' }),
  })
  expect(editor.view.dom.querySelector('.code-block[data-lang="typescript"] code')?.textContent).toBe('const y = 2')
  editor.destroy()
})

it('排版后可以一键改为原文；粘贴后正文又改过就不动', () => {
  let revert: (() => boolean) | undefined
  const editor = createEditor('<p>前文</p>', (r) => (revert = r))
  editor.commands.setTextSelection(editor.state.doc.content.size)
  editor.commands.enter()
  dispatchPaste(editor, '### 标题\n\n```ts\nconst a = 1\n```')
  expect(editor.view.dom.querySelector('h3')).not.toBeNull()
  expect(revert!()).toBe(true)
  expect(editor.view.dom.querySelector('h3')).toBeNull()
  expect(editor.view.dom.querySelector('.code-block')).toBeNull()
  expect(editor.getText()).toContain('### 标题')
  expect(editor.getText()).toContain('```ts')
  expect(editor.getText()).toContain('前文')

  dispatchPaste(editor, '## 再贴一次')
  editor.commands.insertContent('后来打的字')
  expect(revert!()).toBe(false)
  expect(editor.view.dom.querySelector('h2')).not.toBeNull()
  editor.destroy()
})

it('从 Typora 复制（同时带源码和渲染网页）时按源码排版，代码块和流程图不被拆坏', () => {
  const editor = createEditor('')
  const typoraHtml =
    '<h3 mdtype="heading"><span>1. TypeScript 代码块</span></h3><pre class="md-fences" lang="ts"><div class="CodeMirror">x</div></pre>'
  dispatchPaste(
    editor,
    '### 1. TypeScript 代码块\n\n```ts\nconst a = 1\n```\n\n```mermaid\nflowchart LR\n  A --> B\n```',
    typoraHtml,
  )
  expect(editor.view.dom.querySelector('h3')?.textContent).toBe('1. TypeScript 代码块')
  expect(editor.view.dom.querySelector('.code-block[data-lang="ts"] code')?.textContent).toBe('const a = 1')
  expect(editor.view.dom.querySelector('.mermaid-block')).not.toBeNull()
  editor.destroy()
})

it('粘贴含重复块的内容时，撤回按钮定位在最后一块而不是第一块，在非空段开头粘贴也能干净撤回', () => {
  let reported: { revert: () => boolean; at: number; block: boolean } | undefined
  const editor = createEditor('前文\n\n---\n\n后文', (revert, at, block) => {
    reported = { revert, at, block }
  })
  editor.commands.setTextSelection(1)
  dispatchPaste(editor, '---\n\n中间一段\n\n---')
  expect(reported?.block).toBe(true)
  const hrs: number[] = []
  editor.state.doc.forEach((node, pos) => {
    if (node.type.name === 'horizontalRule') hrs.push(pos)
  })
  // 共 3 条分隔线：本次粘贴的 2 条 + 原文后方的 1 条；应落在本次粘贴的第 2 条
  expect(hrs).toHaveLength(3)
  expect(reported?.at).toBe(hrs[1])
  expect(reported?.revert()).toBe(true)
  // 撤回后本次粘贴的 2 条分隔线还原为纯文本，只剩原文后方的 1 条
  expect(editor.view.dom.querySelectorAll('hr')).toHaveLength(1)
  expect(editor.getText()).toContain('---')
  expect(editor.getText()).toContain('前文')
  editor.destroy()
})

it('贴进空标题后改为原文，不动后面的小标题', () => {
  let revert: (() => boolean) | undefined
  const editor = createEditor('', (r) => (revert = r))
  editor.commands.setContent('<h3></h3><h3>记录问题</h3><p>正文</p>', { contentType: 'html' })
  editor.commands.setTextSelection(1)
  dispatchPaste(editor, '### 贴进空标题\n\n```ts\nconst a = 1\n```')
  expect(revert!()).toBe(true)
  const heads = [...editor.view.dom.querySelectorAll('h3')].map((h) => h.textContent)
  expect(heads).toContain('记录问题')
  expect(heads.some((h) => h?.includes('###'))).toBe(false)
  expect(editor.getText()).toContain('### 贴进空标题')
  expect(editor.getText()).toContain('```ts')
  editor.destroy()
})

it('粘贴后紧接着打了字，就不再转换，新写的字不会被撤掉', async () => {
  let revert: (() => boolean) | undefined
  const editor = createEditor('<p>前文</p>', (r) => (revert = r))
  editor.commands.setTextSelection(editor.state.doc.content.size)
  editor.commands.enter()
  dispatchPaste(editor, '## 标题')
  editor.commands.insertContent('新写的字')
  // 等一轮定时器再点：以前粘贴后会延后一拍重新记正文，这时打的字会被当成粘贴的一部分撤掉
  await new Promise((resolve) => setTimeout(resolve))
  expect(revert!()).toBe(false)
  expect(editor.getText()).toContain('新写的字')
  expect(editor.view.dom.querySelector('h2')).not.toBeNull()
  editor.destroy()
})

it('嵌在一行里粘贴时，原文末尾的换行和 Ctrl+Shift+V 一样保留，后面的字换到下一行', () => {
  let revert: (() => boolean) | undefined
  const editor = createEditor('<p>前后</p>', (r) => (revert = r))
  editor.commands.setTextSelection(2)
  dispatchPaste(editor, '**粗**\n')
  expect(revert!()).toBe(true)
  const paragraphs = [...editor.view.dom.querySelectorAll('p')].map((p) => p.textContent)
  expect(paragraphs).toEqual(['前**粗**', '后'])
  editor.destroy()
})

it('Ctrl+Shift+V 原样粘贴：加粗、高亮等符号不转换，网址变成链接', () => {
  const editor = createEditor('<p>前文</p>')
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
  dispatchPaste(editor, '**粗** 和 ==高亮== 见 https://example.com/a?b=1。\n## 不是标题', '', true)
  expect(editor.view.dom.querySelector('strong')).toBeNull()
  expect(editor.view.dom.querySelector('mark')).toBeNull()
  expect(editor.view.dom.querySelector('h2')).toBeNull()
  expect(editor.view.dom.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a?b=1')
  expect(editor.getText()).toContain('**粗** 和 ==高亮== 见 https://example.com/a?b=1。')
  expect(editor.getText()).toContain('## 不是标题')
  editor.destroy()
})

it('原样粘贴保留网址的成对括号，排除句子外层括号和收尾标点', () => {
  const editor = createEditor('')
  try {
    const url = 'https://example.com/wiki/Example_(film)'
    dispatchPaste(editor, `查看 (${url}).`, '', true)
    expect(editor.view.dom.querySelector('a')?.getAttribute('href')).toBe(url)
    expect(editor.getText()).toBe(`查看 (${url}).`)
  } finally {
    editor.destroy()
  }
})

it('两种原样粘贴都给独立 Markdown 块保留一个末尾换行', () => {
  let revert: (() => boolean) | undefined
  const button = createEditor('', (r) => (revert = r))
  const shortcut = createEditor('')
  try {
    dispatchPaste(button, '## 标题\r\n\r\n')
    expect(revert?.()).toBe(true)
    dispatchPaste(shortcut, '## 标题\r\n\r\n', '', true)
    expect(button.getJSON()).toEqual(shortcut.getJSON())
    expect(button.view.dom.querySelectorAll('p')).toHaveLength(2)
  } finally {
    button.destroy()
    shortcut.destroy()
  }
})
