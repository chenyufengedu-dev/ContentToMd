// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './extensions'

const html = (md: string) => {
  const editor = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' })
  const out = { html: editor.getHTML(), md: editor.getMarkdown() }
  editor.destroy()
  return out
}

describe('中文加粗', () => {
  it('** 挨着中文标点也算加粗，写出不变', () => {
    const md = '会被误读为**「不可用 / 已禁用」**——这不是风格问题'
    const out = html(md)
    expect(out.html).toContain('<strong>「不可用 / 已禁用」</strong>')
    expect(out.md).toBe(md)
  })
  it('普通加粗和斜体嵌套照旧', () => {
    expect(html('前**加粗 *斜* 字**后').html).toContain('<strong>加粗 <em>斜</em> 字</strong>')
    expect(html('a ** b ** c').html).not.toContain('<strong>')
  })
})
