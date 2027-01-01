import { describe, expect, it } from 'vitest'
import { parseNoteBody } from './note'
import {
  attachmentPrefix,
  cardDate,
  calendarRange,
  coverPath,
  domainCounts,
  filterNotes,
  searchHit,
  originalPath,
  folderOf,
  parseNoteList,
  reusableNotes,
  noteExcerpt,
  previewLines,
  resolveAttachment,
  tagCounts,
  topFolder,
  type LibraryNote,
} from './library'

const note = (p: Partial<LibraryNote> & { path: string }): LibraryNote => ({
  title: p.path,
  domain: p.path.split('/')[0],
  created: '',
  tags: [],
  keywords: [],
  cover: '',
  body: '',
  ...p,
})

const NOTES = [
  note({
    path: 'AI与Agent/提示词.md',
    title: '高质量提示词的 5 个写作原则',
    created: '2026-10-16',
    tags: ['提示词'],
    keywords: ['角色设定'],
    body: '好的提示词应该具备清晰的角色设定。',
  }),
  note({
    path: 'AI与Agent/Claude.md',
    title: 'Claude 对话标题批量整理提示词与执行步骤',
    created: '2026-10-21',
    tags: ['提示词', 'Claude'],
  }),
  note({
    path: '职场求职/面试.md',
    title: '产品经理面试常见问题与回答思路',
    created: '2026-10-15',
    tags: ['面试', '简历'],
    body: '> [!info]- 图片中的文字\n> 个人简历模板',
  }),
  note({ path: '为人处世/礼仪.md', title: '读书笔记三重点', created: '2026-10-20', tags: ['读书笔记'] }),
]

