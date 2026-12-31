/* eslint-disable vue/one-component-per-file -- 入口测试在同一文件隔离多个页面和动画组件。 */
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App as VueApp } from 'vue'
import App from './App.vue'
import { defaultConfig } from './core/config'
import { useUpdate } from './components/useUpdate'
import * as platform from './shell/platform'
import { current, dismiss, TOAST_MS } from './components/useToast'
import { ShellError } from './core/errors'
import {
  loadConfigJson,
  onCollectionChanged,
  loadOnboarding,
  saveOnboarding,
  inspectCollection,
  saveConfig,
  resetConfig,
  dirExists,
  restoreRenamedNotes,
  type LoadedConfig,
} from './shell/tauri'

vi.mock('./shell/tauri', () => ({
  closeWindow: vi.fn(),
  appVersion: async () => '1.0.0',
  verifyUpdatePolicy: vi.fn(async () => true),
  checkAppUpdate: vi.fn(async () => {
    const limits = {
      requiredBelow: updateLevel === 'required' ? '1.1.0' : null,
      recommendedBelow: updateLevel === 'recommended' ? '1.1.0' : null,
    }
    return {
      version: '1.1.0',
      download,
      install,
      close: vi.fn(),
      rawJson: {
        policyPayload: JSON.stringify({ version: '1.1.0', windows: limits, macos: limits }),
        policySignature: 'test',
      },
    }
  }),
  loadConfigJson: vi.fn(),
  resetConfig: vi.fn().mockResolvedValue(undefined),
  openDataFolder: vi.fn().mockResolvedValue(undefined),
  restoreRenamedNotes: vi.fn().mockResolvedValue(0),
  loadOnboarding: vi.fn().mockResolvedValue({ finished: false, celebrated: false }),
  saveOnboarding: vi.fn().mockResolvedValue(undefined),
  ensurePrompts: vi.fn().mockResolvedValue({}),
  dirExists: vi.fn().mockResolvedValue(true),
  listEditRecoveries: vi.fn().mockResolvedValue([]),
  cleanupAttachmentParts: vi.fn().mockResolvedValue(undefined),
  restoreNote: vi.fn(),
  inspectCollection: vi.fn(async (config: ReturnType<typeof defaultConfig>) => ({ config, hasNotes: false })),
  onCollectionChanged: vi.fn().mockResolvedValue(() => {}),
  watchCollection: vi.fn().mockResolvedValue(undefined),
  saveConfig: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('./pages/OnboardingPage.vue', () => ({
  default: {
    props: ['config'],
    emits: ['done'],
    template:
      "<button @click=\"$emit('done', config, '其他/欢迎使用 ContentToMd-2026-10-27.md')\">跳过引导测试</button>",
  },
}))
const { download, install, hasUnsaved } = vi.hoisted(() => ({
  download: vi.fn().mockResolvedValue(undefined),
  install: vi.fn().mockResolvedValue(undefined),
  hasUnsaved: vi.fn(() => false),
}))
let updateLevel: 'normal' | 'recommended' | 'required' = 'normal'
vi.mock('./pages/CollectPage.vue', () => ({
  default: {
    props: ['config'],
    methods: { hasUnsaved },
    template: '<div data-test="home">{{ config.domains.map(d => d.name).join("、") }}</div>',
  },
}))
const showServices = vi.hoisted(() => vi.fn())
const saveServices = vi.hoisted(() => vi.fn())
vi.mock('./pages/SettingsPage.vue', () => ({
  default: {
    props: ['forNote', 'config'],
    data: () => ({ readingPreview: { appearance: 'light', readingSize: 19 } }),
    methods: { showServices, save: saveServices },
    template: `<div v-if="forNote"><button data-test="return-note" @click="$emit('returnNote')">返回笔记</button>
    <button data-test="setting-change" @click="$emit('pending',true)">修改设置</button></div>`,
  },
}))
const { refreshOriginals, loadLibrary, refreshFile } = vi.hoisted(() => ({
  refreshOriginals: vi.fn(),
  loadLibrary: vi.fn(),
  refreshFile: vi.fn(),
}))
vi.mock('./pages/LibraryPage.vue', () => ({
  default: {
    methods: { load: loadLibrary, refreshOriginals },
    template: `<button data-test="open-note" @click="$emit('open','记录.md',[])">打开</button>`,
  },
}))
vi.mock('./pages/NotePage.vue', () => ({
  default: {
    props: ['path', 'configuring'],
    methods: { refreshFile },
    template: `<div><span data-test="note">{{ path }}</span>
    <button data-test="setup" :disabled="configuring" @click="$emit('dirty',true);$emit('goSettings',['vision'])">去配置</button></div>`,
  },
}))
vi.mock('./components/TitleBar.vue', () => ({
  default: {
    inheritAttrs: false,
    emits: ['navigate'],
    setup() {
      return { update: useUpdate() }
    },
    template: `<button data-test="library-link" @click="$emit('navigate', 'library')">收藏库</button>
      <button data-test="settings-link" @click="$emit('navigate', 'settings')">设置</button>
      <button data-test="update-link" @click="update.open()">打开更新</button>`,
  },
}))
vi.mock('./components/WelcomeCelebration.vue', async () => {
  const { defineComponent } = await import('vue')
  return {
    default: defineComponent({
      emits: ['played'],
      mounted() {
        this.$emit('played')
      },
      template: '<canvas data-test="celebration" />',
    }),
  }
})
vi.mock('./components/pageFade', () => ({ vPageFade: {} }))
const loaded = (json: string | null, status: LoadedConfig['status'] = 'ok') => ({ json, status })
let app: VueApp | undefined
async function settle() {
  for (let i = 0; i < 16; i++) await Promise.resolve()
  await nextTick()
}
async function mount() {
  document.body.innerHTML = '<div id="test"></div>'
  app = createApp({ render: () => h(App) })
  app.mount('#test')
  await settle()
}
beforeEach(() => {
  updateLevel = 'normal'
  vi.spyOn(platform, 'isWindows', 'get').mockReturnValue(true)
  while (current.value) dismiss()
  vi.clearAllMocks()
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(null))
  vi.mocked(loadOnboarding).mockResolvedValue({ finished: false, celebrated: false })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.removeItem('known-update')
  dismiss()
  app?.unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('跟随系统实时切换，预览固定外观期间忽略系统，离开后恢复保存的阅读偏好', async () => {
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => media)
  vi.mocked(loadConfigJson).mockResolvedValueOnce(
    loaded(JSON.stringify({ ...defaultConfig(), vaultPath: 'demo', readingSize: 17 })),
  )
  await mount()
  const root = document.documentElement
  const change = async (dark: boolean) => {
    media.matches = dark
    media.dispatchEvent(new Event('change'))
    await settle()
  }
  expect(root.dataset.scheme).toBe('dark')
  await change(false)
  expect(root.dataset.scheme).toBe('light')
  document.querySelector<HTMLButtonElement>('[data-test=settings-link]')!.click()
  await settle()
  await change(true)
  expect(root.dataset.scheme).toBe('light')
  expect(root.style.getPropertyValue('--fs-reading')).toBe('19px')
  document.querySelector<HTMLButtonElement>('[data-test=library-link]')!.click()
  await settle()
  expect(root.dataset.scheme).toBe('dark')
  expect(root.style.getPropertyValue('--fs-reading')).toBe('17px')
})

it('首次进入引导，跳过后挂载真实首页并记录礼花', async () => {
  await mount()
  expect(document.querySelector('[data-test="home"]')).toBeNull()
  Array.from(document.querySelectorAll('button'))
    .find((b) => b.textContent === '跳过引导测试')
    ?.click()
  await settle()
  expect(document.querySelector('[data-test="home"]')).not.toBeNull()
  expect(saveOnboarding).toHaveBeenCalledWith({ finished: true, celebrated: true })
  expect(current.value?.text).toBe('欢迎笔记已放进收藏库，可以先看看。')
  const action = current.value?.action
  if (!action) throw new Error('欢迎提示缺少打开入口')
  expect(action.label).toBe('去看看')
  action.run()
  await settle()
  expect(document.querySelector('[data-test="note"]')?.textContent).toBe('其他/欢迎使用 ContentToMd-2026-10-27.md')
})

it('已有配置的老用户不重新引导或播放礼花', async () => {
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  await mount()
  expect(document.body.textContent).not.toContain('跳过引导测试')
  expect(document.querySelector('[data-test="home"]')).not.toBeNull()
  expect(document.querySelector('[data-test="celebration"]')).toBeNull()
})

it('跳过后重启保持首页，不因音视频未配置再次引导或庆祝', async () => {
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  vi.mocked(loadOnboarding).mockResolvedValue({ finished: true, celebrated: true })
  await mount()
  expect(document.body.textContent).not.toContain('跳过引导测试')
  expect(document.querySelector('[data-test="celebration"]')).toBeNull()
  expect(saveOnboarding).not.toHaveBeenCalled()
})

it('启动时补入已有库领域并保存，页面使用同步后的配置', async () => {
  const config = defaultConfig()
  config.vaultPath = 'C:\\test\\已有库'
  config.domains.unshift({ id: 7, name: '已有分类' })
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  vi.mocked(inspectCollection).mockImplementationOnce(async (c) => ({
    config: { ...c, domains: [c.domains[0], { id: 8, name: '设计UI' }, c.domains[1]] },
    hasNotes: true,
  }))
  await mount()
  expect(inspectCollection).toHaveBeenCalledWith(config)
  expect(saveConfig).toHaveBeenCalledWith(
    expect.objectContaining({
      domains: [
        { id: 7, name: '已有分类' },
        { id: 8, name: '设计UI' },
        { id: 99, name: '其他' },
      ],
    }),
  )
  expect(document.querySelector('[data-test="home"]')?.textContent).toBe('已有分类、设计UI、其他')
})

it('找不到收藏库时可以直接去设置，文件夹放回来后提示自动消失', async () => {
  vi.useFakeTimers()
  const config = { ...defaultConfig(), vaultPath: '/移动硬盘/库' }
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  vi.mocked(dirExists).mockResolvedValue(false)
  try {
    await mount()
    const notice = () => document.querySelector('.fatal')
    expect(notice()?.textContent).toContain('找不到收藏库：/移动硬盘/库')
    expect(restoreRenamedNotes).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3000)
    expect(notice()).not.toBeNull()
    const button = notice()?.querySelector('button')
    expect(button?.textContent).toBe('去设置')
    button?.click()
    await settle()
    expect(
      document.querySelector<HTMLElement>('[data-test="home"]')?.closest<HTMLElement>('div[style]')?.style.display,
    ).toBe('none')
    vi.mocked(dirExists).mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(notice()).toBeNull()
    // 和启动时一样，先收拾上次中断留下的文件
    expect(restoreRenamedNotes).toHaveBeenCalledOnce()
    vi.mocked(dirExists).mockClear()
    await vi.advanceTimersByTimeAsync(9000)
    expect(dirExists).not.toHaveBeenCalled()
  } finally {
    vi.mocked(dirExists).mockResolvedValue(true)
  }
})

it('已有领域无变化时启动不重复保存配置', async () => {
  const config = defaultConfig()
  config.vaultPath = 'C:\\test\\空库'
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  await mount()
  expect(inspectCollection).toHaveBeenCalledTimes(1)
  expect(saveConfig).not.toHaveBeenCalled()
})

it('笔记带着未保存内容去配置服务，点返回或收藏库都回到同一个编辑器', async () => {
  const config = defaultConfig()
  config.vaultPath = 'demo'
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  await mount()
  const click = async (name: string) => {
    document.querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!.click()
    await settle()
  }
  await click('library-link')
  await click('open-note')
  const before = document.querySelector('[data-test=note]')
  for (const dest of ['return-note', 'library-link']) {
    await click('setup')
    expect(showServices).toHaveBeenCalledWith(['vision'])
    expect(document.querySelector('[data-test=return-note]')).not.toBeNull()
    expect(before?.isConnected).toBe(true)
    await click(dest)
    expect(document.querySelector('[data-test=note]')).toBe(before)
    expect(document.querySelector('[data-test=return-note]')).toBeNull()
    expect(document.querySelector('[role=alertdialog]')).toBeNull()
  }
})

it('返回笔记时等待验证，不能同时放弃，验证失败仍需确认未保存的设置', async () => {
  const config = defaultConfig()
  config.vaultPath = 'demo'
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  await mount()
  let finish!: (ok: boolean) => void
  saveServices.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  for (const name of ['library-link', 'open-note', 'setup', 'setting-change', 'return-note']) {
    document.querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!.click()
    await settle()
  }
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')).find(
      (b) => b.textContent?.trim() === label,
    )!
  button('保存设置').click()
  await nextTick()
  expect(button('放弃修改').disabled).toBe(true)
  expect(button('继续设置').disabled).toBe(true)
  finish(false)
  await settle()
  document.querySelector<HTMLButtonElement>('[data-test=return-note]')!.click()
  await settle()
  expect(button('放弃修改').disabled).toBe(false)
})
it('单独的原文变动只交给当前库，笔记变动仍刷新完整列表', async () => {
  const config = defaultConfig()
  config.vaultPath = 'test-vault'
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  await mount()
  document.querySelector<HTMLButtonElement>('[data-test="library-link"]')!.click()
  await settle()
  const notify = vi.mocked(onCollectionChanged).mock.calls.at(-1)![0]
  vi.mocked(inspectCollection).mockClear()
  loadLibrary.mockClear()
  notify('other-vault', 'originals')
  notify(config.vaultPath, 'originals')
  await settle()
  expect(refreshOriginals).toHaveBeenCalledTimes(1)
  expect(inspectCollection).not.toHaveBeenCalled()
  expect(loadLibrary).not.toHaveBeenCalled()
  notify(config.vaultPath, 'notes')
  await settle()
  expect(loadLibrary).toHaveBeenCalledWith(true)
  document.querySelector<HTMLButtonElement>('[data-test="open-note"]')!.click()
  await settle()
  refreshFile.mockClear()
  notify(config.vaultPath, 'originals')
  expect(refreshFile).toHaveBeenCalledTimes(1)
  expect(refreshOriginals).toHaveBeenCalledTimes(1)
})

it('进入收藏库和窗口重新聚焦时补入新领域', async () => {
  const config = defaultConfig()
  config.vaultPath = 'test-vault'
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  await mount()
  vi.mocked(inspectCollection).mockImplementationOnce(async (c) => ({
    config: { ...c, domains: [...c.domains, { id: 1, name: '首次新增' }] },
    hasNotes: false,
  }))
  document.querySelector<HTMLButtonElement>('[data-test="library-link"]')?.click()
  await settle()
  expect(document.querySelector('[data-test="home"]')?.textContent).toContain('首次新增')
  vi.mocked(inspectCollection).mockImplementationOnce(async (c) => ({
    config: { ...c, domains: [...c.domains, { id: 2, name: '再次新增' }] },
    hasNotes: false,
  }))
  window.dispatchEvent(new Event('focus'))
  await settle()
  expect(document.querySelector('[data-test="home"]')?.textContent).toContain('首次新增、再次新增')
  expect(saveConfig).not.toHaveBeenCalled()
})

it('推荐更新等任务结束再提醒，稍后只影响同一次运行', async () => {
  vi.useFakeTimers()
  updateLevel = 'recommended'
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  hasUnsaved.mockReturnValue(true)
  await mount()
  expect(document.querySelector('[role=alertdialog]')).toBeNull()
  hasUnsaved.mockReturnValue(false)
  await vi.advanceTimersByTimeAsync(5000)
  document.querySelector<HTMLButtonElement>('.dialog button.soft')!.click()
  await settle()
  await vi.advanceTimersByTimeAsync(86400000)
  expect(document.querySelector('.dialog')).toBeNull()
  app?.unmount()
  await mount()
  await vi.advanceTimersByTimeAsync(5000)
  expect(document.querySelector('.dialog')?.textContent).toContain('稍后提醒')
})

it('强制更新不能点遮罩跳过，撤回后解除限制', async () => {
  vi.useFakeTimers()
  updateLevel = 'required'
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  await mount()
  await vi.advanceTimersByTimeAsync(5000)
  document.querySelector<HTMLElement>('.mask')!.click()
  await settle()
  expect(document.querySelector('.dialog')?.textContent).toContain('退出软件')
  updateLevel = 'normal'
  await vi.advanceTimersByTimeAsync(21600000)
  expect(document.querySelector('.dialog')).toBeNull()
})

it('签名无效时只允许主动打开普通更新', async () => {
  vi.useFakeTimers()
  updateLevel = 'required'
  const { verifyUpdatePolicy } = await import('./shell/tauri')
  vi.mocked(verifyUpdatePolicy).mockResolvedValueOnce(false)
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  await mount()
  await vi.advanceTimersByTimeAsync(5000)
  expect(document.querySelector('.dialog')).toBeNull()
  document.querySelector<HTMLButtonElement>('[data-test=update-link]')!.click()
  await settle()
  expect(document.querySelector('.dialog')?.textContent).toContain('发现新版本')
})

it('强制更新下载失败可重试，Esc 不能跳过', async () => {
  vi.useFakeTimers()
  updateLevel = 'required'
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  download.mockRejectedValueOnce(new Error('offline'))
  await mount()
  await vi.advanceTimersByTimeAsync(5000)
  document.querySelector<HTMLButtonElement>('.dialog button.primary')!.click()
  await settle()
  document.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle()
  expect(document.querySelector('.dialog')?.textContent).toContain('前往 GitHub 下载')
  expect(document.querySelector('.dialog')?.textContent).toContain('更新下载失败，请检查网络连接。')
  expect(install).not.toHaveBeenCalled()
  document.querySelector<HTMLButtonElement>('.dialog button.primary')!.click()
  await settle()
  expect(download).toHaveBeenCalledTimes(2)
  expect(install).toHaveBeenCalledOnce()
})

it('有未保存内容时不下载更新，保存后可以继续', async () => {
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(defaultConfig())))
  hasUnsaved.mockReturnValue(true)
  try {
    await mount()
    document.querySelector<HTMLButtonElement>('[data-test=update-link]')!.click()
    await settle()
    const action = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '下载并安装',
    )!
    action.click()
    await settle()
    expect(download).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
    hasUnsaved.mockReturnValue(false)
    action.click()
    await settle()
    expect(download).toHaveBeenCalledTimes(1)
    expect(install).toHaveBeenCalledTimes(1)
  } finally {
    hasUnsaved.mockReturnValue(false)
  }
})

