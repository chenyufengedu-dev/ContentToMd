// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from './extensions'
import { buildBlockBaseline, serializePreservingBlocks } from './preserveMarkdown'

const editors: Editor[] = []
function create(md: string) {
  const editor = new Editor({
    extensions: editorExtensions(),
    content: md,
    contentType: 'markdown',
  })
  editors.push(editor)
  editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
  const baseline = buildBlockBaseline(editor, md)
  const save = () => serializePreservingBlocks(editor, baseline)
  return { editor, baseline, save }
}

afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})

describe('改别处一个字，7 种特殊写法与其余内容逐字相同', () => {
  const cases: [string, string][] = [
    ['双链', '开头段\n\n看 [[甲]] 和 [[笔记#小节|别名]]。'],
    ['嵌入笔记', '开头段\n\n![[笔记#小节]]'],
    ['公式（行内与块级）', '开头段\n\n公式 $a_1 * b_1$ 与 $\\frac{a}{b}$。\n\n$$\n\\frac{a_1}{b_1} * c\n$$'],
    ['脚注', '开头段\n\n正文[^1]继续。\n\n[^1]: 脚注内容'],
    ['自定义任务', '开头段\n\n- [/] 进行中\n- [-] 已取消\n- [x] 已完成'],
    ['下标（不破坏删除线）', '开头段\n\n水的化学式是 H~2~O，删除线是 ~~旧词~~。'],
    ['裸链接（不破坏显式链接）', '开头段\n\n访问 https://a.com/a_b?x=1&y=2 与 [标题](https://b.com)。'],
  ]

  it.each(cases)('%s：改第一段一个字后，其余内容逐字相同', (_name, md) => {
    const { editor, baseline, save } = create(md)
    expect(baseline).not.toBeNull()
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save()).toBe('新' + md)
  })
})

describe('改动同一段本身时，双链、公式、脚注等也不坏', () => {
  it('改双链所在段与双链内部文字', () => {
    const md = '参考 [[甲]] 和 [[笔记#小节|别名]]。'
    const { editor, save } = create(md)
    editor.view.dispatch(editor.state.tr.insertText('请', 1))
    expect(save()).toBe('请' + md)
    const posAfterJia = 1 + '请参考 [[甲'.length
    editor.view.dispatch(editor.state.tr.insertText('乙', posAfterJia))
    expect(save()).toBe('请参考 [[甲乙]] 和 [[笔记#小节|别名]]。')
  })

  it('改嵌入笔记所在段，同时图片嵌入 ![[照片.png]] 仍走图片节点', () => {
    const md = '引用 ![[笔记#小节]] 说明。\n\n![[照片.png|280]]'
    const { editor, save } = create(md)
    expect(editor.getJSON().content?.[1].content?.[0].type).toBe('image')
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save()).toBe('新' + md)
  })

  it('改行内公式和块级公式所在段', () => {
    const md = '公式 $a_1 * b_1$ 与 $\\frac{a}{b}$。\n\n$$\n\\frac{a_1}{b_1} * c\n$$'
    const { editor, save } = create(md)
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save()).toBe('新' + md)
    const mathStart = editor.state.doc.child(0).nodeSize
    const text = editor.state.doc.child(1).textBetween(0, editor.state.doc.child(1).content.size, '\n', '\n')
    const cOffset = text.lastIndexOf('c')
    editor.view.dispatch(editor.state.tr.insertText('d', mathStart + 1 + cOffset, mathStart + 1 + cOffset + 1))
    expect(save()).toBe('新公式 $a_1 * b_1$ 与 $\\frac{a}{b}$。\n\n$$\n\\frac{a_1}{b_1} * d\n$$')
  })

  it('改脚注引用所在段与脚注定义本身', () => {
    const md = '正文[^1]继续。\n\n[^1]: 脚注内容'
    const { editor, save } = create(md)
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save()).toBe('新正文[^1]继续。\n\n[^1]: 脚注内容')
    const endPos = editor.state.doc.content.size - 1
    editor.view.dispatch(editor.state.tr.insertText('补充', endPos))
    expect(save()).toBe('新正文[^1]继续。\n\n[^1]: 脚注内容补充')
  })

  it('改自定义任务所在列表的另一项', () => {
    const md = '- [/] 进行中\n- [-] 取消\n- 普通项'
    const { editor, save } = create(md)
    const list = editor.state.doc.child(0)
    editor.view.dispatch(editor.state.tr.insertText('改', list.nodeSize - 3))
    expect(save()).toBe('- [/] 进行中\n- [-] 取消\n- 普通项改')
  })

  it('改下标、删除线和裸链接所在段', () => {
    const md = '化学式 H~2~O 与 ~~旧词~~，见 https://a.com/a_b?x=1&y=2。'
    const { editor, save } = create(md)
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save()).toBe('新' + md)
  })
})

