import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

describe('带文件的请求直接传原始数据', () => {
  type Invoke = (command: string, body?: unknown, options?: { headers: Record<string, string> }) => Promise<unknown>
  async function load(invoke: Invoke) {
    vi.resetModules()
    const plugin = vi.fn()
    const close = vi.fn().mockResolvedValue(undefined)
    vi.doMock('@tauri-apps/api/core', () => ({
      isTauri: () => true,
      invoke,
      Resource: class {
        constructor(readonly rid: number) {}
        close = close
      },
    }))
    vi.doMock('@tauri-apps/plugin-http', () => ({ fetch: plugin }))
    const { httpFetch } = await import('./tauri')
    return { httpFetch, plugin, close }
  }
  afterEach(() => {
    vi.doUnmock('@tauri-apps/api/core')
    vi.doUnmock('@tauri-apps/plugin-http')
    vi.resetModules()
  })
  const form = () => {
    const data = new FormData()
    data.append('model', 'asr')
    data.append('file', new Blob([new Uint8Array([0, 255, 128])]), 'audio.wav')
    return data
  }
  const init = (signal?: AbortSignal) => ({
    method: 'POST',
    headers: { Authorization: 'Bearer test' },
    body: form(),
    signal,
  })

  it('腾讯云原始 WAV 也走字节上传，不经通用插件展开为数字列表', async () => {
    const invoke = vi.fn<Invoke>(async (command) =>
      command === 'open_upload' ? 7 : { status: 200, contentType: null, body: '{}' },
    )
    const { httpFetch, plugin } = await load(invoke)
    await httpFetch('https://asr.cloud.tencent.com/test', {
      method: 'POST',
      body: new Blob(['wav'], { type: 'audio/wav' }),
    })
    expect(plugin).not.toHaveBeenCalled()
    expect(invoke.mock.calls[1][1]).toEqual(new TextEncoder().encode('wav'))
  })

  it('正文以字节传出，带上密钥和表单类型，回复原样交回', async () => {
    const invoke = vi.fn<Invoke>(async (command) =>
      command === 'open_upload' ? 7 : { status: 402, contentType: 'application/json', body: '{"message":"余额不足"}' },
    )
    const { httpFetch, plugin, close } = await load(invoke)
    const response = await httpFetch('https://example.com/audio', init())
    expect(response.status).toBe(402)
    expect(response.headers.get('Content-Type')).toBe('application/json')
    expect(await response.json()).toEqual({ message: '余额不足' })
    expect(plugin).not.toHaveBeenCalled()

    const [open, send] = invoke.mock.calls
    const { url, headers } = open[1] as { url: string; headers: [string, string][] }
    expect(url).toBe('https://example.com/audio')
    const sent = Object.fromEntries(headers)
    expect(sent.authorization).toBe('Bearer test')
    expect(sent['content-type']).toMatch(/^multipart\/form-data; ?boundary=/)
    expect(send[2]).toEqual({ headers: { upload: '7' } })
    expect(send[1]).toBeInstanceOf(Uint8Array)
    expect(new TextDecoder('latin1').decode(send[1] as Uint8Array)).toContain('filename="audio.wav"')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('没有正文的回复也能交回', async () => {
    const { httpFetch } = await load(async (command) =>
      command === 'open_upload' ? 7 : { status: 204, contentType: null, body: '' },
    )
    expect((await httpFetch('https://example.com/audio', init())).status).toBe(204)
  })

  it('等待回复时取消，会通知后台停止', async () => {
    const controller = new AbortController()
    const { httpFetch, close } = await load((command) =>
      command === 'open_upload'
        ? Promise.resolve(7)
        : new Promise((_, reject) => {
            queueMicrotask(() => {
              controller.abort()
              expect(close).toHaveBeenCalledTimes(1)
              reject(new Error('请求已取消。'))
            })
          }),
    )
    await expect(httpFetch('https://example.com/audio', init(controller.signal))).rejects.toThrow('请求已取消。')
  })

  it('发送前已取消时不发送', async () => {
    const controller = new AbortController()
    const invoke = vi.fn<Invoke>(async (command) => {
      if (command === 'open_upload') controller.abort()
      return 7
    })
    const { httpFetch, close } = await load(invoke)
    await expect(httpFetch('https://example.com/audio', init(controller.signal))).rejects.toThrow()
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['open_upload'])
    expect(close).toHaveBeenCalled()
  })
})

it('恢复副本保存失败时只清掉这次新写的文件，以前存好的留着', async () => {
  vi.resetModules()
  let failing = false
  const removed: string[] = []
  const invoke = vi.fn(async (command: string, ...rest: unknown[]) => {
    if (command === 'edit_recovery_media') return '/恢复'
    if (command === 'write_attachment') return `文件${++saved}`
    if (command === 'edit_recovery_write' && failing) throw new Error('磁盘已满')
    if (command === 'remove_attachment') removed.push(JSON.stringify(rest[0]))
    return undefined
  })
  let saved = 0
  vi.doMock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
  try {
    const { saveEditRecovery } = await import('./tauri')
    const record = { root: '/库', path: '其他/甲.md' } as Parameters<typeof saveEditRecovery>[0]
    const file = (name: string) => new File(['图'], name, { type: 'image/png' })
    const [old, added] = [file('旧.png'), file('新.png')]
    await saveEditRecovery(record, { attachments: [old], frames: [] })
    failing = true
    await expect(saveEditRecovery(record, { attachments: [old, added], frames: [] })).rejects.toThrow('磁盘已满')
    expect(saved).toBe(2)
    expect(removed).toHaveLength(1)
    expect(removed[0]).toContain('文件2')
  } finally {
    vi.doUnmock('@tauri-apps/api/core')
    vi.resetModules()
  }
})

it('恢复已插入正文的画面时仍能定位到原画面编号', async () => {
  vi.resetModules()
  let json = ''
  const invoke = vi.fn(async (command: string, args?: { json: string }) => {
    if (command === 'edit_recovery_media') return '/恢复'
    if (command === 'write_attachment') return '图.png'
    if (command === 'edit_recovery_write') json = args!.json
    if (command === 'read_cover') return new Uint8Array([1]).buffer
  })
  vi.doMock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
  try {
    const { saveEditRecovery, readEditRecoveryMedia } = await import('./tauri')
    const record = { root: '/库', path: '其他/甲.md' } as Parameters<typeof saveEditRecovery>[0]
    const file = new File(['图'], '图.png', { type: 'image/png' })
    await saveEditRecovery(record, { attachments: [], frames: [], inlineImages: [{ src: 'inline:2', file, frame: 2 }] })
    const media = await readEditRecoveryMedia(JSON.parse(json))
    expect(media.inlineImages?.[0]).toMatchObject({ src: 'inline:2', frame: 2 })
  } finally {
    vi.doUnmock('@tauri-apps/api/core')
    vi.resetModules()
  }
})

it.each([false, true])('Mac 分块读取系统 WAV，完成或取消都释放临时文件（取消 %s）', async (cancel) => {
  vi.resetModules()
  vi.doMock('./platform', () => ({ isMac: true }))
  const controller = new AbortController()
  let n = 0
  const invoke = vi.fn(async (command: string) => {
    if (command === 'finish_movie_audio') return new ArrayBuffer(0)
    if (command === 'read_movie_audio') {
      if (cancel) controller.abort()
      return n++ === 0 ? new ArrayBuffer(4 * 1024 ** 2) : new Uint8Array([11, 22]).buffer
    }
  })
  vi.doMock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
  try {
    const { readMovieAudio } = await import('./tauri')
    const result = readMovieAudio(new File(['sample'], 'sample.m4a'), controller.signal)
    if (cancel) await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    else {
      const audio = await result
      expect(audio).toBeInstanceOf(Blob)
      if (audio instanceof Blob) {
        expect(audio.size).toBe(4 * 1024 ** 2 + 2)
        expect([...new Uint8Array(await audio.slice(-2).arrayBuffer())]).toEqual([11, 22])
      }
    }
    expect(n).toBe(cancel ? 1 : 2)
    expect(invoke.mock.lastCall?.[0]).toBe('discard_movie_audio')
  } finally {
    vi.doUnmock('./platform')
    vi.doUnmock('@tauri-apps/api/core')
    vi.resetModules()
  }
})