it.each(['normal', 'recommended', 'required'] as const)(
  '%s 更新下载中只有取消下载，迟到的完成回调不能触发安装',
  async (level) => {
    updateLevel = level
    vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(defaultConfig())))
    let finish = () => {}
    download.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          finish = r
        }),
    )
    await mount()
    const open = document.querySelector<HTMLButtonElement>('[data-test=update-link]')!
    open.click()
    await settle()
    document.querySelector<HTMLButtonElement>('.dialog button.primary')!.click()
    await settle()
    expect(download).toHaveBeenCalledOnce()
    expect(document.querySelector('.dialog h2')?.textContent).toBe('正在下载更新')
    expect([...document.querySelectorAll('.dialog button')].map((b) => b.textContent)).toEqual(['取消下载'])
    document.querySelector<HTMLButtonElement>('.dialog button.soft')!.click()
    await settle()
    finish()
    await settle()
    expect(install).not.toHaveBeenCalled()
    expect(download.mock.calls[0][1].signal.aborted).toBe(true)
    if (level === 'required') {
      expect(document.querySelector('.dialog')?.textContent).toContain('需要更新才能继续使用')
    } else {
      expect(document.querySelector('.dialog')).toBeNull()
      open.click()
    }
    await settle()
    document.querySelector<HTMLButtonElement>('.dialog button.primary')!.click()
    await settle()
    expect(download).toHaveBeenCalledTimes(2)
    expect(install).toHaveBeenCalledOnce()
  },
)