describe('收藏库筛选', () => {
  it('卡片和列表不显示或匹配内部附件标记，仍可搜索附件名和正文里的示例', () => {
    const marker = '<!-- contenttomd-attachments -->'
    const body = '正文\n\n' + marker + '\n## 附件\n- [验收说明.txt](<../附件/2026-10/验收说明.txt>)\n'
    const notes = [note({ path: '笔记.md', body })]
    const search = (query: string) => filterNotes(notes, { domain: null, tags: [], query })
    expect(previewLines(body, 6)).not.toContain(marker)
    expect(
      noteExcerpt(body, '')
        .map((part) => part.text)
        .join(''),
    ).not.toContain(marker)
    expect(search('contenttomd-attachments')).toEqual([])
    expect(search('验收说明')).toEqual(notes)
    const nested = body.replace('../附件', '../../附件')
    expect(previewLines(nested, 6)).not.toContain(marker)
    expect(parseNoteBody(nested)).toMatchObject({ body: '正文', attachments: ['../../附件/2026-10/验收说明.txt'] })
    expect(previewLines('~~~html\n' + marker + '\n~~~', 2)).toEqual([marker])
  })

  it('收藏时的想法能和正文一起搜索，摘录能定位到长想法末尾', () => {
    const text = '第一行\n' + '留作参考。'.repeat(80) + '复盘用'
    const { notes } = parseNoteList({ notes: [{ ...NOTES[0], collectionThought: text }, NOTES[1]] })
    expect(filterNotes(notes, { domain: null, tags: [], query: '角色设定 复盘用' })).toEqual([notes[0]])
    expect(searchHit(notes[0], '复盘用')).toEqual({ area: '收藏时的想法', text })
  })

  it('常用时间包含今天，跨年和闰月也按自然日计数', () => {
    expect(calendarRange('all', '2026-01-02')).toBeUndefined()
    expect(calendarRange('today', '2026-01-02')).toEqual({ start: '2026-01-02', end: '2026-01-02' })
    expect(calendarRange('week', '2026-01-02')).toEqual({ start: '2025-12-27', end: '2026-01-02' })
    expect(calendarRange('month', '2024-03-01')).toEqual({ start: '2024-02-01', end: '2024-03-01' })
  })

  it('日期包含两端，类型满足任一项，还要同时命中领域、标签和关键词', () => {
    const entries = [
      note({ path: '摄影/甲.md', created: '2026-02-27', kind: '图片', tags: ['色彩'], body: '日落' }),
      note({ path: '摄影/乙.md', created: '2026-03-01', kind: '视频', tags: ['色彩'] }),
      note({ path: '摄影/丙.md', created: '2026-03-01', kind: '文字', tags: ['色彩'], body: '日落' }),
      note({ path: '摄影/早.md', created: '2026-02-26', kind: '图片' }),
      note({ path: '摄影/晚.md', created: '2026-03-02', kind: '视频' }),
      note({ path: '摄影/旧.md', created: '2026-02-28' }),
      note({ path: '摄影/缺日期.md', kind: '视频' }),
      note({ path: '摄影/坏日期.md', created: '2026-02-29', kind: '图片' }),
    ]
    const filter = { domain: null, tags: [], query: '' }
    const range = { start: '2026-02-27', end: '2026-03-01' }
    expect(filterNotes(entries, { ...filter, types: [] })).toHaveLength(entries.length)
    expect(filterNotes(entries, { ...filter, range })).toHaveLength(4)
    expect(filterNotes(entries, { ...filter, types: ['视频'] })).toContain(entries[6])
    const originals = new Map([[entries[1].path, '日落']])
    const matches = filterNotes(
      entries,
      { domain: '摄影', tags: ['色彩'], query: '日落', range, types: ['图片', '视频'] },
      originals,
    )
    expect(matches).toEqual([entries[1], entries[0]])
  })

  it('默认按收藏日期从新到旧', () => {
    expect(filterNotes(NOTES, { domain: null, tags: [], query: '' }).map((n) => n.created)).toEqual([
      '2026-10-21',
      '2026-10-20',
      '2026-10-16',
      '2026-10-15',
    ])
  })

  it('同日按收藏时间倒序，旧笔记按路径稳定排序', () => {
    const notes = [
      note({ path: '其他/A.md', created: '2026-11-14', collectedAt: '2026-11-14T09:00:00.000Z' }),
      note({ path: '其他/B.md', created: '2026-11-14', collectedAt: '2026-11-14T10:00:00.000Z' }),
      note({ path: '其他/D.md', created: '2026-11-14' }),
      note({ path: '其他/C.md', created: '2026-11-14' }),
    ]
    expect(filterNotes(notes, { domain: null, tags: [], query: '' }).map((n) => n.path)).toEqual([
      '其他/B.md',
      '其他/A.md',
      '其他/C.md',
      '其他/D.md',
    ])
  })

  it('领域一次一个，标签多选要同时带有', () => {
    expect(filterNotes(NOTES, { domain: 'AI与Agent', tags: [], query: '' })).toHaveLength(2)
    expect(filterNotes(NOTES, { domain: null, tags: ['提示词', 'Claude'], query: '' }).map((n) => n.path)).toEqual([
      'AI与Agent/Claude.md',
    ])
  })

  it('搜索标题、关键词、正文（含图片中的文字），不分大小写，几个词都要有', () => {
    const find = (query: string) => filterNotes(NOTES, { domain: null, tags: [], query }).map((n) => n.path)
    expect(find('claude')).toEqual(['AI与Agent/Claude.md'])
    expect(find('角色设定')).toEqual(['AI与Agent/提示词.md'])
    expect(find('简历模板')).toEqual(['职场求职/面试.md'])
    expect(find('提示词 写作')).toEqual(['AI与Agent/提示词.md'])
    expect(find('不存在的词')).toEqual([])
  })

  it('领域条数：设置里的领域都列出（没有笔记的是 0），设置里没有的文件夹排在后面', () => {
    const counts = domainCounts([...NOTES, note({ path: '旧领域/a.md' })], ['为人处世', 'AI与Agent', '其他'])
    expect(counts).toEqual([
      { name: '为人处世', count: 1 },
      { name: 'AI与Agent', count: 2 },
      { name: '其他', count: 0 },
      { name: '职场求职', count: 1 },
      { name: '旧领域', count: 1 },
    ])
  })

  it('按读到的连续文字搜索和摘录，支持跨格式和多个搜索词', () => {
    const body = '开头。\n将**透明**背景放在==画板==区域。\n在[导出](https://example.com)面板选择 **PNG**格式。'
    const item = note({ path: '设计/导出.md', body, keywords: ['示例'] })
    const query = '透明背景 画板区域'
    expect(filterNotes([item], { domain: null, tags: [], query })).toEqual([item])
    expect(
      noteExcerpt(body, query)
        .filter((part) => part.hit)
        .map((part) => part.text),
    ).toEqual(['透明背景', '画板区域'])
    expect(filterNotes([item], { domain: null, tags: [], query: '示例 导出面板 png格式' })).toEqual([item])
    expect(item.body).toBe(body)
  })

  it.each([
    '背*景图*片',
    '[背景](https://example.com/a_(b))图片',
    '**背*景图***片',
    '背[景图](https://example.com/a_(b_(c)))片',
  ])('搜索和摘录按显示的「背景图片」连续匹配 %s', (body) => {
    const item = note({ path: '设计/海报.md', body })
    expect(filterNotes([item], { domain: null, tags: [], query: '背景图片' })).toEqual([item])
    expect(noteExcerpt(body, '背景图片')).toEqual([{ text: '背景图片', hit: true }])
    expect(previewLines(body, 1)).toEqual(['背景图片'])
  })

  it.each(['-     **背景**图片', '1.     **背景**图片', '> -     **背景**图片'])(
    '列表内的缩进代码保留原样，不应当作加粗正文 %s',
    (body) => {
      const item = note({ path: '设计/示例.md', body })
      expect(filterNotes([item], { domain: null, tags: [], query: '背景图片' })).toEqual([])
      expect(noteExcerpt(body, '**背景**图片')).toEqual([{ text: '**背景**图片', hit: true }])
    },
  )

  it('不把变量、转义符或代码内的星号误当斜体，更新笔记后重新匹配', () => {
    const body = ['背_景图_片', '背\\*景图\\*片', '`背*景图*片`', '~~~', '背*景图*片', '~~~'].join('\n')
    const item = note({ path: '设计/图.md', body })
    const filter = { domain: null, tags: [], query: '背景图片' }
    expect(filterNotes([item], filter)).toEqual([])
    item.body += '\n背*景图*片'
    expect(filterNotes([item], filter)).toEqual([item])
    expect(noteExcerpt(item.body, filter.query)).toEqual([{ text: '背景图片', hit: true }])
  })

  it('引用或缩进的代码保留格式符，行内三个反引号不影响后续正文', () => {
    const body = '> ```md\n> **示例**文字\n> ```\n\n    ==代码==片段\n\n```inline```\n\n**透明**背景'
    const item = note({ path: '其他/代码.md', body })
    for (const query of ['示例文字', '代码片段'])
      expect(filterNotes([item], { domain: null, tags: [], query })).toEqual([])
    expect(noteExcerpt(body, '透明背景')).toEqual([{ text: '透明背景', hit: true }])
  })

  it('行内代码、围栏代码和转义写法中的格式符保留原意', () => {
    const body = ['`**行内**例子`', '\\*\\*转义\\*\\*示例', '```md', '==原样==展示', '```'].join('\n')
    const item = note({ path: '其他/代码.md', body })
    for (const query of ['行内例子', '转义示例', '原样展示'])
      expect(filterNotes([item], { domain: null, tags: [], query })).toEqual([])
    expect(noteExcerpt(body, '==原样==展示')).toEqual([{ text: '==原样==展示', hit: true }])
  })

  it('标签按用的次数从多到少', () => {
    const tags = tagCounts(NOTES)
    expect(tags[0]).toEqual({ name: '提示词', count: 2 })
    expect(tags.map((t) => t.count)).toEqual([2, 1, 1, 1, 1])
  })
})

