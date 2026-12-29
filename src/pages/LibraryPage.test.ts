// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '../core/config'
import { parseNoteList, type LibraryPreview, type NoteList } from '../core/library'
import { listNotes, readCover, originalVersions } from '../shell/tauri'
import { current, dismiss } from '../components/useToast'
import LibraryPage from './LibraryPage.vue'

vi.mock('../shell/tauri', () => ({
  listNotes: vi.fn(),
  readCover: vi.fn(),
  originalVersions: vi.fn(async (_root: string, paths: string[]) => paths.map(() => '1')),
}))
vi.mock('../components/NoteCard.vue', () => ({
  default: { props: ['note', 'query'], template: '<div>{{note.title}}</div>' },
}))

it('收藏库首次读取不报零，同库先显示第一页，搜索等全文，换库不带旧结果', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const host = document.createElement('div')
  const config = shallowRef({ ...defaultConfig(), vaultPath: '/demo' })
  let preview: LibraryPreview | undefined
  let finish!: (value: NoteList) => void
  vi.mocked(listNotes).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const mount = () => {
    const app = createApp(() =>
      h(LibraryPage, {
        config: config.value,
        preview,
        onPreview: (value) => {
          preview = value
        },
      }),
    )
    app.mount(host)
    return app
  }
  const result = parseNoteList({
    notes: Array.from({ length: 61 }, (_, i) => ({
      title: '笔记' + i,
      version: 'v' + i,
      path: String(i).padStart(2, '0') + '.md',
      domain: '设计',
      body: i === 60 ? '最后一篇' : '摘要',
    })),
  })
  let app = mount()
  try {
    expect(host.querySelector('.count, .total, .empty')).toBeNull()
    finish(result)
    await nextTick()
    await nextTick()
    app.unmount()
    app = mount()
    expect(vi.mocked(listNotes).mock.calls.at(-1)?.[1]?.[60]).toBe(result.notes[60])
    expect(host.querySelector('.count')?.textContent).toBe('61')
    expect(host.querySelector('.grid')?.childElementCount).toBe(60)
    const input = host.querySelector('input')!
    input.value = '最后一篇'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    expect(host.querySelector('.total, .empty')).toBeNull()
    finish(result)
    await nextTick()
    await nextTick()
    expect(host.querySelector('.grid .entry')?.textContent).toBe('笔记60')
    config.value = { ...config.value, vaultPath: '/other' }
    await nextTick()
    expect(host.querySelector('.count, .grid, .empty')).toBeNull()
    expect(vi.mocked(listNotes).mock.calls.at(-1)?.[1]).toEqual([])
    finish({ notes: [], failed: [] })
    await nextTick()
    await nextTick()
    expect(host.querySelector('.total')?.textContent).toBe('共 0 条')
  } finally {
    app.unmount()
    vi.unstubAllGlobals()
  }
})