it('安装期间无按钮，Esc 和遮罩无法关闭，安装失败可直接重试', async () => {
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(defaultConfig())))
  let fail = () => {}
  install.mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        fail = () => reject(new Error('install'))
      }),
  )
  await mount()
  document.querySelector<HTMLButtonElement>('[data-test=update-link]')!.click()
  await settle()
  document.querySelector<HTMLButtonElement>('.dialog button.primary')!.click()
  await settle()
  expect(document.querySelector('.dialog h2')?.textContent).toBe('正在安装更新')
  expect(document.querySelector('.dialog button')).toBeNull()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  document.querySelector<HTMLElement>('.mask')!.click()
  await settle()
  expect(document.querySelector('.dialog')?.textContent).toContain('安装完成后将自动重启')
  fail()
  await settle()
  expect(document.querySelector('.dialog')?.textContent).toContain('更新安装失败')
  const retry = document.querySelector<HTMLButtonElement>('.dialog button.primary')!
  expect(retry.textContent).toBe('重试')
  retry.click()
  await settle()
  expect(download).toHaveBeenCalledOnce()
  expect(install).toHaveBeenCalledTimes(2)
})

it('启动检查失败后短期重试，网络恢复后解除已撤回的限制', async () => {
  vi.useFakeTimers()
  const { checkAppUpdate } = await import('./shell/tauri')
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  updateLevel = 'required'
  await mount()
  await vi.advanceTimersByTimeAsync(5000)
  app?.unmount()
  vi.mocked(checkAppUpdate).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
  await mount()
  await vi.advanceTimersByTimeAsync(15000)
  expect(document.querySelector('.dialog')?.textContent).toContain('退出软件')
  expect(checkAppUpdate).toHaveBeenCalledTimes(3)
  vi.mocked(checkAppUpdate).mockResolvedValueOnce(null)
  window.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(100)
  expect(document.querySelector('.dialog')).toBeNull()
  expect(localStorage.getItem('known-update')).toBeNull()
})

