// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig } from '../core/config'
import { parseNoteList, type LibraryPreview, type NoteList } from '../core/library'
import { listNotes } from '../shell/tauri'
import LibraryPage from './LibraryPage.vue'

vi.mock('../shell/tauri', () => ({ listNotes: vi.fn() }))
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
    expect(host.querySelector('.grid')?.textContent).toBe('笔记60')
    config.value = { ...config.value, vaultPath: '/other' }
    await nextTick()
    expect(host.querySelector('.count, .grid, .empty')).toBeNull()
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
  const titles = () => [...(host.querySelector('.grid')?.children ?? [])].map((el) => el.textContent)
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
    host.innerHTML = ''
    vi.unstubAllGlobals()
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
