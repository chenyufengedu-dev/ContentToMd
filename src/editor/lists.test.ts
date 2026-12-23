// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'
import { editorExtensions } from './extensions'
import { buildBlockBaseline, serializePreservingBlocks } from './preserveMarkdown'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach((e) => e.destroy()))

function open(md: string) {
  const editor = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' })
  editors.push(editor)
  editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
  const baseline = buildBlockBaseline(editor, md)
  return { editor, baseline, save: () => serializePreservingBlocks(editor, baseline) }
}
/** 文档结构，如 bulletList(listItem(paragraph("甲"))) */
const shape = (editor: Editor) => editor.state.doc.toString()
/** 光标放到某段文字的开头 */
function cursorBefore(editor: Editor, text: string) {
  let at = -1
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text === text) at = pos
  })
  expect(at).toBeGreaterThan(0)
  editor.commands.setTextSelection(at)
}
const pressEnter = (editor: Editor) =>
  editor.commands.splitListItem('listItem') || editor.commands.splitListItem('taskItem')

describe('空的列表项', () => {
  it.each([
    ['圆点列表', '- 甲\n- 乙'],
    ['正文后面的圆点列表', '首段\n\n* 甲\n* 乙'],
    ['编号列表', '1. 甲\n2. 乙'],
    ['待办清单', '- [ ] 甲\n- [ ] 乙'],
    ['圆点子列表', '- 上级\n  - 甲\n  - 乙'],
    ['编号子列表', '1. 上级\n   1. 甲\n   2. 乙'],
    ['圆点里的编号子列表', '- 上级\n  1. 甲\n  2. 乙'],
    ['待办子清单', '- [ ] 上级\n  - [ ] 甲\n  - [ ] 乙'],
    ['待办里的圆点子列表', '- [ ] 上级\n  - 甲\n  - 乙'],
  ])('%s：在每一项开头按回车，保存后重新打开结构不变', (_name, md) => {
    for (const text of ['甲', '乙']) {
      const { editor, save } = open(md)
      cursorBefore(editor, text)
      expect(pressEnter(editor)).toBe(true)
      expect(shape(open(save()).editor)).toBe(shape(editor))
    }
  })

  it.each([
    ['圆点列表', '- 甲\n- 乙'],
    ['编号列表', '1. 甲\n2. 乙'],
    ['待办清单', '- [ ] 甲\n- [ ] 乙'],
    ['圆点子列表', '- 上级\n  - 乙'],
    ['编号子列表', '1. 上级\n   1. 乙'],
    ['圆点里的编号子列表', '- 上级\n  1. 甲\n  2. 乙\n\n末段'],
    ['待办里的编号子列表', '- [ ] 上级\n  1. 乙'],
  ])('%s：在末尾添一个空项，保存后重新打开结构不变', (_name, md) => {
    const { editor, save } = open(md)
    cursorBefore(editor, '乙')
    editor.commands.setTextSelection(editor.state.selection.from + 1)
    expect(pressEnter(editor)).toBe(true)
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it.each([
    ['圆点', '- 上级\n  - 甲\n- 下一项'],
    ['编号', '1. 上级\n   1. 甲\n2. 下一项'],
    ['圆点里的编号', '- 上级\n  1. 甲'],
    ['待办', '- [ ] 上级\n  - [ ] 甲'],
  ])('%s：在上级文字末尾按回车，下面的子列表跟着新的空项走，重新打开不变', (_name, md) => {
    const { editor, save } = open(md)
    cursorBefore(editor, '上级')
    editor.commands.setTextSelection(editor.state.selection.from + 2)
    expect(pressEnter(editor)).toBe(true)
    const again = open(save()).editor
    expect(shape(again)).toBe(shape(editor))
    expect(() => again.state.doc.check()).not.toThrow()
  })

  it('子列表第一项是空的、下面还有一层时，上级文字不变成标题', () => {
    const { editor, save } = open('- 上级\n  - 甲\n    - 乙')
    cursorBefore(editor, '甲')
    editor.view.dispatch(editor.state.tr.delete(editor.state.selection.from, editor.state.selection.from + 1))
    expect(shape(editor)).toContain('paragraph("上级"), bulletList(listItem(paragraph, bulletList')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('文末单独一行「a.」仍是普通文字', () => {
    expect(shape(open('首段\n\na.').editor)).toBe('doc(paragraph("首段"), paragraph("a."))')
  })

  it('别处写的「- 」空项按列表显示，没改时一字不动，改别处也不动它', () => {
    const md = '首段\n\n* \n* 甲\n\n末段'
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(shape(editor)).toContain('bulletList(listItem(paragraph), listItem(paragraph("甲")))')
    expect(save()).toBe(md)
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改' + md)
  })

  it('文末的空编号项没有空格时，改别处不给它加空格', () => {
    const md = '首段\n\n1. 甲\n2.'
    const { editor, save } = open(md)
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改' + md)
  })

  it('编号列表的空项里能放光标、写字', () => {
    const { editor, save } = open('1. \n2. 甲')
    expect(() => editor.state.doc.check()).not.toThrow()
    editor.commands.setTextSelection(3)
    editor.commands.insertContent('新')
    expect(save()).toBe('1. 新\n2. 甲')
  })
})

describe('待办清单前后的空行', () => {
  it.each([
    ['前面', '首段\n\n\n\n- [ ] 甲', 'paragraph("首段"), paragraph, taskList'],
    ['后面', '- [ ] 甲\n\n\n\n末段', 'taskList(taskItem(paragraph("甲"))), paragraph, paragraph("末段")'],
    ['两份清单中间', '- [ ] 甲\n\n\n\n- [ ] 乙', 'taskList(taskItem(paragraph("甲"))), paragraph, taskList'],
  ])('%s多出来的空行会显示，改别处时保持不变', (_name, md, expected) => {
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(shape(editor)).toContain(expected)
    expect(save()).toBe(md)
    const text = editor.state.doc.firstChild!.textContent
    cursorBefore(editor, text)
    editor.commands.insertContent('改')
    expect(save()).toBe(md.replace(text, '改' + text))
  })

  it('下面紧跟正文时照旧', () => {
    const md = '- [ ] 甲\n正文\n\n末段'
    const { editor, save } = open(md)
    editor.view.dispatch(editor.state.tr.insertText('改', editor.state.doc.content.size - 1))
    expect(save()).toBe(md + '改')
  })
})

describe('列表后面的空行', () => {
  it.each([
    ['两个编号列表', '1. 一\n2. 二\n\n&nbsp;\n\n1. 甲\n2. 乙'],
    ['两个圆点列表', '- 一\n\n&nbsp;\n\n- 甲'],
    ['圆点列表和待办清单', '- 一\n\n&nbsp;\n\n- [ ] 甲'],
    ['列表和缩进代码', '- 一\n\n&nbsp;\n\n    代码'],
  ])('%s中间再添一个空行，保存后重新打开还是分开的', (_name, md) => {
    const { editor, save } = open(md)
    editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize + 1)
    editor.commands.splitBlock()
    const saved = save()
    expect(shape(open(saved).editor)).toBe(shape(editor))
  })

  it('改过的列表符号变得和相邻列表一样时，中间的空行仍把两个列表分开', () => {
    const { editor, save } = open('- 一\n\n\n\n* 甲')
    cursorBefore(editor, '甲')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('不会并到一起的，不写 &nbsp;', () => {
    const { editor, save } = open('- 一\n\n1. 甲\n\n末段')
    editor.commands.insertContentAt(editor.state.doc.firstChild!.nodeSize, { type: 'paragraph' })
    expect(save()).toBe('- 一\n\n\n\n1. 甲\n\n末段')
  })

  it.each([
    ['编号列表', '1. 甲\n\n \n\n\n'],
    ['编号列表，空格在最后一行', '1. 甲\n\n\n\n\n \n'],
    ['缩进代码', '    代码\n\n \n\n\n\n'],
  ])('%s后面夹着只有空格的行时，改别处不重排其余内容', (_name, block) => {
    const md = `首段\n\n${block}* 项\n\n| a |\n|:-:|\n| b |`
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改' + md)
  })
})
