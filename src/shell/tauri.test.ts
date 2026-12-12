import { beforeEach, describe, expect, it, vi } from 'vitest'

type CloseHandler = (e: { preventDefault: () => void }) => void
let handlers: CloseHandler[] = []
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (h: CloseHandler) => {
      handlers.push(h)
      return () => {}
    },
  }),
}))

describe('guardClose', () => {
  beforeEach(() => {
    handlers = []
    vi.resetModules()
  })

  // Tauri 里每个关闭监听在自己没拦下时都会直接关窗口，所以只能向 Tauri 注册一个监听，多个页面的询问由它统一判断
  it('多个页面各自登记也只向窗口注册一个监听，任何一个要问就拦下并只问它', async () => {
    const { guardClose } = await import('./tauri')
    const askA = vi.fn()
    const askB = vi.fn()
    await guardClose(() => false, askA)
    await guardClose(() => true, askB)
    expect(handlers).toHaveLength(1)
    const e = { preventDefault: vi.fn() }
    handlers[0](e)
    expect(e.preventDefault).toHaveBeenCalledTimes(1)
    expect(askA).not.toHaveBeenCalled()
    expect(askB).toHaveBeenCalledTimes(1)
  })

  it('确认新增页后，继续询问仍有修改的页面', async () => {
    const { guardClose, destroyWindow } = await import('./tauri')
    const second = vi.fn()
    await guardClose(() => true, vi.fn())
    await guardClose(() => true, second)
    handlers[0]({ preventDefault: vi.fn() })
    await destroyWindow()
    expect(second).toHaveBeenCalledOnce()
  })

  it('都不用问时不拦', async () => {
    const { guardClose } = await import('./tauri')
    await guardClose(() => false, vi.fn())
    const e = { preventDefault: vi.fn() }
    handlers[0](e)
    expect(e.preventDefault).not.toHaveBeenCalled()
  })

  it('取消登记后不再询问', async () => {
    const { guardClose } = await import('./tauri')
    const ask = vi.fn()
    const off = await guardClose(() => true, ask)
    off()
    const e = { preventDefault: vi.fn() }
    handlers[0](e)
    expect(e.preventDefault).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
  })
})

describe('noteDestination', () => {
  it('新笔记归入“其他”时放进“其他”文件夹，已在根目录的旧笔记原地保存', async () => {
    const { noteDestination } = await import('./tauri')
    await expect(noteDestination('/库', '其他')).resolves.toBe('其他')
    await expect(noteDestination('/库', '其他', true)).resolves.toBe('')
    await expect(noteDestination('/库', '做饭')).resolves.toBe('做饭')
  })
})

it('桌面端请求结果未知时不改用另一通道重发', async () => {
  vi.resetModules()
  const native = vi.fn().mockRejectedValue(new TypeError('connection lost'))
  const web = vi.fn().mockRejectedValue(new TypeError('connection lost'))
  vi.doMock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }))
  vi.doMock('@tauri-apps/plugin-http', () => ({ fetch: native }))
  vi.stubGlobal('window', { fetch: web })
  try {
    const { httpFetch } = await import('./tauri')
    await expect(httpFetch('https://example.com', { method: 'POST' })).rejects.toThrow('connection lost')
    expect(native.mock.calls.length + web.mock.calls.length).toBe(1)
  } finally {
    vi.unstubAllGlobals()
    vi.doUnmock('@tauri-apps/api/core')
    vi.doUnmock('@tauri-apps/plugin-http')
    vi.resetModules()
  }
})