describe('筛选和搜索', () => {
  let app: ReturnType<typeof createApp> | undefined
  const host = document.createElement('div')
  const note = (title: string, domain: string, tags: string[], created: string, body = '') => ({
    title,
    path: `${domain}/${title}.md`,
    domain,
    tags,
    created,
    body,
  })
  const settle = async () => {
    for (let i = 0; i < 6; i++) await nextTick()
  }
  async function mount(events: Record<string, unknown> = {}) {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    app = createApp(() => h(LibraryPage, { config: { ...defaultConfig(), vaultPath: '/demo' }, ...events }))
    document.body.append(host)
    app.mount(host)
    await settle()
  }
  const list = parseNoteList({
    notes: [
      note('冷萃', '做饭', ['咖啡', '冰'], '2026-01-01'),
      note('手冲', '做饭', ['咖啡'], '2026-01-03', '不做冷萃'),
      note('配色', '设计', ['颜色'], '2026-01-02'),
    ],
    failed: ['设计/坏.md'],
  })
  const titles = () =>
    [...(host.querySelector('.grid')?.children ?? [])].map((el) => (el.querySelector('.entry') ?? el).textContent)
  const press = async (selector: string, text: string) => {
    const button = [...host.querySelectorAll<HTMLButtonElement>(selector)].find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent)?.includes(text),
    )
    if (!button) throw new Error(`找不到按钮：${text}`)
    button.click()
    await settle()
  }
  const search = async (text: string) => {
    const input = host.querySelector('input')!
    input.value = text
    input.dispatchEvent(new Event('input'))
    await settle()
  }
  afterEach(() => {
    app?.unmount()
    vi.useRealTimers()
    host.remove()
    host.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('同库两次刷新交错，旧结果晚到不能恢复已删除的笔记', async () => {
    const page = shallowRef<InstanceType<typeof LibraryPage>>()
    const load = vi.mocked(listNotes)
    load.mockResolvedValueOnce(list)
    await mount({ ref: page })
    let finish!: (value: NoteList) => void
    load.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const first = page.value!.load(true)
    load.mockResolvedValueOnce(parseNoteList({ notes: [], order: [2] }, list.notes))
    await page.value!.load(true)
    expect(load.mock.calls.at(-1)?.[1]).toBe(list.notes)
    finish(list)
    await first
    await settle()
    expect(titles()).toEqual(['配色'])
  })

  const selectFilter = async (selector: string) => {
    const control = host.querySelector<HTMLInputElement>('.choice-pop ' + selector)
    expect(control, selector).toBeTruthy()
    control!.click()
    await settle()
  }

  it('卡片和列表共用筛选，清除条件保留搜索，单独筛选不读原文', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 8, 0, 1))
    vi.mocked(readCover)
      .mockClear()
      .mockResolvedValue(Object.assign(new Blob(), { text: async () => '字幕' }))
    vi.mocked(listNotes).mockResolvedValue(
      parseNoteList({
        notes: [
          { ...list.notes[0], kind: '图片' },
          { ...list.notes[1], kind: '图片' },
          { ...list.notes[2], kind: '视频', transcript: '../附件/字幕.txt' },
        ],
      }),
    )
    try {
      await mount()
      await press('button', '筛选')
      await selectFilter('[aria-label="最近 7 天"]')
      expect(titles()).toEqual(['手冲', '配色'])
      await selectFilter('[value="视频"]')
      expect(titles()).toEqual(['配色'])
      await selectFilter('[value="图片"]')
      expect(titles()).toEqual(['手冲', '配色'])
      await press('.view', '列表显示')
      expect(host.querySelector('.list')?.children).toHaveLength(2)
      expect(host.querySelectorAll('.choice-pop input:checked')).toHaveLength(3)
      expect(readCover).not.toHaveBeenCalled()
      host
        .querySelector('.filter-anchor')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await settle()
      expect(host.querySelector('.choice-pop')).toBeNull()
      host.querySelector<HTMLButtonElement>('.chip-type button')!.focus()
      await press('.chip-type button', '图片')
      expect(document.activeElement?.getAttribute('aria-label')).toContain('视频')
      expect(host.querySelector('.list')?.children).toHaveLength(1)
      await search('手冲')
      expect(host.querySelector('.empty')?.textContent).toContain('当前条件下没有匹配的笔记')
      await press('.clear-all', '清除条件')
      expect(host.querySelector('input')?.value).toBe('手冲')
      expect(host.querySelector('.list')?.children).toHaveLength(1)
      await press('.view', '卡片显示')
      expect(titles()).toEqual(['手冲'])
    } finally {
      localStorage.clear()
      vi.mocked(readCover).mockClear()
    }
  })

  it('从热力图进入只筛当天，清除条件后可查看整个库', async () => {
    vi.mocked(listNotes).mockResolvedValue(list)
    await mount({ initialFilter: { range: { start: '2026-01-03', end: '2026-01-03' } } })
    expect(titles()).toEqual(['手冲'])
    await press('.chip button', '取消')
    expect(titles()).toHaveLength(3)
  })

  it('自定义日期输入不完整或倒序时保留上次有效区间，关闭面板后丢弃无效输入', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 8, 12))
    vi.mocked(listNotes).mockResolvedValue(list)
    await mount()
    await press('button', '筛选')
    await press('button', '自定义日期')
    const setDate = async (label: string, value: string) => {
      const field = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
      field.value = value
      field.dispatchEvent(new Event('input'))
      await settle()
    }
    await setDate('开始日期', '2026-01-02')
    await setDate('结束日期', '2026-01-02')
    expect(titles()).toEqual(['配色'])
    await setDate('结束日期', '')
    expect(host.textContent).toContain('请选择起止日期')
    await setDate('结束日期', '2026-01-01')
    expect(host.textContent).toContain('结束日期不能早于开始日期')
    expect(titles()).toEqual(['配色'])
    await setDate('结束日期', '2026-01-09')
    expect(host.textContent).toContain('结束日期不能晚于今天')
    expect(titles()).toEqual(['配色'])
    document.body.click()
    await settle()
    expect(host.querySelector('.choice-pop')).toBeNull()
    await press('.filter-anchor', '筛选')
    expect(host.querySelector<HTMLInputElement>('[aria-label="结束日期"]')?.value).toBe('2026-01-02')
    await selectFilter('[aria-label="不限时间"]')
    expect(titles()).toHaveLength(3)
  })

  it('跨过本地午夜，「今天」自动更新，空搜索框用退格才移除条件', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 1, 23, 59, 59))
    vi.mocked(listNotes).mockResolvedValue(list)
    await mount()
    await press('button', '筛选')
    await selectFilter('[aria-label="今天"]')
    expect(titles()).toEqual(['冷萃'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(titles()).toEqual(['配色'])
    const input = host.querySelector<HTMLInputElement>('.search input')!
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', isComposing: true }))
    await settle()
    expect(titles()).toEqual(['配色'])
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }))
    await settle()
    expect(titles()).toHaveLength(3)
  })

  it('标签再点一次取消，换领域时去掉那边没有的标签，退格依次去掉条件', async () => {
    vi.mocked(listNotes).mockResolvedValue(list)
    await mount()
    expect(titles()).toEqual(['手冲', '配色', '冷萃'])
    expect(host.querySelector('.foot')?.textContent).toContain('1 个文件读取失败')
    await press('.tag', '冰')
    expect(titles()).toEqual(['冷萃'])
    await press('.tag', '冰')
    expect(titles()).toHaveLength(3)
    await press('.tag', '咖啡')
    await press('.domain', '设计')
    expect(titles()).toEqual(['配色'])
    expect(host.querySelector('.chip-tag')).toBeNull()
    await press('.tag', '颜色')
    const backspace = async () => {
      host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }))
      await settle()
    }
    await backspace()
    expect(host.querySelector('.chip-tag')).toBeNull()
    expect(host.querySelector('.chip-domain')).not.toBeNull()
    await backspace()
    expect(titles()).toHaveLength(3)
  })

  it('卡片和列表点击摘录携带位置，标题从头打开，首次搜索才加载原文', async () => {
    vi.mocked(listNotes).mockResolvedValue(
      parseNoteList({
        notes: [{ ...note('午后', '设计', [], '2026-01-03'), transcript: '../附件/原文.txt' }],
        failed: [],
      }),
    )
    vi.mocked(readCover).mockResolvedValue(Object.assign(new Blob(), { text: async () => '江岸的路灯亮了。' }))
    const onOpen = vi.fn()
    await mount({ onOpen })
    expect(readCover).not.toHaveBeenCalled()
    await search('路灯')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(readCover).toHaveBeenCalledWith('/demo', '附件/原文.txt')
    for (const mode of ['grid', 'list']) {
      if (mode === 'list') await press('.view', '列表显示')
      expect(host.querySelector('.' + mode + ' .jump mark')?.textContent).toBe('路灯')
      await press('.jump', '原文')
      expect(onOpen.mock.calls.at(-1)?.[2]).toMatchObject({ area: '原文', query: '路灯' })
      await press('.entry', '午后')
      expect(onOpen.mock.calls.at(-1)?.[2]).toBeUndefined()
    }
    await search('江岸')
    expect(readCover).toHaveBeenCalledTimes(1)
    localStorage.clear()
  })

  it('整理后保留筛选，打开下一篇时收起上一条提示', async () => {
    const page = shallowRef<InstanceType<typeof LibraryPage>>()
    const local = { ...note('湖边', '摄影', [], '2026-01-03'), mode: '本地收藏' }
    const other = { ...local, title: '城里', path: '摄影/城里.md' }
    const open = vi.fn()
    vi.mocked(listNotes).mockResolvedValue(parseNoteList({ notes: [local, other] }))
    await mount({ ref: page, onOpen: open })
    await press('.filter-anchor', '筛选')
    await press('.local-filter button', '只看未用 AI')
    expect(titles()).toHaveLength(2)
    vi.mocked(listNotes).mockResolvedValue(parseNoteList({ notes: [{ ...local, mode: '要点提炼' }, other] }))
    await page.value?.returnOrganized(local.path)
    await settle()
    try {
      expect(titles()).toEqual(['城里'])
      expect(current.value?.action?.label).toBe('查看全部')
      host.querySelector('.grid > div')?.dispatchEvent(new Event('open'))
      expect(open).toHaveBeenCalled()
      expect(current.value).toBeNull()
    } finally {
      dismiss()
    }
  })

  it('单独收到原文变化时，普通浏览不读附件，搜索只刷新原文', async () => {
    const page = shallowRef<InstanceType<typeof LibraryPage>>()
    const content = (s: string) => Object.assign(new Blob(), { text: async () => s })
    const item = { ...note('安排', '工作', [], '2026-01-03'), transcript: '../附件/原文.txt' }
    vi.mocked(listNotes).mockResolvedValue(parseNoteList({ notes: [item] }))
    vi.mocked(originalVersions).mockClear()
    vi.mocked(readCover)
      .mockClear()
      .mockResolvedValueOnce(content('周五开会'))
      .mockResolvedValueOnce(content('周六开会'))
    await mount({ ref: page })
    vi.mocked(listNotes).mockClear()
    const refresh = async () => {
      page.value!.refreshOriginals()
      await new Promise((r) => setTimeout(r, 0))
    }
    await refresh()
    expect(originalVersions).not.toHaveBeenCalled()
    expect(readCover).not.toHaveBeenCalled()
    await search('开会')
    await new Promise((r) => setTimeout(r, 0))
    expect(host.querySelector('.jump')?.textContent).toContain('周五')
    vi.mocked(originalVersions).mockResolvedValueOnce(['2'])
    await refresh()
    expect(host.querySelector('.jump')?.textContent).toContain('周六')
    expect(readCover).toHaveBeenCalledTimes(2)
    expect(listNotes).not.toHaveBeenCalled()
  })

  it('同库刷新复用未变的原文，换附件时不展示旧摘录，同名附件重写后重新读', async () => {
    const page = shallowRef<InstanceType<typeof LibraryPage>>()
    const file = (name: string) =>
      parseNoteList({ notes: [{ ...note('午后', '设计', [], '2026-01-03'), transcript: '../附件/' + name + '.txt' }] })
    const content = (s: string) => Object.assign(new Blob(), { text: async () => s })
    const tick = () => new Promise((r) => setTimeout(r, 0))
    vi.mocked(listNotes).mockImplementation(async () => file('一'))
    vi.mocked(readCover).mockClear().mockResolvedValue(content('江岸的路灯'))
    await mount({ ref: page })
    await search('江岸')
    await tick()
    await page.value?.load(true)
    await tick()
    expect(readCover).toHaveBeenCalledTimes(1)
    let finish!: (value: Blob) => void
    vi.mocked(listNotes).mockImplementation(async () => file('二'))
    vi.mocked(readCover).mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r
        }),
    )
    await page.value?.load(true)
    await tick()
    expect(host.querySelector('.jump')).toBeNull()
    finish(content('江岸的月亮'))
    await tick()
    expect(host.querySelector('.jump')?.textContent).toContain('月亮')
    vi.mocked(originalVersions).mockResolvedValueOnce(['2'])
    await page.value?.load(true)
    await tick()
    expect(host.querySelector('.jump')?.textContent).toContain('路灯')
    expect(readCover).toHaveBeenCalledTimes(3)
  })

  it('搜索时标题匹配的在前；没有结果时可以清除搜索', async () => {
    vi.mocked(listNotes).mockResolvedValue(list)
    await mount()
    await search('冷萃')
    expect(titles()).toEqual(['冷萃', '手冲'])
    expect(host.querySelector('.total')?.textContent).toBe('共 2 条')
    await search('没有的词')
    expect(host.querySelector('.empty')?.textContent).toContain('没有找到匹配“没有的词”的笔记')
    await press('.empty button', '清除搜索')
    expect(titles()).toHaveLength(3)
  })

  it('读不到时可以去重新选择；后台刷新失败时保留原来的结果', async () => {
    vi.mocked(listNotes).mockRejectedValueOnce(new Error('读不了'))
    const goSettings = vi.fn()
    await mount({ onGoSettings: goSettings })
    expect(host.querySelector('.empty')?.textContent).toContain('暂时无法读取收藏库：/demo')
    await press('.empty button', '重新选择收藏库')
    expect(goSettings).toHaveBeenCalledOnce()
    app?.unmount()

    vi.mocked(listNotes).mockResolvedValueOnce(list)
    const open = vi.fn()
    const page = shallowRef<InstanceType<typeof LibraryPage>>()
    await mount({ ref: page, onOpen: open })
    vi.mocked(listNotes).mockRejectedValueOnce(new Error('读不了'))
    await page.value?.load(true)
    await settle()
    expect(host.textContent).toContain('收藏库暂未刷新')
    expect(titles()).toHaveLength(3)
  })
})

