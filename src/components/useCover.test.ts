// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { useCover, libraryHidden } from './useCover'
import { makeThumbs } from '../core/thumbs'
import { readCover } from '../shell/tauri'
import type { LibraryNote } from '../core/library'
vi.mock('../core/thumbs', () => ({ makeThumbs: vi.fn() }))
vi.mock('../shell/tauri', () => ({ readCover: vi.fn() }))
let app: App | undefined
let intersect: (visible?: boolean) => void
let decode: () => Promise<void>
const revoked = vi.fn()
const created = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  let seq = 0
  created.mockImplementation(() => `blob:${++seq}`)
  vi.stubGlobal('URL', { createObjectURL: created, revokeObjectURL: revoked })
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (visible = true) => callback([{ isIntersecting: visible }])
      }
      observe() {}
      disconnect() {}
    },
  )
  decode = () => Promise.resolve()
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode() {
        return decode()
      }
    },
  )
  vi.mocked(readCover).mockResolvedValue(new Blob(['image']))
  vi.mocked(makeThumbs).mockResolvedValue({ thumb: new Blob(['thumb']), blurred: new Blob(['blur']) })
})
afterEach(() => {
  vi.useRealTimers()
  app?.unmount()
  app = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
async function flush() {
  for (let i = 0; i < 8; i++) await nextTick()
}
function mount(visible = true, hidden = ref(false)) {
  const note = ref<LibraryNote>({
    path: '领域/a.md',
    title: 'a',
    domain: '领域',
    created: '',
    tags: [],
    keywords: [],
    cover: '附件/a.png',
    body: '',
  })
  const root = document.createElement('div')
  document.body.append(root)
  app = createApp({
    setup() {
      const el = ref<HTMLElement>()
      const cover = useCover(
        el,
        () => note.value,
        () => '隔离库',
      )
      return () => h('div', { ref: el }, cover.thumbUrl.value)
    },
  })
  app.provide(libraryHidden, hidden)
  app.mount(root)
  if (visible) intersect()
  return { note, root, instance: app, setVisible: intersect }
}
it('解码失败时释放已创建的两张预览', async () => {
  decode = () => Promise.reject(new Error('坏图'))
  const { root } = mount()
  await flush()
  expect(root.textContent).toBe('')
  expect(revoked.mock.calls.map((c) => c[0])).toEqual(['blob:1', 'blob:2'])
})
it('卸载后迟到的缩略图不创建预览资源', async () => {
  let finish: (v: Awaited<ReturnType<typeof makeThumbs>>) => void = () => {}
  vi.mocked(makeThumbs).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  mount()
  await flush()
  app?.unmount()
  app = undefined
  finish({ thumb: new Blob(), blurred: new Blob() })
  await flush()
  expect(created).not.toHaveBeenCalled()
})
it('卸载时释放解码中的预览，迟到结果不再显示或重复释放', async () => {
  let finish = () => {}
  const wait = new Promise<void>((resolve) => (finish = resolve))
  decode = () => wait
  mount()
  await flush()
  app?.unmount()
  app = undefined
  expect(revoked).toHaveBeenCalledTimes(2)
  finish()
  await flush()
  expect(revoked).toHaveBeenCalledTimes(2)
})
it('封面变更释放旧资源，新的预览替换；重复可见回调不重复读取', async () => {
  const { note, root } = mount()
  await flush()
  expect(root.textContent).toBe('blob:1')
  intersect()
  await flush()
  expect(readCover).toHaveBeenCalledTimes(1)
  note.value.cover = '附件/b.png'
  await flush()
  expect(root.textContent).toBe('blob:3')
  expect(revoked.mock.calls.map((c) => c[0])).toEqual(['blob:1', 'blob:2'])
})
it('创建第二张预览失败时仍释放第一张，后续卸载不重复释放', async () => {
  created
    .mockImplementationOnce(() => 'blob:only')
    .mockImplementationOnce(() => {
      throw new Error('资源创建失败')
    })
  mount()
  await flush()
  expect(revoked.mock.calls.map((c) => c[0])).toEqual(['blob:only'])
})
it('旧封面读取迟到不能覆盖新封面或生成多余缩略图', async () => {
  let finish: (blob: Blob) => void = () => {}
  vi.mocked(readCover).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  const { note, root } = mount()
  await flush()
  note.value.cover = '附件/new.png'
  await flush()
  expect(root.textContent).toBe('blob:1')
  finish(new Blob(['old']))
  await flush()
  expect(makeThumbs).toHaveBeenCalledTimes(1)
  expect(root.textContent).toBe('blob:1')
})
it('未进入视野就卸载时，迟到的可见回调不能启动读取', async () => {
  mount(false)
  app?.unmount()
  app = undefined
  intersect()
  await flush()
  expect(readCover).not.toHaveBeenCalled()
})

it('滚远的封面释放两张预览，短暂离开再回来不重读', async () => {
  vi.useFakeTimers()
  const { root } = mount()
  await flush()
  intersect(false)
  intersect()
  await flush()
  expect(readCover).toHaveBeenCalledOnce()
  intersect(false)
  await vi.runAllTimersAsync()
  expect(revoked).toHaveBeenCalledTimes(2)
  expect(root.textContent).toBe('')
  intersect()
  await flush()
  expect(root.textContent).toBe('blob:3')
})

it('快速滚动只同时处理三张封面，跳过离开的排队项和迟到的原图', async () => {
  let finish: (blob: Blob) => void = () => {}
  vi.mocked(readCover).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const cards = Array.from({ length: 6 }, () => mount())
  try {
    expect(readCover).toHaveBeenCalledTimes(3)
    for (const card of cards.slice(0, 5)) card.setVisible(false)
    finish(new Blob())
    await flush()
    await flush()
    expect(readCover).toHaveBeenCalledTimes(4)
    expect(makeThumbs).toHaveBeenCalledOnce()
    expect(cards[5].root.textContent).toBe('blob:1')
  } finally {
    for (const card of cards) card.instance.unmount()
    app = undefined
  }
})

it('打开笔记时保留预览，返回后真正滚走仍释放', async () => {
  vi.useFakeTimers()
  const hidden = ref(false)
  const { root } = mount(true, hidden)
  await flush()
  hidden.value = true
  intersect(false)
  await vi.advanceTimersByTimeAsync(2500)
  expect(root.textContent).toBe('blob:1')
  hidden.value = false
  await flush()
  intersect()
  expect(readCover).toHaveBeenCalledTimes(1)
  intersect(false)
  await vi.advanceTimersByTimeAsync(1600)
  expect(root.textContent).toBe('')
})