describe('卡片显示', () => {
  it('卡片背面的正文：去掉提示框标记、图片、标题符号和列表符号，取前几行', () => {
    const body = [
      '> [!summary] 这条讲什么',
      '> 三个重点',
      '',
      '![封面](附件/2026-10/a.png)',
      '## 记录问题',
      '- 摘录原句要页码',
      '1. 记录观点要问题',
    ].join('\n')
    expect(previewLines(body, 4)).toEqual(['三个重点', '记录问题', '摘录原句要页码', '记录观点要问题'])
  })

  it('卡片摘要不露出高亮、加粗、Obsidian 图片和 HTML 图片的写法', () => {
    const body = [
      '==第二段正文==，用来**测试**高亮。',
      '![[粘贴图.png|200]]',
      '<img src="附件/a.png" width="300" />',
      '文字中间 ![[b.png]] 的图',
    ].join('\n')
    expect(previewLines(body, 4)).toEqual(['第二段正文，用来测试高亮。', '文字中间 的图'])
  })

  it('卡片摘要不露出双链、公式、链接和代码的写法，价格和代码里的符号照原样', () => {
    const body = [
      '看[[提示词|这篇]]和[[AI/角色#设定]]，公式 $E=mc^2$ 与**[链接](https://a.b/c)**',
      '$$',
      'a+b',
      '$$',
      '套餐 $5 和 $10，区间 $5-$10',
      '用 `[[名字]]` 或 `$HOME`，\\$ 和 \\*星号\\*',
      '```js',
      'let a = 1',
      '```',
      '| 名称 | 价格 |',
      '| --- | :-: |',
    ].join('\n')
    expect(previewLines(body, 9)).toEqual([
      '看这篇和AI/角色#设定，公式 E=mc^2 与链接',
      'a+b',
      '套餐 $5 和 $10，区间 $5-$10',
      '用 [[名字]] 或 $HOME，$ 和 *星号*',
      'let a = 1',
      '| 名称 | 价格 |',
    ])
  })

  it('标题里有全部搜索词的排在前面，其余仍按日期', () => {
    const list = [
      note({ path: 'a/1.md', title: '新笔记', created: '2026-12-20', body: '讲冷萃咖啡' }),
      note({ path: 'a/2.md', title: '冷萃做法', created: '2026-01-01', body: '咖啡' }),
      note({ path: 'a/3.md', title: '冷萃咖啡', created: '2025-01-01' }),
      note({ path: 'a/4.md', title: '旧笔记', created: '2025-06-01', keywords: ['冷萃', '咖啡'] }),
    ]
    const titles = (query: string) => filterNotes(list, { domain: null, tags: [], query }).map((n) => n.title)
    expect(titles('冷萃')).toEqual(['冷萃做法', '冷萃咖啡', '新笔记', '旧笔记'])
    expect(titles('冷萃 咖啡')).toEqual(['冷萃咖啡', '新笔记', '冷萃做法', '旧笔记'])
    expect(titles('')).toEqual(['新笔记', '冷萃做法', '旧笔记', '冷萃咖啡'])
  })

  it('搜索时摘录换成匹配最多的那一句并标出搜索词，没有匹配的句子时仍显示开头', () => {
    const body = ['开头一句。', '只提到水温。', '先烧水。水温 92 度，**粉水比** 1:15 (默认)；之后等。'].join('\n')
    const show = (query: string) =>
      noteExcerpt(body, query)
        .map((p) => (p.hit ? `[${p.text}]` : p.text))
        .join('')
    expect(show('')).toBe('开头一句。 只提到水温。 先烧水。水温 92 度，粉水比 1:15 (默认)；之后等。')
    expect(show('水温')).toBe('只提到[水温]。')
    expect(show('水温 粉水比')).toBe('[水温] 92 度，[粉水比] 1:15 (默认)；之后等。')
    expect(show('(默认)')).toBe('…度，粉水比 1:15 [(默认)]；之后等。')
    expect(show('只在关键词里')).toBe(show(''))
    // 只出现在链接地址里、页面上看不到的，不当成匹配的句子
    expect(noteExcerpt('第一行\n[官网](https://example.com)', 'example')).toEqual([{ text: '第一行 官网', hit: false }])
  })

  it('封面路径相对笔记所在文件夹，换算成相对存放文件夹', () => {
    const n = note({ path: '其他/小河马.md', cover: '../附件/2026-10/2026-10-21-小河马-1.png' })
    expect(coverPath(n)).toBe('附件/2026-10/2026-10-21-小河马-1.png')
    expect(coverPath({ ...n, cover: '..\\附件\\a.png' })).toBe('附件/a.png')
    expect(coverPath({ ...n, cover: '' })).toBe('')
    expect(coverPath({ ...n, cover: '../../别处/a.png' })).toBe('') // 跳出存放文件夹的不认
  })

  it('日期：今年的只写月-日，往年的写全', () => {
    expect(cardDate('2026-10-18', 2026)).toBe('10-18')
    expect(cardDate('2025-03-02', 2026)).toBe('2025-03-02')
    expect(cardDate('', 2026)).toBe('')
  })

  it('外壳返回的列表按约定校验，缺的字段补默认值', () => {
    const list = parseNoteList({ notes: [{ path: 'a/b.md', title: 'b', domain: 'a' }], failed: [] })
    expect(list.notes[0]).toEqual(note({ path: 'a/b.md', title: 'b' }))
  })
})