it('离线超过一天，已知更新仍能手动打开，但不再强制且不会空安装', async () => {
  vi.useFakeTimers()
  const { checkAppUpdate } = await import('./shell/tauri')
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  updateLevel = 'required'
  await mount()
  await vi.advanceTimersByTimeAsync(5000)
  app?.unmount()
  vi.setSystemTime(Date.now() + 86400001)
  vi.mocked(checkAppUpdate).mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
  await mount()
  await vi.advanceTimersByTimeAsync(5000)
  expect(document.querySelector('.dialog')).toBeNull()
  document.querySelector<HTMLButtonElement>('[data-test=update-link]')!.click()
  await settle()
  expect(document.querySelector('.dialog')?.textContent).toContain('发现新版本')
  document.querySelector<HTMLButtonElement>('.dialog button.primary')!.click()
  await settle()
  expect(install).not.toHaveBeenCalled()
  expect(document.querySelector('.dialog')?.textContent).toContain('更新下载失败')
})

it('设置损坏时换用上次可用的设置，并提示放回了改名中断的笔记', async () => {
  const config = { ...defaultConfig(), vaultPath: '/tmp/临时库' }
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config), 'recovered'))
  await mount()
  expect(current.value?.text).toBe('设置文件已损坏，已恢复上次可用的设置。')
  expect(document.querySelector('[data-test="home"]')).not.toBeNull()
  app?.unmount()
  dismiss()

  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config), 'restored'))
  await mount()
  expect(current.value?.text).toBe('找不到设置文件，已恢复上次可用的设置。')
  app?.unmount()
  dismiss()

  vi.mocked(restoreRenamedNotes).mockResolvedValueOnce(2)
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  await mount()
  expect(current.value?.text).toBe('已恢复上次领域改名时中断的笔记。')
})

