// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions, fixCallouts } from './extensions'
import { editedImageAttrs, imageMarkup, restoredImageAttrs } from './inlineImage'
import { sizedImageHtml } from '../core/imageMarkup'

const BODY = `### 一、记录问题

- 摘录原句要页码，记录观点要问题，补充例子要过程。
- 每次阅读前先写下**阅读问题**，这样摘录才有明确的用途。

### 二、摘录线索

1. 摘录无出处，回顾时就很难找到原来的段落。
2. 用熟悉的例子检验观点，再把实践结果补充到笔记里。

### 原文金句

> 摘录原句要记出处页码，记录观点要问题，补充例子要过程。

> 对书中的观点要写下自己的理解，这是方便日后回顾的基本步骤。`

function roundTrip(md: string): string {
  const editor = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' })
  const out = fixCallouts(editor.getMarkdown())
  editor.destroy()
  return out
}

it('正文中间的 Obsidian 图片嵌入原样往返', () => {
  const image = '![[相册/Pasted image 20261202.png|240]]'
  const text = '上一段\n\n' + image + '\n\n下一段'
  expect(roundTrip(text).trim()).toBe(text)
})

it('正文图片调整大小、裁剪后按通用写法写回，恢复后还原成原来的写法', () => {
  const cases = [
    { md: '![a](附件/a.png)', resized: sizedImageHtml('附件/a.png', 'a', 240) },
    { md: '![[a.png]]', resized: '![[a.png|240]]' },
    { md: '<img src="附件/a.png" style="zoom:25%;" />', resized: sizedImageHtml('附件/a.png', '', 240) },
  ]
  for (const { md, resized } of cases) {
    const editor = new Editor({ extensions: editorExtensions(), content: `文字\n\n${md}`, contentType: 'markdown' })
    const untouched = editor.getMarkdown().trim()
    let pos = -1
    editor.state.doc.descendants((node, p) => {
      if (node.type.name === 'image') pos = p
    })
    editor.commands.command(({ tr }) => {
      tr.setNodeMarkup(pos, undefined, editedImageAttrs(tr.doc.nodeAt(pos)!.attrs, { width: 240 }))
      return true
    })
    expect(editor.getMarkdown().trim()).toBe(`文字\n\n${resized}`)
    editor.commands.command(({ tr }) => {
      tr.setNodeMarkup(pos, undefined, restoredImageAttrs(tr.doc.nodeAt(pos)!.attrs))
      return true
    })
    // HTML 图片经浏览器解析后结尾的 “ /” 会去掉，写法等价
    expect(editor.getMarkdown().trim()).toBe(untouched.replace(' />', '>'))
    editor.destroy()
  }
  // 裁剪换成新图后不再是 Obsidian 写法，用标准 Markdown 图片
  const attrs = editedImageAttrs(
    { src: 'a.png', alt: '', width: 200, zoom: null, wiki: true, source: '![[a.png|200]]', original: null },
    { src: '附件/正文图片-1.png', wiki: false },
  )
  expect(imageMarkup(attrs)).toBe(sizedImageHtml('附件/正文图片-1.png', '', 200))
  expect(imageMarkup({ ...attrs, width: null })).toBe('![](附件/正文图片-1.png)')
})

it('剪切或复制的正文图片可以粘贴回来（剪贴板里带着编辑器自己的标记）', () => {
  const editor = new Editor({ extensions: editorExtensions(), content: '文字', contentType: 'markdown' })
  editor.commands.insertContentAt(
    editor.state.doc.content.size - 1,
    '<img src="../%E9%99%84%E4%BB%B6/a.png" alt="image" width="376" data-pm-slice="0 0 []">',
  )
  const images: Record<string, unknown>[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'image') images.push(node.attrs)
  })
  expect(images).toHaveLength(1)
  expect(images[0]).toMatchObject({ src: '../%E9%99%84%E4%BB%B6/a.png', width: 376 })
  expect(editor.getMarkdown()).not.toContain('data-pm-slice')
  editor.commands.setContent('文字')
  editor.commands.insertContentAt(1, '<img src="a.png" width="200" data-wiki="true" data-pm-slice="0 0 []">')
  expect(editor.getMarkdown()).toContain('![[a.png|200]]')
  editor.destroy()
})

it('正文以单独一张图结尾时文档结构合法，编辑器不报错', () => {
  for (const image of ['![[a.png|200]]', '![a](附件/a.png)']) {
    const editor = new Editor({ extensions: editorExtensions(), content: `文字\n\n${image}`, contentType: 'markdown' })
    expect(() => editor.state.doc.check()).not.toThrow()
    expect(editor.state.doc.lastChild?.type.name).toBe('paragraph')
    expect(editor.getMarkdown().trim()).toBe(`文字\n\n${image}`)
    editor.destroy()
  }
})

it('正文高亮使用 Tiptap 命令，原有等号样本仍可往返', () => {
  const editor = new Editor({ extensions: editorExtensions(), content: '==a=b==', contentType: 'markdown' })
  expect(editor.getHTML()).toContain('<mark')
  editor.commands.setTextSelection({ from: 1, to: 4 })
  expect(editor.commands.toggleHighlight()).toBe(true)
  expect(editor.getMarkdown()).toBe('a=b')
  editor.destroy()
})

describe('正文编辑器的 Markdown 往返', () => {
  it('表格内容、对齐和任务勾选状态可往返', () => {
    const md = '| 名称 | 数值 |\n| :--- | ---: |\n| **测试** | 42 |\n\n- [ ] 待办\n- [x] 已完成'
    const out = roundTrip(md)
    expect(out).toContain('**测试**')
    expect(out).toContain('42')
    expect(out).toMatch(/\|\s*:?-+:?\s*\|\s*-+:\s*\|/)
    expect(out).toContain('- [ ] 待办')
    expect(out).toContain('- [x] 已完成')
    const editor = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' })
    expect(editor.getHTML()).toContain('<table')
    expect(editor.getHTML()).toContain('data-type="taskList"')
    editor.destroy()
  })
  it('小标题、列表、加粗、引用原样进出', () => {
    expect(roundTrip(BODY).trim()).toBe(BODY)
  })
  it('图片中的文字折叠框（Obsidian callout）原样进出', () => {
    const md = ['### 配色', '', '- 白底黑字', '', '> [!info]- 图片中的文字', '> 第一行', '> 第二行'].join('\n')
    expect(roundTrip(md).trim()).toBe(md)
  })
  it('没写标题的提示框把标记连同后面的换行一起藏起', () => {
    const md = '> [!IMPORTANT]\n> **破局思路**：正文内容'
    const editor = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' })
    const mark = editor.view.dom.querySelector('.callout-mark')
    expect(mark?.textContent).toBe('[!IMPORTANT]\n')
    expect(fixCallouts(editor.getMarkdown()).trim()).toBe(md)
    editor.destroy()
  })
})

it('正文编辑保留代码块、行内代码、链接地址和分割线', () => {
  const md = [
    '```js',
    'const answer = 42',
    '```',
    '',
    '使用 `answer`，访问[链接](https://example.invalid)。',
    '',
    '---',
  ].join('\n')
  const out = roundTrip(md)
  expect(out).toContain('```js\nconst answer = 42\n```')
  expect(out).toContain('`answer`')
  expect(out).toContain('[链接](https://example.invalid)')
  expect(out).toContain('---')
})