describe('结构编辑与边界场景', () => {
  it('增加、删除、拆分、合并、移动段落时，未改动块保留原写法', () => {
    const md = '前段 [[甲]] 后段\n\n* 列表甲\n* 列表乙\n\n\n~~~py\nprint(1)\n~~~\n\n末尾 $a_1 * b_1$'
    const { editor, save } = create(md)

    // 拆分第一段
    editor.commands.setTextSelection(1 + '前段 [[甲]]'.length)
    editor.commands.splitBlock()
    expect(save()).toBe('前段 [[甲]]\n\n 后段\n\n* 列表甲\n* 列表乙\n\n\n~~~py\nprint(1)\n~~~\n\n末尾 $a_1 * b_1$')

    // 合并回去
    editor.commands.joinBackward()
    expect(save()).toBe(md)

    // 末尾新增一段
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: 'paragraph',
      content: [{ type: 'text', text: '新增段' }],
    })
    expect(save()).toBe(md + '\n\n新增段')

    // 删除第一段
    editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.child(0).nodeSize))
    expect(save()).toBe('* 列表甲\n* 列表乙\n\n\n~~~py\nprint(1)\n~~~\n\n末尾 $a_1 * b_1$\n\n新增段')

    // 把代码块（当前索引 1）移到开头
    const code = editor.state.doc.child(1)
    const codeStart = editor.state.doc.child(0).nodeSize
    editor.view.dispatch(editor.state.tr.delete(codeStart, codeStart + code.nodeSize).insert(0, code))
    expect(save()).toBe('~~~py\nprint(1)\n~~~\n\n* 列表甲\n* 列表乙\n\n末尾 $a_1 * b_1$\n\n新增段')
  })

  it('撤销与重做：撤销后逐字回到原文，重做后仍保留未改块', () => {
    const md = '第一段\n\n* 星号列表\n\n公式 $a_1 * b_1$ 与 [[甲]]'
    const { editor, save } = create(md)
    editor.commands.setTextSelection(1)
    editor.commands.insertContent('改')
    expect(save()).toBe('改' + md)
    editor.commands.undo()
    expect(save()).toBe(md)
    editor.commands.redo()
    expect(save()).toBe('改' + md)
  })

  it('列表、表格、提示框里的内容：未改块原样，改里面时不破坏双链和公式', () => {
    const md = [
      '开头',
      '',
      '> [!info]- 折叠提示',
      '> 里面有 [[甲]] 和 $a_1 * b_1$',
      '',
      '| 列1 | 列2 |',
      '|:---:|---:|',
      '| [[乙]] | $x_1$ |',
    ].join('\n')
    const { editor, save } = create(md)
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save()).toBe('新' + md)

    const quoteTextPos = 1 + editor.state.doc.child(0).nodeSize + 2
    editor.view.dispatch(editor.state.tr.insertText('补充', quoteTextPos + '[!info]- 折叠提示\n'.length))
    const out = save()
    expect(out).toContain('[[甲]]')
    expect(out).toContain('$a_1 * b_1$')
    expect(out).toContain('|:---:|---:|')
    expect(out).toContain('| [[乙]] | $x_1$ |')
  })

  it('同一段文字出现两次（原写法不同）：改或删哪一段都不影响另一段的原写法', () => {
    const md = '* 相同项\n\n- 相同项'

    const a = create(md)
    a.editor.view.dispatch(a.editor.state.tr.insertText('改', 3))
    expect(a.save()).toBe('- 改相同项\n\n- 相同项')

    const b = create(md)
    b.editor.view.dispatch(b.editor.state.tr.insertText('改', b.editor.state.doc.child(0).nodeSize + 3))
    expect(b.save()).toBe('* 相同项\n\n- 改相同项')

    const c = create(md)
    c.editor.view.dispatch(c.editor.state.tr.delete(0, c.editor.state.doc.child(0).nodeSize))
    expect(c.save()).toBe('- 相同项')

    const d = create(md)
    const secondStart = d.editor.state.doc.child(0).nodeSize
    d.editor.view.dispatch(d.editor.state.tr.delete(secondStart, d.editor.state.doc.content.size))
    expect(d.save()).toBe('* 相同项')
  })

  it('货币价格、行内代码、代码块和加粗包裹双链都互不干扰', () => {
    const md = [
      '价格 $100 到 $200，花$100买$200，看 **[[甲]]** 和 ==[[乙]]==。',
      '',
      '行内 `[[甲]]`、`$a_1$`、`H~2~O`、`[^1]`。',
      '',
      '```md',
      '[[甲]]',
      '$a_1$',
      '[^1]: x',
      '```',
    ].join('\n')
    const { editor, save } = create(md)
    editor.view.dispatch(editor.state.tr.insertText('新', 1))
    expect(save()).toBe('新' + md)
  })
})

