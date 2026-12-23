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

describe('列表里和缩进过的代码块、图片', () => {
  const indent = (text: string, by: string) => text.replace(/^/gm, by)
  const code = '```js\nif (a) {\n  x = 1\n}\n```'
  const codeNode = 'codeBlock("if (a) {\\n  x = 1\\n}")'

  it.each([
    ['圆点，2 格', '- 甲\n', '  '],
    ['圆点，3 格', '- 甲\n', '   '],
    ['圆点，4 格', '- 甲\n', '    '],
    ['圆点，Tab', '- 甲\n', '\t'],
    ['圆点，中间空一行', '- 甲\n\n', '    '],
    ['圆点，符号后面直接换行', '- \n', '  '],
    ['圆点，符号后面直接换行再缩进 4 格', '- \n', '    '],
    ['编号，3 格', '1. 甲\n', '   '],
    ['编号，Tab', '1. 甲\n', '\t'],
    ['编号，编号后面直接换行', '1. \n', '   '],
    ['待办，2 格', '- [ ] 甲\n', '  '],
    ['待办，4 格', '- [ ] 甲\n', '    '],
    ['待办，Tab', '- [ ] 甲\n', '\t'],
  ])('%s：代码块看得见，改同一个列表后内容不变', (_name, head, by) => {
    const item = head.startsWith('1') ? '2. 戊' : head.startsWith('- [') ? '- [ ] 戊' : '- 戊'
    const md = `${head}${indent(code, by)}\n${item}`
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(shape(editor)).toContain(codeNode)
    expect(() => editor.state.doc.check()).not.toThrow()
    expect(save()).toBe(md)
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    let again = open(save()).editor
    expect(shape(again)).toBe(shape(editor))
    // 再改一次，代码也不会越缩越多
    cursorBefore(again, '改戊')
    const baseline2 = buildBlockBaseline(again, save())
    again.commands.insertContent('再')
    const twice = serializePreservingBlocks(again, baseline2)
    again = open(twice).editor
    expect(shape(again)).toContain(codeNode)
  })

  it.each([' ', '  ', '   '])('不在列表里、前面有空格（%j）的代码块，改别处时原样保留', (by) => {
    const md = `首段\n\n${indent(code, by)}\n\n末段`
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(shape(editor)).toContain(codeNode)
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改' + md)
  })

  it.each([
    ['图片', '![图](a.png)', 'listItem(paragraph(image))'],
    ['图片和文字', '![图](a.png) 字', 'listItem(paragraph(image, " 字"))'],
    ['正文', '正文 **粗**', 'listItem(paragraph("正文 ", bold("粗")))'],
    ['标题', '# 标题', 'listItem(paragraph, heading("标题"))'],
    ['引用', '> 一\n> 二', 'listItem(paragraph, blockquote(paragraph("一\\n二")))'],
    ['表格', '| a |\n| --- |\n| b |', 'listItem(paragraph, table('],
  ])('「- 」后面直接换行，下一行是%s：结构完整，改同一个列表后不变', (_name, block, expected) => {
    const { editor, save } = open(`- \n${indent(block, '  ')}\n- 戊`)
    expect(shape(editor)).toContain(expected)
    expect(() => editor.state.doc.check()).not.toThrow()
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('列表项有两段时，在第一段末尾按回车，第二段还在列表里', () => {
    const { editor, save } = open('- 一\n\n  第二段\n- 二')
    cursorBefore(editor, '一')
    editor.commands.setTextSelection(editor.state.selection.from + 1)
    expect(pressEnter(editor)).toBe(true)
    expect(shape(open(save()).editor)).toBe(
      'doc(bulletList(listItem(paragraph("一")), listItem(paragraph("第二段")), listItem(paragraph("二"))), paragraph)',
    )
  })

  it('编号列表里圆点子项的代码块不跑到外层，代码的 Tab 也不变', () => {
    const md = '1. 甲\n\t- 乙\n\n\t\t```make\n\t\tall:\n\t\t\tgo\n\t\t```\n2. 戊'
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(shape(editor)).toContain('listItem(paragraph("乙"), codeBlock(')
    expect(save()).toBe(md)
  })

  it.each(['   ', '    ', '\t'])('编号下面缩进 %j 的圆点子列表，各项是同一层', (by) => {
    const md = `1. 甲\n${by}- 乙\n${by}- 丙\n${by}  - 丁\n2. 戊`
    const { editor, save } = open(md)
    expect(shape(editor)).toBe(
      'doc(orderedList(listItem(paragraph("甲"), bulletList(listItem(paragraph("乙")), listItem(paragraph("丙"), bulletList(listItem(paragraph("丁")))))), listItem(paragraph("戊"))), paragraph)',
    )
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('待办下面只缩进 1 格的文字不少字', () => {
    const { editor, save } = open('- [ ] 甲\n 说明\n- [ ] 戊')
    expect(editor.state.doc.textContent).toBe('甲说明戊')
    expect(save()).toBe('- [ ] 甲\n 说明\n- [ ] 戊')
  })

  it.each(['   ', '    ', '\t'])('「- 」后面直接换行，正文缩进 %j，开头不带多余空格', (by) => {
    const { editor, save } = open(`- \n${by}正文\n- 戊`)
    expect(shape(editor)).toContain('listItem(paragraph("正文"))')
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(save()).toBe('- 正文\n- 改戊')
  })

  it.each(['  ', '   ', '    ', '\t'])('「- 」后面直接换行，图片缩进 %j 也看得见', (by) => {
    const { editor, baseline } = open(`- \n${by}![图](a.png)\n- 戊`)
    expect(baseline).not.toBeNull()
    expect(shape(editor)).toContain('listItem(paragraph(image))')
  })

  it('「- 」后面直接换行，下面有两段缩进的文字，开头不带多余空格', () => {
    const { editor } = open('- \n\t段一\n\n\t段二\n- 戊')
    expect(shape(editor)).toContain('listItem(paragraph("段一"), paragraph("段二"))')
  })

  it('待办下面缩进两层的代码块照样看得见', () => {
    const { editor } = open(`- [ ] 甲\n${indent(code, '\t\t')}\n- [ ] 戊`)
    expect(shape(editor)).toContain(codeNode)
  })

  it.each([
    ['编号', '1. 甲\n        深\n\n   浅\n2. 戊'],
    ['待办', '- [ ] 甲\n        深\n\n  浅\n- [ ] 戊'],
  ])('%s下面一段比一段缩进浅，文字都在、不报错', (_name, md) => {
    const { editor, save } = open(md)
    expect(editor.state.doc.textContent.replace(/\s/g, '')).toBe('甲深浅戊')
    expect(save()).toBe(md)
  })

  it('编号列表里代码自己的 Tab 不变', () => {
    const { editor } = open('1. 甲\n\t```make\n\tall:\n\t\tgo\n\t```')
    expect(editor.state.doc.textContent).toBe('甲all:\n\tgo')
  })

  it('编号后面直接跟代码块，后面还有别的内容时，各段原样保留', () => {
    const md = '首段\n\n1. ```js\n   x\n   ```\n2. ~~~\n   y\n   ~~~\n\n   说明\n\n末段\n\n1. 又一个'
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(shape(editor)).toContain('codeBlock("x")), listItem(paragraph, codeBlock("y"), paragraph("说明"))')
    expect(editor.state.doc.textContent).toBe('首段xy说明末段又一个')
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改' + md)
  })

  it('编号后面直接跟代码块，代码不多出空格', () => {
    const { editor, save } = open('1. ```js\n   if (a) {\n     x = 1\n   }\n   ```\n2. 戊')
    expect(shape(editor)).toContain('codeBlock("if (a) {\\n  x = 1\\n}")')
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('代码块结束后，后面编号项里的子列表仍是同一层', () => {
    const { editor } = open('1. 甲\n\t```\n\tx\n\t```\n2. 乙\n\t- 丙\n\t- 丁')
    expect(shape(editor)).toContain('bulletList(listItem(paragraph("丙")), listItem(paragraph("丁")))')
  })

  it.each(['1. 甲\n   ```\n   x', '- [ ] 甲\n  ```\n  x'])(
    '列表里的代码块没有结尾，后面的正文不被并进列表：%j',
    (head) => {
      const { editor } = open(`${head}\n\n末段`)
      expect(editor.state.doc.lastChild!.textContent || editor.state.doc.child(1).textContent).toBe('末段')
    },
  )

  it('待办里的代码块没有结尾、下一行就顶格写正文，正文不进代码块', () => {
    const { editor } = open('- [ ] 甲\n  ```\n  x\n末段')
    expect(shape(editor)).toContain('codeBlock("x"))), paragraph("末段")')
  })

  it('待办下面先有说明再有子项，改后重新打开不变', () => {
    const { editor, save } = open('- [ ] 甲\n    说明\n    - [ ] 子\n    - [ ] 丑\n- [ ] 戊')
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('列表项一开头就是代码块时，改列表后代码还在列表里', () => {
    const { editor, save } = open('- ```js\n  x\n  ```\n- 戊')
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(save()).toBe('- \n  ```js\n  x\n  ```\n- 改戊')
  })

  it('「- # 标题」照旧，改同一个列表不改写它', () => {
    const { editor, save } = open('- # 标题\n- 戊')
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(save()).toBe('- # 标题\n- 改戊')
  })

  it('待办下面用 Tab 缩进的文字和子项一个字都不少', () => {
    const md = '- [ ] 甲\n\t说明文字\n\t- [ ] 子项\n\t\t- [ ] 孙项\n- [ ] 戊\n\n末段'
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(editor.state.doc.textContent.replace(/\s/g, '')).toBe('甲说明文字子项孙项戊末段')
    expect(save()).toBe(md)
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })
})

describe('不带空格的空编号和空的子列表', () => {
  it('中间有「2.」时，改别处不重排其余内容', () => {
    const md = '首段\n\n* 项\n\n1. 甲\n2.\n\n末段'
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改' + md)
  })

  it.each(['- \n  1. \n  2. 乙\n- 戊', '- \n  - \n  - 乙\n- 戊'])(
    '上级和子列表第一项都是空的，改后重新打开不变：%j',
    (md) => {
      const { editor, save } = open(md)
      cursorBefore(editor, '戊')
      editor.commands.insertContent('改')
      expect(shape(open(save()).editor)).toBe(shape(editor))
    },
  )
})