it('启动时发出的提示会真的显示出来', async () => {
  // jsdom 没有 popover，浮层没打开时用户看不到提示，只看文字查不出来。
  const showPopover = vi.fn()
  Object.assign(HTMLElement.prototype, { showPopover, hidePopover: vi.fn() })
  try {
    const config = { ...defaultConfig(), vaultPath: '/tmp/临时库' }
    vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config), 'recovered'))
    await mount()
    expect(document.querySelector('.toast')?.textContent).toContain('设置文件已损坏，已恢复上次可用的设置。')
    expect(showPopover).toHaveBeenCalled()
    expect(document.querySelectorAll('.toast-host')).toHaveLength(1)
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
    Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover')
  }
})

it('启动较慢时，等页面出来才显示提示；有几条就依次显示', async () => {
  vi.useFakeTimers()
  const config = { ...defaultConfig(), vaultPath: '/tmp/临时库' }
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config), 'recovered'))
  vi.mocked(restoreRenamedNotes).mockResolvedValueOnce(2)
  vi.mocked(inspectCollection).mockRejectedValueOnce(new Error('同步失败'))
  let ready!: (found: boolean) => void
  vi.mocked(dirExists).mockReturnValueOnce(new Promise((resolve) => (ready = resolve)))
  await mount()
  expect(document.querySelector('[data-test="home"]')).toBeNull()
  expect(current.value).toBeNull()

  ready(true)
  await settle()
  expect(document.querySelector('[data-test="home"]')).not.toBeNull()
  for (const text of [
    '设置文件已损坏，已恢复上次可用的设置。',
    '已恢复上次领域改名时中断的笔记。',
    '已有领域同步失败，请重新打开软件后重试。',
  ]) {
    expect(current.value?.text).toBe(text)
    vi.advanceTimersByTime(TOAST_MS)
  }
  expect(current.value).toBeNull()
})