describe('反复改同一篇、反复打开笔记', () => {
  const blocks: [string, string][] = [
    ['待办清单', '- [ ] 甲\n- [x] 乙'],
    ['嵌套待办', '- 甲\n  - [ ] 乙'],
    ['无序列表', '* 甲'],
    ['有序列表', '1) 甲'],
    ['引用', '> 甲'],
    ['表格', '| a |\n|:-:|\n| b |'],
    ['代码块', '~~~\nx\n~~~'],
    ['图片', '![](a.png)'],
    ['分隔线', '***'],
    ['标题', '标题\n==='],
    ['公式', '$$\na\n$$'],
  ]
  it.each(blocks)('%s：前面的段落连改三次，每次重新打开，空行不增不减', (_name, block) => {
    for (const gap of ['\n\n', '\n\n\n']) {
      const rest = `首段${gap}${block}${gap}末段`
      let md = rest
      for (let i = 1; i <= 3; i++) {
        const { editor, baseline, save } = create(md)
        expect(baseline).not.toBeNull()
        editor.view.dispatch(editor.state.tr.insertText('改', 1))
        md = save()
        expect(md).toBe('改'.repeat(i) + rest)
      }
    }
  })

  it('标题紧跟正文（中间没有空行）时，改标题或正文都不加空行；标题改成正文时才隔开', () => {
    const md = '## 标题\n正文\n- 项\n\n末段'
    const heading = create(md)
    heading.editor.view.dispatch(heading.editor.state.tr.insertText('改', 1))
    expect(heading.save()).toBe('## 改标题\n正文\n- 项\n\n末段')

    const text = create(md)
    const start = text.editor.state.doc.child(0).nodeSize + 1
    text.editor.view.dispatch(text.editor.state.tr.insertText('改', start))
    expect(text.save()).toBe('## 标题\n改正文\n- 项\n\n末段')

    const plain = create(md)
    plain.editor.commands.setTextSelection(1)
    plain.editor.commands.setParagraph()
    expect(plain.save()).toBe('标题\n\n正文\n- 项\n\n末段')

    // 正文下面紧跟的列表只剩空项时，「-」贴着正文会让正文变成标题
    const list = create('正文\n- 项')
    const item = list.editor.state.doc.child(0).nodeSize + 3
    list.editor.view.dispatch(list.editor.state.tr.delete(item, item + 1))
    expect(list.save()).toMatch(/^正文\n\n-/)
  })

  it('表格里连改三次，每次重新打开，前后空行不变', () => {
    let md = '首段\n\n| a |\n|---|\n| b |\n\n末段'
    for (let i = 0; i < 3; i++) {
      const { editor, save } = create(md)
      editor.view.dispatch(editor.state.tr.insertText('改', editor.state.doc.child(0).nodeSize + 4))
      md = save()
    }
    expect(md).toMatch(/^首段\n\n\| 改改改a \|\n[^\n]+\n[^\n]+\n\n末段$/)
  })

  it('待办清单在开头或结尾时，改别处不多出空行', () => {
    const first = create('- [ ] 甲\n\n末段')
    first.editor.view.dispatch(first.editor.state.tr.insertText('改', first.editor.state.doc.content.size - 1))
    expect(first.save()).toBe('- [ ] 甲\n\n末段改')

    const last = create('首段\n\n- [ ] 甲')
    last.editor.view.dispatch(last.editor.state.tr.insertText('改', 1))
    expect(last.save()).toBe('改首段\n\n- [ ] 甲')
  })

  it('每个编辑器用自己的一份解析规则，开得再多也不累积', () => {
    const a = create('甲').editor.markdown!.instance
    const count = a.defaults.extensions?.inline?.length
    const b = create('乙').editor.markdown!.instance
    expect(b).not.toBe(a)
    expect(b.defaults.extensions?.inline?.length).toBe(count)
    expect(a.defaults.extensions?.inline?.length).toBe(count)
  })
})