it('收藏库列表和笔记页一样，软件笔记的标题跟着文件名走', () => {
  const note = { path: '其他/新名.md', title: '旧名', domain: '其他' }
  const titles = (appNote: boolean) => parseNoteList({ notes: [{ ...note, appNote }] }).notes[0].title
  expect(titles(true)).toBe('新名')
  expect(titles(false)).toBe('旧名')
})

it('按笔记路径算出领域、所在文件夹和附件的相对写法', () => {
  expect([topFolder('工作/项目A/会议.md'), topFolder('工作/周报.md'), topFolder('散.md')]).toEqual(['工作', '工作', ''])
  expect([folderOf('工作/项目A/会议.md'), folderOf('散.md')]).toEqual(['工作/项目A', ''])
  for (const note of ['工作/项目A/会议.md', '工作/周报.md', '散.md'])
    expect(resolveAttachment(note, `${attachmentPrefix(folderOf(note))}附件/2026-12/a.png`)).toBe('附件/2026-12/a.png')
})

it('笔记在别处换了层级后，仍能找到软件存在最外层的附件', () => {
  for (const [note, rel] of [
    ['工作/项目A/会议.md', '../附件/2026-10/封面.png'],
    ['工作/会议.md', '../../附件/2026-10/封面.png'],
    ['会议.md', '../../附件/2026-10/封面.png'],
  ])
    expect(resolveAttachment(note, rel)).toBe('附件/2026-10/封面.png')
  // 不是软件按月份存的，照原来的写法找，不改认用户自己的「附件」文件夹
  expect(resolveAttachment('工作/项目A/会议.md', '../附件/草图.png')).toBe('工作/附件/草图.png')
})