it('启动失败时说清原因，英文收进复制错误信息；重试成功后照常打开，恢复提示不丢', async () => {
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement
  const { ensurePrompts, openDataFolder } = await import('./shell/tauri')
  vi.mocked(loadConfigJson).mockResolvedValue(loaded(JSON.stringify(defaultConfig())))
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(defaultConfig()), 'recovered'))
  vi.mocked(ensurePrompts).mockRejectedValueOnce(
    new ShellError('没有权限读取整理指令，请修改权限后重试。\nPermission denied (os error 13)'),
  )
  await mount()
  const dialog = document.querySelector('.dialog')
  expect(dialog?.textContent).toContain('无法启动')
  expect(dialog?.textContent).toContain('没有权限读取整理指令，请修改权限后重试。')
  expect(dialog?.textContent).toContain('收藏库里的笔记不受影响。')
  expect(dialog?.textContent).not.toContain('Permission denied')
  expect(button('复制错误信息')).toBeDefined()
  expect(document.querySelector('[data-test="library-link"]')).not.toBeNull()
  button('打开所在文件夹').click()
  expect(openDataFolder).toHaveBeenCalledOnce()

  button('重试').click()
  await settle()
  expect(document.querySelector('.dialog')).toBeNull()
  expect(document.querySelector('[data-test="home"]')).not.toBeNull()
  expect(current.value?.text).toBe('设置文件已损坏，已恢复上次可用的设置。')
})