describe('空行只算间隔', () => {
  /** 同一个编辑器里改、存，再以存下的内容为准继续（笔记页保存后不关的情形） */
  function session(md: string) {
    const editor = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' })
    editors.push(editor)
    editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false))
    let baseline = buildBlockBaseline(editor, md)
    return {
      editor,
      save() {
        const saved = serializePreservingBlocks(editor, baseline)
        baseline = buildBlockBaseline(editor, saved)
        expect(baseline).not.toBeNull()
        return saved
      },
    }
  }
  const newlines = (md: string) => /\n*$/.exec(md)![0].length

  it.each([
    ['段落', '首段\n\n末段'],
    ['列表', '首段\n\n* 项'],
    ['待办', '首段\n\n- [ ] 项'],
    ['表格', '首段\n\n| a |\n|:-:|\n| b |'],
    ['标题', '首段\n\n## 标题'],
  ])('末尾是%s，文末按一两次回车后连改连存，文末空行不增加', (_name, md) => {
    for (const presses of [1, 2]) {
      const { editor, save } = session(md)
      editor.commands.setTextSelection(editor.state.doc.content.size - 1)
      for (let i = 0; i < presses; i++) editor.commands.splitBlock()
      const first = save()
      expect(first.trimEnd()).toBe(md)
      for (let i = 1; i <= 4; i++) {
        editor.view.dispatch(editor.state.tr.insertText('改', 1))
        const saved = save()
        expect(newlines(saved)).toBe(newlines(first))
        expect(saved.trimEnd()).toBe('改'.repeat(i) + md)
      }
    }
  })

  it.each([
    ['连续 3 个空行', '\n\n\n\n'],
    ['连续 5 个空行', '\n\n\n\n\n\n'],
    ['空行里夹着只有空格的行', '\n\n \n\n'],
    ['用 &nbsp; 占位的空行', '\n\n&nbsp;\n\n'],
  ])('%s时，改别处不重排列表、表格和代码块', (_name, gap) => {
    const md = `首段${gap}* 甲\n* 乙${gap}| a |\n|:-:|\n| b |${gap}~~~\nx\n~~~${gap}末段`
    const { editor, baseline, save } = create(md)
    expect(baseline).not.toBeNull()
    expect(save()).toBe(md)
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改' + md)
    editor.commands.undo()
    expect(save()).toBe(md)
  })

  it('连按两次回车再写字，保存后接着改，其余写法不变，写下的空行也在', () => {
    const { editor, save } = session('首段\n\n* 甲')
    editor.commands.setTextSelection(3)
    editor.commands.splitBlock()
    editor.commands.splitBlock()
    editor.commands.insertContent('新段')
    expect(save()).toBe('首段\n\n\n\n新段\n\n* 甲')
    editor.view.dispatch(editor.state.tr.insertText('改', 1))
    expect(save()).toBe('改首段\n\n\n\n新段\n\n* 甲')
  })

  it('在文末按回车会写下空行，删掉后也会收回', () => {
    const { editor, save } = session('首段\n\n末段')
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    editor.commands.splitBlock()
    expect(save()).toBe('首段\n\n末段\n\n')
    const end = editor.state.doc.content.size
    editor.view.dispatch(editor.state.tr.delete(end - 2, end))
    expect(save()).toBe('首段\n\n末段')
  })

  it('在文末加列表，不把编辑器自动补的空段落写进文件', () => {
    const { editor, save } = session('首段')
    editor.commands.insertContentAt(editor.state.doc.content.size, '- 项', { contentType: 'markdown' })
    expect(save()).toBe('首段\n\n- 项')
  })

  it.each([
    ['前', 0, '首段\n\n\n\n同\n==='],
    ['后', 1, '首段\n\n\n\n# 同'],
  ])('多个空行后面有两个内容相同、写法不同的标题，删掉%s一个，留下的写法不变', (_name, nth, expected) => {
    const { editor, save } = create('首段\n\n\n\n# 同\n\n同\n===')
    const spots: [number, number][] = []
    editor.state.doc.forEach((n, pos) => {
      if (n.type.name === 'heading') spots.push([pos, pos + n.nodeSize])
    })
    editor.view.dispatch(editor.state.tr.delete(...spots[nth]))
    expect(save()).toBe(expected)
  })

  it('文首的空行增加或删掉，都按改后的写', () => {
    const { editor, save } = create('\n\n首段')
    expect(editor.state.doc.childCount).toBe(2)
    editor.commands.insertContentAt(0, { type: 'paragraph' })
    expect(save()).toBe('\n\n\n\n首段')
    editor.view.dispatch(editor.state.tr.delete(0, 4))
    expect(save()).toBe('首段')
  })

  it('删掉中间的空行会真的删掉', () => {
    const { editor, save } = create('首段\n\n\n\n* 甲')
    const start = editor.state.doc.child(0).nodeSize
    editor.view.dispatch(editor.state.tr.delete(start, start + 2))
    expect(save()).toBe('首段\n\n* 甲')
  })

  it('缩进 4 格的多层列表下面紧跟正文时，改列表后重新打开，正文不并进列表', () => {
    const md = '- 甲\n    - 乙\n        - 丙\n正文'
    const { editor, save } = create(md)
    expect(editor.state.doc.lastChild!.textContent).toBe('正文')
    editor.view.dispatch(editor.state.tr.insertText('改', 3))
    expect(create(save()).editor.state.doc.lastChild!.textContent).toBe('正文')
  })
})