describe('收藏库匹配位置', () => {
  const item = parseNoteList({
    notes: [
      {
        path: '创作/合集/样片.md',
        title: '拍摄课',
        domain: '创作',
        kind: '视频',
        mode: '要点提炼',
        tags: ['字幕'],
        keywords: ['剪辑'],
        author: '林夏',
        platform: '周末课堂',
        source: 'https://example.org/course',
        transcript: '../附件/2026-10/转写.txt',
        body: '这里讲到透明**背景**。\n\n第二处==透明==背景需要调亮画板。',
      },
    ],
    failed: [],
  }).notes[0]
  it('作者、来源、标签和保存在附件的转写可以组合搜索，展示实际命中句', () => {
    const originals = new Map([[item.path, '先检查素材。角标不要挡住人脸。']])
    expect(
      filterNotes([item], { domain: null, tags: [], query: '林夏 周末课堂 字幕 EXAMPLE 角标' }, originals),
    ).toEqual([item])
    expect(searchHit(item, '角标', originals.get(item.path))).toMatchObject({
      area: '转写稿',
      text: '角标不要挡住人脸。',
    })
    expect(searchHit(item, '起点。终点', '这里是起点。终点在右侧。')).toMatchObject({
      area: '转写稿',
      text: '这里是起点。终点在右侧。',
    })
    expect(searchHit(item, '剪辑')).toMatchObject({ area: '关键词' })
    expect(searchHit(item, '林夏')).toMatchObject({ area: '作者' })
    expect(searchHit(item, '透明背景 画板')).toMatchObject({ area: '正文', text: '第二处透明背景需要调亮画板。' })
    expect(searchHit(item, '透明背景', '透明背景')).toMatchObject({ area: '正文' })
  })
  it('仅使用库内的原文附件，不把文件路径当搜索内容', () => {
    expect(originalPath(item)).toBe('附件/2026-10/转写.txt')
    for (const transcript of [
      '../其他/非附件.txt',
      '../../../../库外.txt',
      '../附件/2026-10/视频.mp4',
      'https://example.org/a.txt',
    ])
      expect(originalPath({ ...item, transcript })).toBe('')
    expect(filterNotes([item], { domain: null, tags: [], query: '转写.txt' })).toEqual([])
  })
  it('按已保存的图片序号定位，无法对应时保留文字位置', () => {
    const pics: LibraryNote = {
      ...item,
      kind: '图片',
      mode: '提取内容',
      body: '![](../附件/a.png)\n\n![](../附件/b.png)\n\n',
    }
    expect(searchHit({ ...pics, body: pics.body + '### 第 2 张\n\n日落时间' }, '日落')).toMatchObject({
      area: '图片文字',
      image: 2,
    })
    expect(searchHit({ ...pics, body: pics.body + '日落时间' }, '日落')?.image).toBeUndefined()
    expect(searchHit({ ...pics, body: pics.body + '### 第 3 张\n\n日落时间' }, '日落')?.image).toBeUndefined()
  })
})