it('启动失败的原因里没有英文时，不显示复制错误信息', async () => {
  vi.mocked(loadConfigJson).mockRejectedValueOnce('无法打开钥匙串。')
  await mount()
  expect(document.querySelector('.dialog')?.textContent).toContain('无法打开钥匙串。')
  expect(document.body.textContent).not.toContain('复制错误信息')
})

it('设置损坏又没有备份时，可以打开文件夹或重新设置，标题栏一直在', async () => {
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(null, 'damaged'))
  await mount()
  expect(document.body.textContent).toContain('无法读取设置')
  expect(document.querySelector('[data-test="library-link"]')).not.toBeNull()
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '重新设置')
  button?.click()
  await settle()
  await settle()
  expect(resetConfig).toHaveBeenCalledOnce()
  expect(saveOnboarding).toHaveBeenCalledWith({ finished: false, celebrated: true })
  expect(document.body.textContent).toContain('跳过引导测试')
})

it('启动时选中的自定义指令缺失，仍能进入首页并提示使用默认指令', async () => {
  const config = {
    ...defaultConfig(),
    promptFiles: [{ mode: '原文精修', id: 'missing', name: '手记', text: '', missing: true }],
    promptFileSelections: { 原文精修: 'missing' },
  }
  vi.mocked(loadConfigJson).mockResolvedValueOnce(loaded(JSON.stringify(config)))
  await mount()
  expect(document.querySelector('[data-test="home"]')).not.toBeNull()
  expect(current.value?.text).toContain('已使用系统默认指令')
})