it('换库后迟到的原文不会进入同名笔记或搜索结果', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const config = shallowRef({ ...defaultConfig(), vaultPath: '/one' })
  const host = document.createElement('div')
  let send!: (value: Blob) => void
  vi.mocked(readCover).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        send = resolve
      }),
  )
  const item = { path: '相同.md', title: '同一标题', body: '笔记内容', domain: '其他' }
  vi.mocked(listNotes)
    .mockResolvedValueOnce(parseNoteList({ notes: [{ ...item, transcript: '附件/记录.txt' }] }))
    .mockResolvedValueOnce(parseNoteList({ notes: [item] }))
  const app = createApp(() => h(LibraryPage, { config: config.value }))
  const settle = () => new Promise((r) => setTimeout(r, 0))
  app.mount(host)
  try {
    await settle()
    const input = host.querySelector('input')!
    input.value = '原库信息'
    input.dispatchEvent(new Event('input'))
    await settle()
    config.value = { ...config.value, vaultPath: '/two' }
    await settle()
    send(Object.assign(new Blob(), { text: async () => '原库信息' }))
    await settle()
    input.value = '原库信息'
    input.dispatchEvent(new Event('input'))
    await settle()
    expect(host.querySelector('.empty')?.textContent).toContain('没有找到匹配')
    expect(host.querySelector('.jump')).toBeNull()
  } finally {
    app.unmount()
    vi.unstubAllGlobals()
  }
})