it('仅本地收藏可与搜索和素材类型叠加，不猜测导入或缺少整理方式的笔记', () => {
  const local = note({ path: '其他/口述历史.md', title: '口述历史', kind: '音频', mode: '本地收藏' })
  const notes = [
    local,
    { ...local, mode: undefined },
    note({ ...local, mode: '导入笔记' }),
    note({ ...local, mode: '原文精修' }),
    note({ ...local, kind: '文字' }),
  ]
  expect(filterNotes(notes, { localOnly: true, tags: [], domain: null, query: '口述', types: ['音频'] })).toEqual([
    local,
  ])
})

it('增量结果保留目录顺序和未变笔记，不带回已删、改名或读取失败的旧内容', () => {
  const previous = ['旧名', '未变', '已删', '失败'].map((title) =>
    note({ path: title + '.md', body: title, version: 'v' }),
  )
  const result = parseNoteList(
    {
      notes: [note({ path: '新名.md', body: '新正文' })],
      order: [null, 1],
      failed: ['失败.md'],
    },
    previous,
  )
  expect(result.notes.map((n) => n.body)).toEqual(['新正文', '未变'])
  expect(result.notes[1]).toBe(previous[1])
  expect(result.failed).toEqual(['失败.md'])
  expect(() => parseNoteList({ notes: [], order: [9] }, previous)).toThrow()
})

it('离开收藏库只短暂保留有版本的小笔记，超出容量的仍能在下次读回', () => {
  const a = note({ path: '短.md', body: '短文', version: '1' })
  const large = note({ path: '长.md', body: '原'.repeat(9_000_000), version: '2' })
  const keep = reusableNotes([large, note({ path: '无版本.md' }), a])
  expect(keep).toEqual([a])
  expect(keep[0]).toBe(a)
})
