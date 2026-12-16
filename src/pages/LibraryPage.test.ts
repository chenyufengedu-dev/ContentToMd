// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef } from 'vue'
import { expect, it, vi } from 'vitest'
import { defaultConfig } from '../core/config'
import { parseNoteList, type LibraryPreview, type NoteList } from '../core/library'
import { listNotes } from '../shell/tauri'
import LibraryPage from './LibraryPage.vue'

vi.mock('../shell/tauri', () => ({ listNotes: vi.fn() }))
vi.mock('../components/NoteCard.vue', () => ({ default: { props: ['note'], template: '<div>{{note.title}}</div>' } }))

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
