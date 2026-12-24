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

describe('混着套的列表里，后面的内容不丢', () => {
  const text = (md: string) => {
    const { editor, baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(save()).toBe(md)
    return editor.state.doc.textContent.replace(/\s/g, '')
  }
  const editKeeps = (md: string) => {
    const { editor, save } = open(md)
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  }

  it.each([
    [
      '待办里的编号子项',
      '- [ ] 甲\n    1. ```js\n       码\n       ```\n        1. 子\n    2. 乙\n- [ ] 戊',
      '甲码子乙戊',
    ],
    ['待办里的编号子项，缩进 2 格', '- [ ] 甲\n  1. ```js\n     码\n     ```\n  2. 乙\n- [ ] 戊', '甲码乙戊'],
    ['编号里的圆点子项', '1. 甲\n   - ```js\n     码\n     ```\n   - 乙\n2. 戊', '甲码乙戊'],
    [
      '待办里的圆点子项，后面有 Tab 说明',
      '- [ ] 甲\n\t- ```js\n\t  码\n\t  ```\n- [ ] 戊\n\t说明文字',
      '甲码戊说明文字',
    ],
    ['待办后面直接跟代码块', '- [ ] ```js\n  码\n  ```\n- [ ] 戊\n\t说明文字', '码戊说明文字'],
    ['待办后面直接跟代码块，代码缩进 6 格', '- [ ] ```js\n      码\n      ```\n- [ ] 戊', '码戊'],
  ])('%s一开头就是代码块', (_name, md, expected) => {
    expect(text(md)).toBe(expected)
    expect(shape(open(md).editor)).toContain('codeBlock("码")')
    editKeeps(md)
  })

  it('子项一开头是代码块时，后面的同级项还是同一层', () => {
    const { editor } = open('- [ ] 甲\n  1. ```js\n     码\n     ```\n  2. 乙')
    expect(shape(editor)).toContain('orderedList(listItem(paragraph, codeBlock("码")), listItem(paragraph("乙")))')
  })

  it.each([
    ['第一项多一个空格', ' 1. 甲\n2. 乙\n3. 戊', '甲乙戊'],
    ['子项前深后浅', '1. 甲\n      1. 子\n   2. 丑\n2. 戊', '甲子丑戊'],
    ['前深后浅，下面带代码', '  1. 甲\n     ```\n     码\n     ```\n1. 戊\n   ```\n   块\n   ```', '甲码戊块'],
  ])('编号列表%s，一项都不少', (_name, md, expected) => {
    expect(text(md)).toBe(expected)
    editKeeps(md)
  })

  it('编号子项前深后浅时，再下一层和里面的圆点子项层级不变', () => {
    const { editor } = open('1. 甲\n      1. 子\n   2. 丑\n     1. 孙\n   3. 寅\n      - 圆\n        - 点\n2. 戊')
    expect(shape(editor)).toContain(
      'orderedList(listItem(paragraph("子")), listItem(paragraph("丑"), orderedList(listItem(paragraph("孙")))), listItem(paragraph("寅"), bulletList(listItem(paragraph("圆"), bulletList(listItem(paragraph("点")))))))',
    )
  })

  it('编号后面直接跟代码块、用 Tab 缩进时，代码不多出空格', () => {
    expect(shape(open('1. ```js\n\t外\n\t  内\n\t```\n2. 戊').editor)).toContain('codeBlock("外\\n  内")')
  })

  it.each([
    ['列表外', '````md\n```js\n码\n```\n````\n\n戊'],
    ['列表里', '- 甲\n  ````md\n  ```js\n  码\n  ```\n  ````\n- 戊'],
  ])('%s的代码块里自己有 ```，改后不会断成几块', (_name, md) => {
    const { editor, save } = open(md)
    expect(shape(editor)).toContain('codeBlock("```js\\n码\\n```")')
    cursorBefore(editor, '```js\n码\n```')
    editor.commands.insertContent('改')
    expect(save()).toContain('````md')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('待办后面直接跟代码块，代码自己的缩进不变', () => {
    expect(shape(open('- [ ] ```js\n  外\n    内\n  ```').editor)).toContain('codeBlock("外\\n  内")')
    expect(shape(open('- [ ] ```js\n      外\n        内\n      ```').editor)).toContain('codeBlock("外\\n  内")')
  })

  it('编号列表的代码块里有「1. 」开头的行，代码块不被拆开', () => {
    const md = '1. 甲\n   ```\n   1. 第一\n     a. 小\n   2. 第二\n   ```\n2. 戊'
    expect(shape(open(md).editor)).toContain('codeBlock("1. 第一\\n  a. 小\\n2. 第二")), listItem(paragraph("戊"))')
    editKeeps(md)
  })

  it.each([
    ['代码块', '- 甲\n  ```\n  码\n  ```\n  **粗** ![图](a.png)\n- 戊'],
    ['子列表', '- 甲\n  - 子\n\n  **粗** ![图](a.png)\n- 戊'],
    ['开头的代码块', '- ```\n  码\n  ```\n  **粗** ![图](a.png)\n- 戊'],
  ])('列表项里%s后面紧跟的粗体和图片，改后不写坏', (_name, md) => {
    const { editor, save } = open(md)
    expect(() => editor.state.doc.check()).not.toThrow()
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(save()).toContain('**粗** ![图](a.png)')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it.each([
    '1. 甲\n   ```\n   1. 码\n   ```\n2. 戊',
    '1. 甲\n   ```\n   1. 码\n2. 戊',
    '- 上\n  1. 甲\n     ```\n     1. 码\n     ```\n  - [ ] 乙\n    1. ```\n       2. 码\n       ```\n- 戊',
    '- 圆\n- [ ] 乙\n  1. 甲\n     ```\n     1. 码\n     ```\n- 戊',
    '> 1. 甲\n>    ```\n>    1. 码\n>    ```\n>\n> 戊',
  ])('解析时临时加的记号不留在笔记里：%j', (md) => {
    const { editor, save } = open(md)
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(JSON.stringify(editor.getJSON()) + save()).not.toMatch(/[\uE000-\uF8FF\uFDD0-\uFDEF]/)
  })

  it.each([
    ['图片', '![图](a.png)'],
    ['粗体', '**粗**'],
  ])('圆点列表下的待办，第二行是%s，改后不写坏', (_name, line) => {
    const md = `- 上\n  - [ ] 甲\n    ${line}\n- 戊`
    const { editor, save } = open(md)
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(save()).toContain(line)
    expect(save()).not.toContain('\\')
  })

  it('代码行缩进比 ``` 还浅时不切掉字，空行后顶格的正文不进列表', () => {
    expect(text('- [ ] 甲\n    ```\n  浅码\n    ```\n- [ ] 戊')).toBe('甲浅码戊')
    const { editor } = open('1. 甲\n\n正文\n\n\t代码')
    expect(shape(editor)).toContain('listItem(paragraph("甲"))), paragraph("正文")')
  })

  it.each([
    ['圆点', '- 甲\n  ```\n  \t码\n  前\t后\n  ```\n- 戊'],
    ['圆点（Tab 缩进）', '- 甲\n\t```\n\t\t码\n\t前\t后\n\t```\n- 戊'],
    ['圆点符号后面', '- ```\n  \t码\n  前\t后\n  ```\n- 戊'],
    ['两层圆点', '- 上级\n  - 甲\n    ```\n    \t码\n    前\t后\n    ```\n- 戊'],
    ['两层圆点（Tab 缩进）', '- 上级\n\t- 甲\n\t\t```\n\t\t\t码\n\t\t前\t后\n\t\t```\n- 戊'],
    ['圆点子项后面的上一层', '- 上级\n  - 子\n\n  ```\n  \t码\n  前\t后\n  ```\n- 戊'],
    ['编号里的圆点', '1. 上级\n   - 甲\n     ```\n     \t码\n     前\t后\n     ```\n2. 戊'],
    ['圆点里的编号', '- 上级\n  1. 甲\n     ```\n     \t码\n     前\t后\n     ```\n- 戊'],
    ['圆点里的待办', '- 上级\n  - [ ] 甲\n    ```\n    \t码\n    前\t后\n    ```\n- 戊'],
    ['待办里的圆点', '- [ ] 上级\n  - 甲\n    ```\n    \t码\n    前\t后\n    ```\n- [ ] 戊'],
    ['待办', '- [ ] 甲\n  ```\n  \t码\n  前\t后\n  ```\n- [ ] 戊'],
  ])('%s里代码自己的 Tab，改别的项后也不变', (_name, md) => {
    const { editor, save } = open(md)
    expect(save()).toBe(md)
    expect(shape(editor)).toContain('codeBlock("\\t码\\n前\\t后")')
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it('列表里没有结尾的代码块带 Tab 时，下一行顶格的正文不进代码块', () => {
    const { editor } = open('- 甲\n  ```\n  \t码\n正文')
    expect(shape(editor)).toContain('paragraph("正文")')
  })

  it.each([
    ['结尾的 ```', '- 甲\n  ```\n  \t码\n ```\n'],
    ['第二行代码', '- 甲\n  ```\n  \t码\n 码\n  ```\n'],
    ['两层列表里结尾的 ```', '- 上级\n  - 甲\n    ```\n    \t码\n   ```\n- 乙\n'],
  ])('列表里带 Tab 的代码，%s少缩进一格，没编辑时原样不变', (_name, md) => {
    const { baseline, save } = open(md)
    expect(baseline).not.toBeNull()
    expect(save()).toBe(md)
  })

  const PARENTS = {
    单独: ['', 0],
    圆点里: ['- 上级\n', 2],
    编号里: ['1. 上级\n', 3],
    待办里: ['- [ ] 上级\n', 2],
  } as const
  const BELOW: Record<string, string[]> = {
    说明: ['说明'],
    图片: ['![图](a.png)'],
    代码块: ['```', '码', '```'],
    圆点子项: ['- 子'],
    编号子项: ['1. 子'],
    子待办: ['- [ ] 子'],
  }
  const cases = Object.entries(PARENTS).flatMap(([where, [head, base]]) =>
    [0, 1, 2, 3].flatMap((more) => Object.keys(BELOW).map((kind) => [where, base + more, kind, head] as const)),
  )
  it.each(cases)('%s的待办前面空 %i 格，下面的%s仍属于这一项，改别的项后也不变', (_where, indent, kind, head) => {
    const pad = ' '.repeat(indent)
    const below = BELOW[kind].map((line) => `${pad}  ${line}\n`).join('')
    const { editor, save } = open(`${head}${pad}- [ ] 甲\n${below}${pad}- [ ] 乙`)
    expect(shape(editor)).toMatch(/taskItem\(paragraph\("甲"\), .+\), taskItem\(paragraph\("乙"\)\)/)
    if (kind !== '代码块') expect(shape(editor)).not.toContain('codeBlock')
    cursorBefore(editor, '乙')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  it.each([
    [
      '更浅的说明',
      '- [ ] 上级\n   - [ ] 子\n  说明\n- [ ] 乙',
      'taskList(taskItem(paragraph("子"))), paragraph("说明"))',
    ],
    [
      '编号里的待办后面还有编号',
      '- [ ] 上级\n  1. 甲\n     - [ ] 子\n  2. 丙\n     - [ ] 丁\n- [ ] 乙',
      'listItem(paragraph("丙"), taskList(taskItem(paragraph("丁"))))',
    ],
    [
      '同一层的圆点和它的第二行',
      '- [ ] 上级\n - [ ] 子\n - 丙\n    第二行\n- [ ] 乙',
      'bulletList(listItem(paragraph("丙\\n第二行")))',
    ],
  ])('待办移了缩进后，%s仍属于上一层，改别的项后也不变', (_name, md, expected) => {
    const { editor, save } = open(md)
    expect(shape(editor)).toContain(expected)
    cursorBefore(editor, '乙')
    editor.commands.insertContent('改')
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  const UNITS = [
    ['2 格', '  '],
    ['3 格', '   '],
    ['4 格', '    '],
    ['Tab', '\t'],
  ] as const
  const deep = UNITS.flatMap(([size, unit]) =>
    ['- [ ]', '1.'].flatMap((outer) =>
      ['-', '- [ ]', '1.'].flatMap((middle) =>
        ['- [ ]', '1.'].map((inner) => [size, outer, middle, inner, unit] as const),
      ),
    ),
  )
    // 编号里的内容要空 3 格以上才算下一层
    .filter(([size, outer, middle]) => size !== '2 格' || (outer !== '1.' && middle !== '1.'))
  it.each(deep)(
    '每层缩进 %s：「%s」下面的「%s」夹着更深的「%s」，后面的同级项不错层',
    (_size, outer, middle, inner, unit) => {
      const md = `${outer} 任务\n${unit}${middle} 甲\n${unit}${middle} 乙\n${unit}${unit}${inner} 子\n${unit}${middle} 丙\n${outer} 末`
      const { editor, save } = open(md)
      const kind = (mark: string) =>
        mark === '- [ ]' ? ['taskList', 'taskItem'] : [mark === '-' ? 'bulletList' : 'orderedList', 'listItem']
      const [oList, oItem] = kind(outer)
      const [mList, mItem] = kind(middle)
      const [iList, iItem] = kind(inner)
      const p = (text: string) => `paragraph("${text}")`
      const expected = (last: string) =>
        `${oList}(${oItem}(${p('任务')}, ${mList}(${mItem}(${p('甲')}), ${mItem}(${p('乙')}, ${iList}(${iItem}(${p('子')}))), ${mItem}(${p('丙')}))), ${oItem}(${p(last)}))`
      expect(shape(editor)).toContain(expected('末'))
      cursorBefore(editor, '末')
      editor.commands.insertContent('改')
      expect(shape(open(save()).editor)).toContain(expected('改末'))
    },
  )

  it('待办、编号、圆点套四五层时，最里面的编号项不丢也不错层', () => {
    const md = '- [ ] 甲\n\t1. 乙\n\t\t- 丙\n\t\t\t- [ ] 丁\n\t\t- 庚\n\t\t\t1. 子\n\t\t\t2. 丑\n\t2. 己\n- [ ] 戊'
    expect(text(md)).toBe('甲乙丙丁庚子丑己戊')
    expect(shape(open(md).editor)).toContain(
      'listItem(paragraph("庚"), orderedList(listItem(paragraph("子")), listItem(paragraph("丑")))))), listItem(paragraph("己"))',
    )
    editKeeps(md)
  })

  it.each([
    ['隔一段说明', '1. 甲\n   - 乙\n\n     说明\n\n     1. 子\n     2. 丑\n   - 丙\n2. 戊'],
    ['里面还有代码', '1. 甲\n   - 乙\n     1. 子\n        ```\n        1. 码\n        ```\n     2. 丑\n   - 丙\n2. 戊'],
    ['编号后面直接跟代码', '1. 甲\n   - 乙\n     1. ```\n        1. 码\n        ```\n     2. 丑\n   - 丙\n2. 戊'],
  ])('编号下面的圆点里再套编号，%s，也都在圆点里', (_name, md) => {
    const { editor } = open(md)
    expect(shape(editor)).toMatch(
      /^doc\(orderedList\(listItem\(paragraph\("甲"\), bulletList\(listItem\(paragraph\("乙"\).*orderedList\(.*paragraph\("丑"\)\)\)\), listItem\(paragraph\("丙"\)\)\)\), listItem\(paragraph\("戊"\)\)\)/,
    )
    if (md.includes('码')) expect(shape(editor)).toContain('codeBlock("1. 码")')
    editKeeps(md)
  })

  it.each([
    ['圆点', ' 1. 戊\n - 乙\n - 丙\n\n正文', '1. 改戊\n\n- 乙\n- 丙\n\n正文'],
    ['圆点再接编号', '  1. 戊\n  - 乙\n  1. 丙', '1. 改戊\n\n- 乙\n1. 丙'],
  ])('整个列表前面多了空格，后面平级的%s不会因为改了前一个就挂到它里面', (_name, md, expected) => {
    const { editor, save } = open(md)
    expect(save()).toBe(md)
    cursorBefore(editor, '戊')
    editor.commands.insertContent('改')
    expect(save()).toBe(expected)
    expect(shape(open(save()).editor)).toBe(shape(editor))
  })

  const MIXED = [
    ['-', '1.', '-'],
    ['1.', '-', '1.'],
    ['- [ ]', '1.', '- [ ]'],
    ['1.', '- [ ]', '1.'],
  ]
  const mixed = ['1.', '-', '- [ ]'].flatMap((outer) =>
    MIXED.map((marks) => [outer, marks.join('」「'), marks] as const),
  )
  it.each(mixed)('「%s」下面平级混排「%s」，改后重开也都还是平级', (outer, _name, [a, b, c]) => {
    const md = `${outer} 甲\n    ${a} 乙\n    ${b} 丙\n    ${c} 丁\n${outer} 戊`
    const list = (mark: string, name: string) => {
      if (mark === '- [ ]') return `taskList(taskItem(paragraph("${name}")))`
      return `${mark === '-' ? 'bulletList' : 'orderedList'}(listItem(paragraph("${name}")))`
    }
    const { editor } = open(md)
    expect(shape(editor)).toContain(`paragraph("甲"), ${list(a, '乙')}, ${list(b, '丙')}, ${list(c, '丁')})`)
    editKeeps(md)
  })
})
