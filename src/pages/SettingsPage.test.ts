// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import SettingsPage from './SettingsPage.vue'
import { annotationBaseColor, defaultConfig, type Config } from '../core/config'
import { DEFAULT_PROMPTS, editablePromptText, migratePromptChoices, resolvePrompts } from '../core/defaultPrompts'
import { keyId, type UsageRecord } from '../core/cost'
import type * as Tauri from '../shell/tauri'
import {
  saveConfig,
  readUsage,
  collectionFacts,
  countDomainNotes,
  renameDomain,
  deleteDomain,
  restoreDomain,
  guardClose,
  destroyWindow,
  inspectCollection,
  canSaveIn,
  pickFolder,
  writeClipboard,
} from '../shell/tauri'
import { toast } from '../components/useToast'
import { getTencentAppId, listModels, testService } from '../core/services'
import { AppError } from '../core/errors'
vi.mock('../core/services', () => ({
  testService: vi.fn(),
  listModels: vi.fn().mockResolvedValue(['deepseek-flash']),
  getTencentAppId: vi.fn(),
}))
vi.mock('../components/useToast', () => ({ toast: vi.fn() }))

vi.mock('../shell/tauri', async (importOriginal) => ({
  onUsageRecorded: (await importOriginal<typeof Tauri>()).onUsageRecorded,
  appVersion: vi.fn().mockResolvedValue('1.1.1'),
  openLink: vi.fn().mockResolvedValue(undefined),
  saveConfig: vi.fn().mockResolvedValue(undefined),
  readUsage: vi.fn().mockResolvedValue([]),
  collectionFacts: vi.fn().mockResolvedValue({ notes: [], failed: 0 }),
  listObsidianVaults: vi.fn().mockResolvedValue([]),
  dirExists: vi.fn().mockResolvedValue(false),
  listSystemFonts: vi.fn().mockResolvedValue([['PingFang SC', '苹方-简']]),
  listSubfolders: vi.fn().mockResolvedValue([]),
  guardClose: vi.fn().mockResolvedValue(() => {}),
  pickFolder: vi.fn(),
  canSaveIn: vi.fn(async () => true),
  writeClipboard: vi.fn(),
  countDomainNotes: vi.fn(),
  renameDomain: vi.fn().mockResolvedValue([]),
  deleteDomain: vi.fn(),
  restoreDomain: vi.fn(),
  httpFetch: vi.fn(),
  ensureSubfolder: vi.fn(),
  destroyWindow: vi.fn(),
  inspectCollection: vi.fn(async (config: Config) => ({ config, hasNotes: false })),
}))
let app: App
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(testService).mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
})
afterEach(() => {
  app?.unmount()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
async function mount(
  price?: number,
  setup?: (config: Config) => void,
  beforeClose?: () => Promise<boolean>,
  onReturnNote?: () => void,
) {
  const config = reactive(defaultConfig())
  config.domains.unshift({ id: 1, name: '为人处世' })
  setup?.(config)
  migratePromptChoices(config)
  config.services.text.price = price === undefined ? undefined : { input: price }
  const pending = vi.fn()
  const saved = vi.fn()
  const busy = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  app = createApp(SettingsPage, {
    config,
    forNote: !!onReturnNote,
    onReturnNote,
    firstRun: false,
    beforeClose,
    prompts: { ...DEFAULT_PROMPTS, 要点提炼: '整理方式：要点提炼\n本机默认指令。' },
    onPending: pending,
    onSaved: saved,
    onDomainBusy: busy,
  })
  // Vue 的组件实例暴露了 defineExpose({ save })。
  const vm = app.mount(root) as InstanceType<typeof SettingsPage>
  const toggle = root.querySelector<HTMLButtonElement>('.price-toggle')
  if (!toggle) throw new Error('缺少价格开关')
  toggle.click()
  await nextTick()
  const field = root.querySelector<HTMLInputElement>('input[inputmode="decimal"]')
  if (!field) throw new Error('缺少价格输入框')
  const input = field
  async function fill(value: string) {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }
  return { vm, root, pending, saved, busy, fill, config }
}
it('外观和字号可即时试读，改回原值清除修改，保存时不测试服务', async () => {
  const { vm, root, pending, saved, config } = await mount()
  const card = root.querySelector<HTMLElement>('[data-card=appearance]')!
  card.click()
  await nextTick()
  const choose = async (scheme: string, size: number) => {
    card.querySelector<HTMLButtonElement>(`[data-appearance="${scheme}"]`)!.click()
    card.querySelector<HTMLButtonElement>(`[data-reading-size="${size}"]`)!.click()
    await nextTick()
    expect(vm.readingPreview).toEqual({ appearance: scheme, readingSize: size })
    expect(card.querySelector('[data-reading-size][aria-pressed=true]')?.getAttribute('data-reading-size')).toBe(
      String(size),
    )
  }
  expect(Array.from(card.querySelectorAll('[data-appearance]'), (b) => b.textContent?.trim())).toEqual([
    '跟随系统',
    '浅色',
    '深色',
  ])
  expect(card.querySelector('[data-appearance] svg, [data-reading-size] svg')).toBeNull()
  expect(card.querySelectorAll('[data-reading-size]')).toHaveLength(4)
  await choose('dark', 19)
  expect(config).toMatchObject({ appearance: 'system', readingSize: 15 })
  expect(pending).toHaveBeenLastCalledWith(true)
  await choose('system', 15)
  expect(pending).toHaveBeenLastCalledWith(false)
  await choose('light', 17)
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('写入失败'))
  expect(await vm.save()).toBe(false)
  expect(saved).not.toHaveBeenCalled()
  expect(config).toMatchObject({ appearance: 'system', readingSize: 15 })
  expect(vm.readingPreview).toEqual({ appearance: 'light', readingSize: 17 })
  expect(await vm.save()).toBe(true)
  expect(saved.mock.calls[0][0]).toMatchObject({ appearance: 'light', readingSize: 17 })
  await choose('dark', 14)
  Array.from(root.querySelectorAll<HTMLButtonElement>('.save-bar button'))
    .find((b) => b.textContent?.trim() === '撤销')!
    .click()
  await nextTick()
  expect(vm.readingPreview).toEqual({ appearance: 'light', readingSize: 17 })
  expect(pending).toHaveBeenLastCalledWith(false)
  expect(testService).not.toHaveBeenCalled()
})
it('同名模型缺价时指明对应服务，返回时恢复价格区的展开状态', async () => {
  const base = { time: '2026-01-03T00:00:00Z', keyId: await keyId('demo'), model: 'demo-model' }
  vi.mocked(readUsage).mockResolvedValueOnce([
    { ...base, service: 'text', cost: 0.02 },
    { ...base, service: 'vision', cost: null },
  ])
  const { root } = await mount(undefined, (c) => {
    for (const k of ['text', 'vision'] as const) Object.assign(c.services[k], { apiKey: 'demo', model: base.model })
  })
  root.querySelector<HTMLButtonElement>('[data-fees]')!.click()
  await vi.waitFor(() => expect(root.querySelector('.fees .notice')?.textContent).toContain('demo-model（看图理解）'))
  root.querySelector<HTMLButtonElement>('[data-fill]')!.click()
  await nextTick()
  const vision = root.querySelector('[data-service="vision"]')!
  expect(vision.contains(document.activeElement)).toBe(true)
  ;[...vision.querySelectorAll('button')].find((b) => b.textContent === '返回 AI 费用')!.click()
  await nextTick()
  expect(vision.querySelector('.price-toggle')?.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement?.hasAttribute('data-fees')).toBe(true)
  expect(saveConfig).not.toHaveBeenCalled()
})

it('只用过一个未填单价的模型时点名提示，补价保存后只提示历史缺失', async () => {
  vi.mocked(readUsage).mockResolvedValueOnce([
    { time: '2026-01-03T00:00:00Z', service: 'text', keyId: await keyId('demo'), model: 'test-only', cost: null },
  ])
  const { root, vm } = await mount(undefined, (c) => {
    Object.assign(c.services.text, { apiKey: 'demo', model: 'test-only' })
  })
  root.querySelector<HTMLButtonElement>('[data-fees]')!.click()
  const notice = () => root.querySelector('.fees .notice')?.textContent
  await vi.waitFor(() => expect(notice()).toContain('test-only 未填写单价'))
  root.querySelector<HTMLButtonElement>('[data-fill]')!.click()
  await nextTick()
  for (const k of ['input', 'output']) {
    const field = root.querySelector<HTMLInputElement>('[data-service=text] [data-price=' + k + ']')!
    field.value = '0'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await nextTick()
  expect(await vm.save()).toBe(true)
  expect(document.activeElement?.hasAttribute('data-fees')).toBe(true)
  await vi.waitFor(() => expect(notice()).toContain('1 次历史调用未记录费用'))
  expect(root.querySelector('[data-fill]')).toBeNull()
  expect(testService).not.toHaveBeenCalled()
  expect(saveConfig).toHaveBeenCalledWith(
    expect.objectContaining({
      services: expect.objectContaining({
        text: expect.objectContaining({ model: 'test-only', apiKey: 'demo', price: { input: 0, output: 0 } }),
      }),
    }),
  )
})

async function openMonthlyFees(record: UsageRecord) {
  const { appendUsage } = await vi.importActual<typeof Tauri>('../shell/tauri')
  const invoke = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke })
  vi.mocked(readUsage).mockResolvedValueOnce([record])
  const { root } = await mount(undefined, (c) => (c.vaultPath = '隔离收藏库'))
  root.querySelector<HTMLButtonElement>('[data-fees]')!.click()
  await nextTick()
  root.querySelector<HTMLButtonElement>('.fees .period')!.click()
  await nextTick()
  return { fees: root.querySelector('.fees')!, appendUsage, invoke }
}

it('后台记账成功后只刷新费用，保留本月和已展开的服务，不重复记账', async () => {
  const base = { time: new Date().toISOString(), keyId: 'demo', model: 'demo' }
  const asr = { ...base, service: 'asr' as const, cost: 0.006 }
  const text = { ...base, service: 'text' as const, cost: 0.02 }
  const { fees, appendUsage, invoke } = await openMonthlyFees(asr)
  fees.querySelector<HTMLButtonElement>('.service-row')!.click()
  await nextTick()
  expect(fees.querySelector('.detail')?.textContent).toContain('1 次调用')
  vi.mocked(readUsage).mockResolvedValueOnce([asr, text])
  await appendUsage(text)
  await vi.waitFor(() => expect(fees.querySelector('.total strong')?.textContent).toBe('¥0.03'))
  expect(fees.querySelector('.period[aria-pressed=true]')?.textContent).toBe('本月')
  expect(fees.querySelector('.service-row[aria-expanded=true]')?.textContent).toContain('语音转写')
  expect(fees.querySelector('.detail')?.textContent).toContain('1 次调用')
  expect(fees.querySelectorAll('.service-row')).toHaveLength(2)
  expect(invoke).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledWith('usage_append', { line: JSON.stringify(text) }, undefined)
  expect(collectionFacts).toHaveBeenCalledOnce()
  expect(saveConfig).not.toHaveBeenCalled()
})

it('记账失败不刷新，跨月连续入账只重读一次，本月不计上月的费用', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date('2026-04-30T15:59:59Z'))
  const previous = { time: new Date().toISOString(), service: 'text' as const, keyId: 'demo', model: 'demo', cost: 1 }
  const { fees, appendUsage, invoke } = await openMonthlyFees(previous)
  const total = () => fees.querySelector('.total strong')?.textContent
  expect(total()).toBe('¥1.00')
  invoke.mockRejectedValueOnce(new Error('写入失败'))
  await expect(appendUsage(previous)).rejects.toThrow('写入失败')
  await vi.advanceTimersByTimeAsync(1000)
  expect(readUsage).toHaveBeenCalledOnce()
  const current = { ...previous, time: new Date().toISOString(), cost: 0.02 }
  vi.mocked(readUsage).mockResolvedValueOnce([previous, current, current])
  await Promise.all([appendUsage(current), appendUsage(current)])
  await vi.advanceTimersByTimeAsync(500)
  expect(readUsage).toHaveBeenCalledTimes(2)
  expect(total()).toBe('¥0.04')
})

it('总费用不足一元时，费用条仍按占比铺满', async () => {
  const base = { time: '2026-02-01T00:00:00Z', keyId: 'demo', model: 'demo' }
  vi.mocked(readUsage).mockResolvedValueOnce([
    { ...base, service: 'text', cost: 0.02 },
    { ...base, service: 'vision', cost: 0.03 },
  ])
  const { root } = await mount()
  root.querySelector<HTMLButtonElement>('[data-fees]')!.click()
  await nextTick()
  const [a, b] = [...root.querySelectorAll<HTMLElement>('.fees .bar button')].map((el) => Number(el.style.flexGrow))
  expect(a + b).toBeGreaterThanOrEqual(1)
  expect(a / b).toBeCloseTo(2 / 3)
})

it('默认累计，只定位到缺价模型，跳过可选缓存价和已填的零元输入价', async () => {
  const c = defaultConfig()
  vi.mocked(readUsage).mockResolvedValueOnce([
    {
      time: '2024-06-01T00:00:00Z',
      service: 'text',
      keyId: await keyId('demo'),
      model: c.services.text.model,
      cost: null,
    },
  ])
  const { root } = await mount(0, (cfg) => {
    cfg.services.text.apiKey = 'demo'
  })
  root.querySelector<HTMLButtonElement>('[data-card="stats"] [data-fees]')?.click()
  await vi.waitFor(() =>
    expect(root.querySelector('[data-card="stats"]')?.textContent).toContain(c.services.text.model),
  )
  expect(root.querySelector('[data-card="stats"] [aria-pressed=true].period')?.textContent).toBe('累计')
  root.querySelector<HTMLButtonElement>('[data-fill]')?.click()
  await nextTick()
  expect(document.activeElement?.getAttribute('data-price')).toBe('output')
  expect(testService).not.toHaveBeenCalled()
  expect(saveConfig).not.toHaveBeenCalled()
})

it.each([0, 1, 2])('服务%s重新输入同一密钥不提示待保存，真正修改及恢复按最终值判断', async (index) => {
  const keys = ['isolated-text-key', 'isolated-vision-key', 'isolated-asr-key']
  const view = await mount(undefined, (config) => {
    config.services.text.apiKey = keys[0]
    config.services.vision.apiKey = keys[1]
    config.services.asr.apiKey = keys[2]
  })
  const input = view.root.querySelectorAll<HTMLInputElement>('input[type="password"]')[index]
  if (!input) throw new Error('缺少密钥输入框')
  const fill = async (value: string) => {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }
  await fill(`  ${keys[index]}  `)
  expect(view.root.querySelector('.save-bar')).toBeNull()
  expect(view.pending).not.toHaveBeenCalledWith(true)
  await fill('isolated-new-key')
  expect(view.pending).toHaveBeenLastCalledWith(true)
  await fill(keys[index])
  expect(view.pending).toHaveBeenLastCalledWith(false)
  await fill('')
  expect(view.pending).toHaveBeenLastCalledWith(false)
  await view.fill('1')
  await fill(keys[index])
  expect(view.pending).toHaveBeenLastCalledWith(true)
  expect(saveConfig).not.toHaveBeenCalled()
})
it('从笔记配置只显示模型服务，验证失败不返回，保存成功后才回笔记', async () => {
  const back = vi.fn()
  const { root, vm, saved } = await mount(undefined, undefined, undefined, back)
  await vm.showServices(['text'])
  expect([...root.querySelectorAll<HTMLElement>('[data-card]')].map((el) => el.dataset.card)).toEqual(['services'])
  expect(root.textContent).toContain('返回笔记')
  const key = '[data-service=text] input[data-field=key]'
  await enter(root, key, 'sample')
  vi.mocked(testService).mockRejectedValueOnce(new AppError('auth', '验证失败'))
  const save = () => root.querySelector<HTMLButtonElement>('.save-bar .primary')!.click()
  save()
  await vi.waitFor(() => expect(root.textContent).toContain('原设置仍生效'))
  expect(testService).toHaveBeenCalledOnce()
  expect(back).not.toHaveBeenCalled()
  expect(saved).not.toHaveBeenCalled()
  await enter(root, key, 'sample-updated')
  save()
  await vi.waitFor(() => expect(back).toHaveBeenCalledOnce())
  expect(saved).toHaveBeenCalledOnce()
})

it('从新增页定位首个缺少的服务，提示下一项，标题可收起且保留输入', async () => {
  const { root, vm } = await mount()
  await vm.showServices(['asr', 'text'])
  const card = root.querySelector<HTMLElement>('[data-card=services]')!
  const key = card.querySelector<HTMLInputElement>('[data-service=asr] input[type=password]')!
  expect(document.activeElement).toBe(key)
  expect(card.textContent).toContain('还需配置文字整理')
  key.value = 'sample'
  key.dispatchEvent(new Event('input', { bubbles: true }))
  card.querySelector<HTMLButtonElement>('.next-service')!.click()
  await nextTick()
  expect(document.activeElement).toBe(card.querySelector('[data-service=text] input[type=password]'))
  expect(card.querySelector('.next-service')).toBeNull()
  card.querySelector<HTMLButtonElement>('.title-text')!.click()
  await nextTick()
  expect(card.classList.contains('open')).toBe(false)
  expect(key.value).toBe('sample')
  expect(testService).not.toHaveBeenCalled()
})
it('连接测试与保存状态分开，修改为自定义地址后不显示申请入口', async () => {
  const { root, vm } = await mount()
  const service = root.querySelector<HTMLElement>('.service')!
  const key = service.querySelector<HTMLInputElement>('input[type=password]')!
  const status = () => service.querySelector('.service-head')!.textContent
  expect(status()).toContain('未配置')
  expect(service.querySelector('a')?.href).toBe('https://platform.deepseek.com/api_keys')
  key.value = 'isolated-test'
  key.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  vi.mocked(testService).mockResolvedValueOnce()
  service.querySelector<HTMLButtonElement>('.row button')!.click()
  await vi.waitFor(() => expect(service.textContent).toContain('连接成功'))
  expect(status()).toContain('待保存')
  expect(key.placeholder).not.toContain('已保存')
  expect(saveConfig).not.toHaveBeenCalled()
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('保存失败'))
  expect(await vm.save()).toBe(false)
  expect(status()).toContain('待保存')
  expect(await vm.save()).toBe(true)
  expect(status()).toContain('已保存')
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.vision.apiKey).toBe('')
  await choose(root, '文字整理服务商', '自定义')
  const address = service.querySelector<HTMLInputElement>('[data-field=address]')!
  address.value = 'https://example.org/v1'
  address.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(service.querySelector('a')).toBeNull()
  expect(status()).toContain('未配置')
  expect(service.querySelector<HTMLInputElement>('[data-field=key]')!.value).toBe('')
  await enter(service, '[data-field=model]', 'custom')
  await enter(service, '[data-field=key]', 'custom-user')
  expect(status()).toContain('待保存')
  expect(service.textContent).not.toContain('连接成功')
})
it('从领域列表移除缺失目录时显示删除色且只修改设置', async () => {
  const view = await mount(undefined, (config) => {
    config.domains[0].missing = true
  })
  const remove = [...view.root.querySelectorAll('button')].find((button) => button.textContent === '从领域列表移除')!
  expect(remove.classList.contains('danger')).toBe(true)
  remove.click()
  await vi.waitFor(() => expect(view.saved).toHaveBeenCalled())
  expect(view.root.textContent).not.toContain('文件夹已不存在')
  expect(deleteDomain).not.toHaveBeenCalled()
})

async function deleteFirstDomain(root: HTMLElement, existed = true) {
  vi.mocked(countDomainNotes).mockResolvedValue({
    notes: existed ? 1 : 0,
    otherFiles: 0,
    revision: existed ? 'revision-1' : '',
  })
  vi.mocked(deleteDomain).mockResolvedValue({
    notes: existed ? 1 : 0,
    images: existed ? ['附件/a.png'] : [],
    existed,
    recycleIds: existed ? ['folder-1', 'image-1'] : null,
  })
  const button = root.querySelector<HTMLButtonElement>('[aria-label="删除领域 为人处世"]')
  if (!button) throw new Error('缺少领域删除入口')
  button.click()
  for (let i = 0; i < 4; i++) await nextTick()
  const confirm = document.querySelector<HTMLButtonElement>('.dialog button.danger')
  if (!confirm) throw new Error('缺少删除确认')
  confirm.click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}
it('连接失败保持短提示，原文通过复制按钮提供，不再展开详细信息', async () => {
  const { root } = await mount(undefined, (config) => {
    config.services.text.apiKey = 'isolated-key'
  })
  vi.mocked(testService).mockRejectedValueOnce(
    new AppError('network', '连接失败，请检查网络及接口地址。', 'TypeError: Failed to fetch'),
  )
  const test = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.trim() === '测试连接',
  )
  if (!test) throw new Error('没有测试连接按钮')
  test.click()
  for (let i = 0; i < 5; i++) await nextTick()
  expect(root.textContent).toContain('连接失败，请检查网络及接口地址。')
  expect(root.textContent).not.toContain('TypeError: Failed to fetch')
  expect(root.querySelector('details')).toBeNull()
  const copy = [...root.querySelectorAll('button')].find((button) => button.textContent === '复制错误信息')
  if (!copy) throw new Error('缺少复制错误入口')
  const writeText = vi.mocked(writeClipboard).mockResolvedValueOnce(undefined)
  copy.click()
  for (let i = 0; i < 6; i++) await nextTick()
  expect(writeText).toHaveBeenCalledExactlyOnceWith('TypeError: Failed to fetch')
  expect(toast).toHaveBeenCalledWith('已复制，反馈问题时可以粘贴给作者。')
})
it('设置页卸载后关闭监听才返回，也立即解除，不留下隐藏页询问', async () => {
  let finish: ((release: Awaited<ReturnType<typeof guardClose>>) => void) | undefined
  const release = vi.fn()
  vi.mocked(guardClose).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await mount()
  app.unmount()
  if (!finish) throw new Error('关闭监听未登记')
  finish(release)
  await nextTick()
  expect(release).toHaveBeenCalledTimes(1)
})
it.each([
  ['都存好', true, true],
  ['设置没存成', false, true],
  ['新增页的草稿没存成', true, false],
])('保存并关闭：%s时，全部存好才关闭软件', async (_name, settingsSaved, draftSaved) => {
  const beforeClose = vi.fn().mockResolvedValue(draftSaved)
  const { root, fill } = await mount(2, undefined, beforeClose)
  await fill('3')
  vi.mocked(guardClose).mock.lastCall![1]()
  await nextTick()
  if (!settingsSaved) vi.mocked(saveConfig).mockRejectedValueOnce(new Error('写入失败'))
  root.querySelector<HTMLButtonElement>('[role=alertdialog] button.primary')!.click()
  if (settingsSaved && draftSaved) return vi.waitFor(() => expect(destroyWindow).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog]')).toBeNull())
  expect(saveConfig).toHaveBeenCalledOnce()
  expect(beforeClose).toHaveBeenCalledTimes(settingsSaved ? 1 : 0)
  expect(destroyWindow).not.toHaveBeenCalled()
})
it('隐私说明区分本地收藏和 AI 整理，列出发送范围、路径处理和密钥去向', async () => {
  const { root } = await mount()
  expect([...root.querySelectorAll('.privacy li')].map((li) => li.textContent)).toEqual([
    '本地收藏不会把素材发送给 AI 服务商。',
    '整理时按需发送文字、音频、压缩图片或视频截图，以及文件名、分享文字、本次要求、领域和标签名称。',
    '不会附带其他笔记的正文、收藏时的想法、文件路径、文件夹结构或设备信息。',
    '发送前，文字中识别出的本机路径会替换为 local-file 或编号。图片和录音中的隐私信息请自行检查。',
    '软件没有自己的服务器，不收集任何使用数据。',
    '密钥只保存在本机的 Windows 凭据管理器里。',
  ])
})

it('选择收藏库时文件选择器失败会提示，取消选择无提示', async () => {
  const { root } = await mount()
  app.config.errorHandler = vi.fn()
  vi.mocked(pickFolder).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('picker'))
  const choose = [...root.querySelectorAll('button')].find((button) => button.textContent === '选择文件夹')!
  choose.click()
  await nextTick()
  expect(toast).not.toHaveBeenCalled()
  choose.click()
  await nextTick()
  await nextTick()
  expect(toast).toHaveBeenCalledWith('无法打开文件夹选择窗口，请重试。', { kind: 'error' })
})

it('切换到已有收藏库时，重建领域后保存，不沿用旧库领域', async () => {
  const { root, vm, saved } = await mount()
  vi.mocked(pickFolder).mockResolvedValueOnce('C:\\test\\已有库')
  vi.mocked(inspectCollection).mockImplementationOnce(async (config) => ({
    config: { ...config, domains: [{ id: 1, name: '设计UI' }, ...config.domains] },
    hasNotes: true,
  }))
  const choose = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '选择文件夹')
  if (!choose) throw new Error('缺少选择文件夹按钮')
  choose.click()
  for (let i = 0; i < 6; i++) await nextTick()
  expect(await vm.save()).toBe(true)
  expect(inspectCollection).toHaveBeenCalledWith(
    expect.objectContaining({
      vaultPath: 'C:\\test\\已有库',
      domains: [{ id: 99, name: '其他' }],
    }),
  )
  expect(saved.mock.lastCall?.[0].domains.map((d: { name: string }) => d.name)).toEqual(['设计UI', '其他'])
  expect(root.querySelector('[aria-label="删除领域 设计UI"]')).not.toBeNull()
  expect(root.querySelector('[aria-label="删除领域 为人处世"]')).toBeNull()
})
it('切换到空收藏库后只有其他，同一收藏库保存设置则保留自建领域', async () => {
  const { root, vm, saved } = await mount(undefined, (config) => {
    config.vaultPath = 'C:\\test\\旧库'
  })
  expect(await vm.save()).toBe(true)
  expect(inspectCollection).not.toHaveBeenCalled()
  expect(saved.mock.lastCall?.[0].domains.map((d: { name: string }) => d.name)).toEqual(['为人处世', '其他'])
  vi.mocked(pickFolder).mockResolvedValueOnce('C:\\test\\空库')
  const choose = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '选择文件夹')
  if (!choose) throw new Error('缺少选择文件夹按钮')
  choose.click()
  for (let i = 0; i < 6; i++) await nextTick()
  expect(await vm.save()).toBe(true)
  expect(saved.mock.lastCall?.[0].domains).toEqual([{ id: 99, name: '其他' }])
  expect(root.querySelector('[aria-label="删除领域 为人处世"]')).toBeNull()
})

it('所选文件夹存不了笔记时当场说明，不切换收藏库', async () => {
  const { root } = await mount()
  vi.mocked(pickFolder).mockResolvedValueOnce('/Volumes/只读盘')
  vi.mocked(canSaveIn).mockResolvedValueOnce(false)
  const choose = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '选择文件夹')
  choose?.click()
  for (let i = 0; i < 6; i++) await nextTick()
  expect(root.textContent).toContain('此位置无法保存笔记，请选择其他文件夹。')
  expect(root.textContent).not.toContain('/Volumes/只读盘')
})

it('新收藏库读取失败时，不保存新配置或清除旧领域', async () => {
  const { root, vm, saved } = await mount()
  vi.mocked(pickFolder).mockResolvedValueOnce('C:\\test\\不可读库')
  vi.mocked(inspectCollection).mockRejectedValueOnce(new Error('模拟目录读取失败'))
  const choose = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '选择文件夹')
  if (!choose) throw new Error('缺少选择文件夹按钮')
  choose.click()
  for (let i = 0; i < 6; i++) await nextTick()
  expect(await vm.save()).toBe(false)
  expect(saved).not.toHaveBeenCalled()
  expect(saveConfig).not.toHaveBeenCalled()
  expect(root.querySelector('[aria-label="删除领域 为人处世"]')).not.toBeNull()
})

it('删除领域后配置保存失败，按已保存的位置恢复文件夹，列表保留', async () => {
  const { root } = await mount(undefined, (config) => (config.vaultPath = '隔离收藏库'))
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('磁盘写入失败'))
  vi.mocked(restoreDomain).mockResolvedValue(undefined)
  await deleteFirstDomain(root)
  expect(restoreDomain).toHaveBeenCalledWith('隔离收藏库', '为人处世', ['附件/a.png'], ['folder-1', 'image-1'])
  expect(root.querySelector('[aria-label="删除领域 为人处世"]')).not.toBeNull()
  expect(root.textContent).toContain('文件夹已恢复')
})
it('确认期间领域内容发生变化，显示新的删除范围，等待再次确认', async () => {
  const { root } = await mount(undefined, (config) => (config.vaultPath = '隔离收藏库'))
  vi.mocked(countDomainNotes)
    .mockResolvedValueOnce({ notes: 1, otherFiles: 0, revision: 'first' })
    .mockResolvedValueOnce({ notes: 2, otherFiles: 1, revision: 'second' })
  vi.mocked(deleteDomain).mockRejectedValueOnce('领域里的文件有变化，请重新确认。')
  root.querySelector<HTMLButtonElement>('[aria-label="删除领域 为人处世"]')?.click()
  await vi.waitFor(() => expect(root.querySelector('.dialog')?.textContent).toContain('1 篇笔记'))
  root.querySelector<HTMLButtonElement>('.dialog button.danger')?.click()
  await vi.waitFor(() => expect(root.querySelector('.dialog')?.textContent).toContain('2 篇笔记和 1 个其他文件'))
  expect(deleteDomain).toHaveBeenCalledExactlyOnceWith('隔离收藏库', '为人处世', 'first')
  expect(saveConfig).not.toHaveBeenCalled()
  expect(root.querySelector('[aria-label="删除领域 为人处世"]')).not.toBeNull()
})
it('配置和恢复都失败时，明确提示从回收站恢复，不能显示删除成功', async () => {
  const { root } = await mount(undefined, (config) => (config.vaultPath = '隔离收藏库'))
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('保存失败'))
  vi.mocked(restoreDomain).mockRejectedValueOnce(new Error('恢复失败'))
  await deleteFirstDomain(root)
  expect(root.textContent).toContain('回收站')
  expect(root.textContent).toContain('恢复失败')
  expect(toast).not.toHaveBeenCalled()
})
it('原本未建文件夹的领域删除失败，不尝试还原不存在的回收站项目', async () => {
  const { root } = await mount(undefined, (config) => (config.vaultPath = '隔离收藏库'))
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('保存失败'))
  await deleteFirstDomain(root, false)
  expect(restoreDomain).not.toHaveBeenCalled()
  expect(root.querySelector('[aria-label="删除领域 为人处世"]')).not.toBeNull()
})
it('撤销时文件恢复但配置写入失败，领域保留为待保存，能再次全局保存', async () => {
  const { vm, root, pending } = await mount(undefined, (config) => (config.vaultPath = '隔离收藏库'))
  vi.mocked(restoreDomain).mockResolvedValue(undefined)
  await deleteFirstDomain(root)
  const action = vi.mocked(toast).mock.lastCall?.[1]?.action
  if (!action) throw new Error('没有撤销入口')
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('撤销配置写入失败'))
  await action.run()
  await nextTick()
  expect(restoreDomain).toHaveBeenCalledWith('隔离收藏库', '为人处世', ['附件/a.png'], ['folder-1', 'image-1'])
  expect(root.textContent).toContain('文件已恢复')
  expect(root.querySelector('[aria-label="删除领域 为人处世"]')).not.toBeNull()
  expect(pending).toHaveBeenLastCalledWith(true)
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.lastCall?.[0].domains.some((d) => d.name === '为人处世')).toBe(true)
})
it('删除失败后的恢复尚未结束时，报告忙碌并阻止全局保存及窗口关闭', async () => {
  const { vm, root, busy } = await mount(undefined, (config) => (config.vaultPath = '隔离收藏库'))
  let finish = () => {}
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('保存失败'))
  vi.mocked(restoreDomain).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  await deleteFirstDomain(root)
  expect(busy).toHaveBeenLastCalledWith(true)
  expect(await vm.save()).toBe(false)
  const closeGuard = vi.mocked(guardClose).mock.lastCall?.[0]
  if (!closeGuard) throw new Error('没有关闭保护')
  expect(closeGuard()).toBe(true)
  finish()
  for (let i = 0; i < 5; i++) await nextTick()
  expect(busy).toHaveBeenLastCalledWith(false)
})
it.each(['abc', '-1', 'Infinity', '1e999'])('无原价时输入 %s 也算未保存，禁止落盘', async (raw) => {
  const { vm, pending, fill, root } = await mount()
  await fill(raw)
  expect(pending).toHaveBeenLastCalledWith(true)
  expect(await vm.save()).toBe(false)
  expect(saveConfig).not.toHaveBeenCalled()
  await nextTick()
  expect(root.textContent).toContain('大于或等于 0 的数字')
})
it('错误价格不能覆盖原价，修正后全局保存才写入', async () => {
  const { vm, fill } = await mount(2)
  await fill('错误')
  expect(await vm.save()).toBe(false)
  expect(saveConfig).not.toHaveBeenCalled()
  await fill('0')
  expect(saveConfig).not.toHaveBeenCalled()
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.calls[0][0].services.text.price?.input).toBe(0)
})
it('清空价格可保存为未填写', async () => {
  const { vm, fill } = await mount(2)
  await fill('')
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.calls[0][0].services.text.price).toBeUndefined()
})

it('关闭时保存外观，写入期间不能放弃，失败后可以重新选择', async () => {
  const { root, vm } = await mount()
  root.querySelector<HTMLElement>('[data-card=appearance]')!.click()
  await nextTick()
  root.querySelector<HTMLButtonElement>('[data-appearance=dark]')!.click()
  await nextTick()
  let fail!: (e: Error) => void
  vi.mocked(saveConfig).mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)))
  const ask = vi.mocked(guardClose).mock.lastCall![1]
  const discard = () =>
    Array.from(root.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')).find(
      (b) => b.textContent?.trim() === '放弃修改',
    )!
  ask()
  await nextTick()
  root.querySelector<HTMLButtonElement>('[role=alertdialog] button.primary')!.click()
  await nextTick()
  expect(discard().disabled).toBe(true)
  expect(vm.committing).toBe(true)
  fail(new Error('写入失败'))
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog]')).toBeNull())
  expect(vm.committing).toBe(false)
  ask()
  await nextTick()
  expect(discard().disabled).toBe(false)
  expect(destroyWindow).not.toHaveBeenCalled()
})
it('保存只确认提交快照，保存期间的新输入仍待保存且不能触发离开', async () => {
  const { vm, root, pending, saved } = await mount()
  await choose(root, '文字整理服务商', '自定义')
  const field = root.querySelector<HTMLInputElement>('input[placeholder="https://api.example.com/v1"]')
  if (!field) throw new Error('缺少接口地址输入框')
  let finish = () => {}
  let payload = ''
  vi.mocked(saveConfig).mockImplementationOnce(async (config) => {
    payload = JSON.stringify(config)
    await new Promise<void>((resolve) => (finish = resolve))
  })
  field.value = 'https://example.invalid/a'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  const saving = vm.save()
  field.value = 'https://example.invalid/b'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(await vm.save()).toBe(false)
  expect(saveConfig).toHaveBeenCalledTimes(1)
  finish()
  expect(await saving).toBe(false)
  await nextTick()
  expect(JSON.parse(payload).services.text.baseUrl).toBe('https://example.invalid/a')
  expect(saved.mock.calls[0][0].services.text.baseUrl).toBe('https://example.invalid/a')
  expect(pending).toHaveBeenLastCalledWith(true)
  expect(root.textContent).toContain('修改尚未保存')
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.calls[1][0].services.text.baseUrl).toBe('https://example.invalid/b')
})

it('保存自定义指令和字体，并可将单项指令恢复到软件默认值', async () => {
  const { root, vm, saved } = await mount(undefined, (config) => {
    config.promptOverrides = { 要点提炼: '原有的自定义指令' }
  })
  const click = async (scope: ParentNode, text: string) => {
    const button = [...scope.querySelectorAll('button')].find((item) => item.textContent?.trim().startsWith(text))
    if (!button) throw new Error('缺少按钮 ' + text)
    button.click()
    await nextTick()
  }
  root.querySelector<HTMLElement>('[data-card=prompts]')!.click()
  await nextTick()
  await click(root.querySelector('[data-card=prompts]')!, '要点提炼')
  const prompt = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="整理指令"]')!
  expect(prompt.readOnly).toBe(false)
  prompt.value = '保留定义和使用步骤。'
  prompt.dispatchEvent(new Event('input', { bubbles: true }))
  await click(root.querySelector('.prompt-editor')!, '完成')
  root.querySelector<HTMLElement>('[data-card=appearance]')!.click()
  await nextTick()
  await click(root.querySelector('[data-card=appearance]')!, '界面字体')
  const font = root.querySelector<HTMLInputElement>('[aria-label=搜索字体]')!
  font.value = '苹方'
  font.dispatchEvent(new Event('input', { bubbles: true }))
  await click(font.closest('[role=alertdialog]')!, 'PingFang SC')
  await click(font.closest('[role=alertdialog]')!, '完成')
  expect(await vm.save()).toBe(true)
  expect(saved.mock.lastCall?.[0]).toMatchObject({
    interfaceFont: 'PingFang SC',
    promptFiles: [{ name: '自定义指令', mode: '要点提炼', text: '保留定义和使用步骤。' }],
  })
  root.querySelector<HTMLElement>('[data-card=prompts]')!.click()
  await nextTick()
  await click(root.querySelector('[data-card=prompts]')!, '要点提炼')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true })
  root.querySelector<HTMLButtonElement>('[role=combobox][aria-label=指令来源]')!.click()
  await nextTick()
  const defaultOption = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (option) => option.textContent?.trim() === '系统默认',
  )
  if (!defaultOption) throw new Error('缺少系统默认指令选项')
  defaultOption.click()
  await nextTick()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  const restored = root.querySelector<HTMLTextAreaElement>('textarea[aria-label=整理指令]')!
  expect(restored.readOnly).toBe(true)
  expect(restored.value).toContain('整理方式：要点提炼')
  expect(restored.value).toContain('本机默认指令。')
  expect(restored.value).not.toContain('只返回一个 JSON 对象')
  await click(root.querySelector('.prompt-editor')!, '完成')
  expect(await vm.save()).toBe(true)
  const stored = saved.mock.lastCall?.[0]
  expect(stored.promptOverrides).toBeUndefined()
  expect(stored.promptFiles[0].text).toBe('保留定义和使用步骤。')
  expect(resolvePrompts(DEFAULT_PROMPTS, stored).要点提炼).toBe(DEFAULT_PROMPTS.要点提炼)
})

it('四行显示所选指令，基于当前指令新建后独立编辑，保留原文和空白新建入口', async () => {
  const { root, vm, saved } = await mount(undefined, (config) => {
    config.promptFiles = [{ id: 'one', mode: '要点提炼', name: '会议记录', text: '请按日期整理。' }]
    config.promptFileSelections = { 要点提炼: 'one' }
  })
  const card = root.querySelector<HTMLElement>('[data-card=prompts]')!
  card.click()
  await nextTick()
  const values = () => [...card.querySelectorAll('.entry-value')].map((el) => el.textContent)
  expect(values()).toEqual(['会议记录', '系统默认', '系统默认', '系统默认'])
  const click = async (scope: ParentNode, label: string) => {
    ;[...scope.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click()
    await nextTick()
  }
  card.querySelector<HTMLButtonElement>('.settings-entry')!.click()
  await nextTick()
  await click(root, '新建指令')
  const dialog = Array.from(root.querySelectorAll('[role=alertdialog]')).at(-1)!
  const name = dialog.querySelector('input')!
  const body = dialog.querySelector('textarea')!
  expect(body.value).toBe('')
  await click(dialog, '基于当前指令创建')
  expect(body.value).toBe('请按日期整理。')
  name.value = '每周小结'
  body.value += '列出负责人。'
  for (const field of [name, body]) field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect([...dialog.querySelectorAll('button:enabled')].some((b) => b.textContent === '基于当前指令创建')).toBe(false)
  await click(dialog, '完成')
  await click(root.querySelector('.prompt-editor')!, '完成')
  expect(values()[0]).toBe('每周小结')
  expect(await vm.save()).toBe(true)
  const config = saved.mock.lastCall?.[0] as Config
  expect(config.promptFiles?.map((file) => file.text)).toEqual(['请按日期整理。', '请按日期整理。列出负责人。'])
  expect(resolvePrompts(DEFAULT_PROMPTS, config).要点提炼).toBe('请按日期整理。列出负责人。')
})

it('直接新建指令后可以撤销，再新建并保存为当前模式的指令', async () => {
  const { root, vm, pending, saved } = await mount(undefined, (config) => {
    config.promptFiles = [{ id: 'existing', mode: '要点提炼', name: '原有指令', text: '原正文' }]
    config.promptOverrides = { 要点提炼: '原正文' }
  })
  const click = async (scope: ParentNode, label: string) => {
    const button = [...scope.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)
    expect(button).toBeDefined()
    button!.click()
    await nextTick()
  }
  const create = async () => {
    vm.openPromptEditor('要点提炼')
    await nextTick()
    const existing = root.querySelector<HTMLTextAreaElement>('[aria-label=整理指令]')!
    expect(existing.value).toBe('原正文')
    existing.value = '修改后的原正文'
    existing.dispatchEvent(new Event('input', { bubbles: true }))
    await click(root, '新建指令')
    const dialogs = root.querySelectorAll('[role=alertdialog]')
    const dialog = dialogs[dialogs.length - 1]
    const name = dialog.querySelector('input')!
    const text = dialog.querySelector('textarea')!
    name.value = '我的指令'
    text.value = '## 先列出步骤'
    for (const field of [name, text]) field.dispatchEvent(new Event('input', { bubbles: true }))
    await click(dialog, '完成')
    expect(root.querySelector('[aria-label=指令来源]')?.textContent).toContain('我的指令')
    await click(root.querySelector('.prompt-editor')!, '完成')
  }
  await create()
  await click(root.querySelector('.save-bar')!, '撤销')
  expect(pending).toHaveBeenLastCalledWith(false)
  await create()
  expect(await vm.save()).toBe(true)
  const config = saved.mock.lastCall?.[0] as Config
  expect(config.promptFiles).toMatchObject([
    { id: 'existing', text: '修改后的原正文' },
    { name: '我的指令', mode: '要点提炼', text: '## 先列出步骤' },
  ])
  expect(config.promptFileSelections?.要点提炼).toBe(config.promptFiles?.[1].id)
  expect(config.promptOverrides).toBeUndefined()
  expect(resolvePrompts(DEFAULT_PROMPTS, config).要点提炼).toBe('## 先列出步骤')
})

it('撤销整批设置后，旧的删除撤销不能重新加入指令', async () => {
  const { root, vm, pending } = await mount()
  const click = async (scope: ParentNode, label: string) => {
    const button = [...scope.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!
    button.click()
    await nextTick()
  }
  vm.openPromptEditor('要点提炼')
  await nextTick()
  await click(root, '新建指令')
  const form = Array.from(root.querySelectorAll('[role=alertdialog]')).at(-1)!
  const name = form.querySelector('input')!
  const text = form.querySelector('textarea')!
  name.value = '测试指令'
  text.value = '测试正文'
  for (const field of [name, text]) field.dispatchEvent(new Event('input', { bubbles: true }))
  await click(form, '完成')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true })
  root.querySelector<HTMLButtonElement>('[aria-label=指令来源]')!.click()
  await nextTick()
  document.querySelector<HTMLButtonElement>('[aria-label=删除指令]')!.click()
  await nextTick()
  const dialogs = root.querySelectorAll('[role=alertdialog]')
  await click(dialogs[dialogs.length - 1], '删除')
  const undo = vi.mocked(toast).mock.lastCall?.[1]?.action?.run
  expect(undo).toBeDefined()
  await click(root.querySelector('.prompt-editor')!, '完成')
  await click(root.querySelector('.save-bar')!, '撤销')
  undo!()
  await nextTick()
  expect(pending).toHaveBeenLastCalledWith(false)
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

it('旧配置里保存的默认正文显示为系统默认', async () => {
  const { root, vm } = await mount(undefined, (config) => {
    config.promptOverrides = { 要点提炼: editablePromptText('要点提炼', DEFAULT_PROMPTS.要点提炼) }
  })
  vm.openPromptEditor('要点提炼')
  await nextTick()
  expect(root.querySelector('[aria-label=指令来源]')?.textContent).toContain('系统默认')
  expect(root.querySelector<HTMLTextAreaElement>('[aria-label=整理指令]')?.readOnly).toBe(true)
})

it.each([undefined, 'Arial'])('撤销字体修改后恢复已保存的字体 %s', async (original) => {
  const { root, pending } = await mount(undefined, (config) => {
    if (original) config.interfaceFont = original
  })
  root.querySelector<HTMLElement>('[data-card=appearance]')!.click()
  await nextTick()
  root.querySelector<HTMLButtonElement>('[data-card=appearance] .settings-entry')!.click()
  await nextTick()
  const font = root.querySelector<HTMLInputElement>('[aria-label=搜索字体]')!
  font.value = '苹方'
  font.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  const clickButton = (scope: ParentNode, label: string) =>
    [...scope.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click()
  clickButton(font.closest('[role=alertdialog]')!, 'PingFang SC')
  clickButton(font.closest('[role=alertdialog]')!, '完成')
  await nextTick()
  expect(pending).toHaveBeenLastCalledWith(true)
  clickButton(root.querySelector('.save-bar')!, '撤销')
  await nextTick()
  expect(pending).toHaveBeenLastCalledWith(false)
  expect(root.querySelector('[data-card=appearance] .entry-value')?.textContent).toBe(original ?? '思源黑体（默认）')
})

it('正文标注可预览、取消和撤销，保存样式时保留旧颜色', async () => {
  // 弹窗捕获点击后，Vue 会忽略时间戳不晚于按钮绑定时间的事件。给连续操作各自的时间。
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => ++now)
  onTestFinished(() => clock.mockRestore())
  const { root, vm } = await mount(undefined, (config) => {
    config.highlightColor = 'blue'
    config.annotationColor = '#bb5577'
  })
  const card = root.querySelector<HTMLElement>('[data-card=appearance]')!
  expect(card.textContent).toContain('界面字体')
  expect(card.textContent).toContain('正文标注')
  expect(card.textContent).toContain('高亮底色')
  expect(card.querySelector('.annotation-swatch')?.getAttribute('style')).toContain('#bb5577')
  card.click()
  await nextTick()
  expect(card.textContent).not.toContain('标注颜色')
  const click = async (scope: ParentNode, label: string) => {
    const button = [...scope.querySelectorAll('button')].find((item) => item.textContent?.includes(label))
    if (!button) throw new Error(`缺少按钮：${label}`)
    button.click()
    await nextTick()
  }
  const choose = async () => {
    await click(card, '正文标注')
    const dialog = root.querySelector('[role=alertdialog]')!
    expect(dialog.textContent).toContain('标注预览')
    expect(dialog.querySelectorAll('mark')).toHaveLength(1)
    expect(dialog.querySelector('input[type=color]')).toBeNull()
    await click(dialog, '自选颜色')
    const color = dialog.querySelector<HTMLInputElement>('input[aria-label=颜色代码]')!
    color.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await nextTick()
    expect(dialog.isConnected).toBe(true)
    expect(dialog.querySelector('[aria-label=颜色代码]')).toBeNull()
    await click(dialog, '自选颜色')
    const reopened = dialog.querySelector<HTMLInputElement>('input[aria-label=颜色代码]')!
    expect(reopened.value).toBe('#bb5577')
    reopened.value = '#xyz'
    reopened.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(dialog.querySelector<HTMLButtonElement>('button.primary')?.disabled).toBe(true)
    reopened.value = '#367e62'
    reopened.dispatchEvent(new Event('input', { bubbles: true }))
    const styleSelect = dialog.querySelector<HTMLButtonElement>('[role=combobox][aria-label=标注样式]')
    expect(styleSelect).not.toBeNull()
    expect(dialog.textContent).toContain('标注颜色')
    const previous = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    try {
      styleSelect?.click()
      await nextTick()
      const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
        (item) => item.textContent?.trim() === '波浪线',
      )
      expect(option).toBeDefined()
      option?.click()
      await nextTick()
    } finally {
      if (previous) Object.defineProperty(Element.prototype, 'scrollIntoView', previous)
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
    expect(dialog.querySelector('.annotation-sample')?.getAttribute('style')).toContain('#367e62')
    expect(card.textContent).toContain('高亮底色')
    return dialog
  }
  await click(await choose(), '取消')
  expect(root.querySelector('.save-bar')).toBeNull()
  await click(await choose(), '完成')
  expect(card.textContent).toContain('波浪线')
  await click(root.querySelector('.save-bar')!, '撤销')
  expect(card.textContent).toContain('高亮底色')
  expect(saveConfig).not.toHaveBeenCalled()
  await click(await choose(), '完成')
  expect(await vm.save()).toBe(true)
  expect(saveConfig).toHaveBeenCalledWith(
    expect.objectContaining({
      annotationStyle: 'wavy',
      highlightColor: 'blue',
      annotationColor: '#367e62',
    }),
  )
})

it.each([false, true])('标注颜色可以恢复默认（当前颜色与默认相同：%s）', async (sameColor) => {
  // Vue 在弹窗捕获点击后，会忽略与按钮绑定时间同毫秒的事件。让每次点击都晚于上次渲染。
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  onTestFinished(() => clock.mockRestore())
  const defaultColor = annotationBaseColor(defaultConfig())
  const { root, vm } = await mount(undefined, (config) => {
    config.annotationColor = sameColor ? defaultColor : '#bb5577'
  })
  const card = root.querySelector<HTMLElement>('[data-card=appearance]')!
  card.click()
  await nextTick()
  const click = async (label: string) => {
    const button = [...root.querySelectorAll('button')].find((item) => item.textContent?.trim().startsWith(label))
    if (!button) throw new Error(`缺少按钮：${label}`)
    clock.mockReturnValue(Date.now() + 1)
    button.click()
    await nextTick()
  }
  await click('正文标注')
  await click('自选颜色')
  const input = root.querySelector<HTMLInputElement>('input[aria-label=颜色代码]')!
  input.value = '#xyz'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(root.querySelector<HTMLButtonElement>('[role=alertdialog] .primary')?.disabled).toBe(true)
  await click('恢复默认')
  expect(input.value).toBe(defaultColor)
  expect(root.querySelector<HTMLButtonElement>('[role=alertdialog] .primary')?.disabled).toBe(false)
  expect(root.querySelector('.annotation-sample')?.getAttribute('style') ?? '').not.toContain('#bb5577')
  await click('完成')
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.calls.at(-1)?.[0].annotationColor).toBeUndefined()
})

it('领域改名失败保留旧配置，成功后才更新名称', async () => {
  const { root, saved } = await mount(undefined, (config) => (config.vaultPath = '隔离收藏库'))
  const click = async (scope: ParentNode, label: string) => {
    ;[...scope.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click()
    await nextTick()
    await nextTick()
  }
  await click(root, '为人处世')
  const field = root.querySelector<HTMLInputElement>('.domains input')!
  // 点了领域名就能直接打字
  expect(document.activeElement).toBe(field)
  field.value = '读书笔记'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  vi.mocked(renameDomain).mockRejectedValueOnce(new Error('目标已存在'))
  await click(root.querySelector('.domains')!, '确定')
  expect(root.textContent).toContain('目标已存在')
  expect(saved).not.toHaveBeenCalled()
  await click(root.querySelector('.domains')!, '确定')
  expect(renameDomain).toHaveBeenLastCalledWith(
    '隔离收藏库',
    '为人处世',
    '读书笔记',
    expect.objectContaining({ domains: expect.arrayContaining([{ id: 1, name: '读书笔记' }]) }),
  )
  expect(root.querySelector('[aria-label="删除领域 读书笔记"]')).not.toBeNull()
  expect(saved).toHaveBeenCalledTimes(1)
})

it('删除导入字体可撤销', async () => {
  const { root, vm } = await mount(undefined, (config) => {
    config.interfaceFont = 'ctmd-font-saved'
    config.importedFonts = [{ family: 'ctmd-font-saved', name: '已导入.ttf', fileId: 'a'.repeat(64) }]
  })
  const click = async (scope: ParentNode, label: string) => {
    ;[...scope.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click()
    await nextTick()
  }
  root.querySelector<HTMLElement>('[data-card=appearance]')!.click()
  await nextTick()
  await click(root.querySelector('[data-card=appearance]')!, '界面字体已导入.ttf')
  root.querySelector<HTMLButtonElement>('[aria-label="删除字体 已导入.ttf"]')!.click()
  await nextTick()
  await click(root, '完成')
  await click(root.querySelector('.save-bar')!, '撤销')
  expect(root.querySelector('[data-card=appearance] .entry-value')?.textContent).toBe('已导入.ttf')
  expect(await vm.save()).toBe(true)
  expect(saveConfig).toHaveBeenLastCalledWith(
    expect.objectContaining({
      interfaceFont: 'ctmd-font-saved',
      importedFonts: [{ family: 'ctmd-font-saved', name: '已导入.ttf', fileId: 'a'.repeat(64) }],
    }),
  )
})

it('修改接口时立即取消旧连接测试，迟到的成功不影响新设置', async () => {
  const { root } = await mount(undefined, (c) => {
    c.services.text.apiKey = 'isolated-key'
    c.services.text.baseUrl = 'https://example.com/v1'
  })
  let finish!: () => void
  vi.mocked(testService).mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)))
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === '测试连接')
  if (!button) throw new Error('未找到连接测试')
  button.click()
  const signal = vi.mocked(testService).mock.calls.at(-1)?.[3]
  const input = root.querySelector<HTMLInputElement>('input[placeholder="https://api.example.com/v1"]')!
  input.value = 'https://example.com/v2'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  finish()
  await nextTick()
  await nextTick()
  expect(signal?.aborted).toBe(true)
  expect(root.textContent).not.toContain('连接成功')
})

async function enter(root: Element, selector: string, value: string) {
  const input = root.querySelector<HTMLInputElement>(selector)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
async function choose(root: Element, label: string, option: string) {
  if (!Element.prototype.scrollIntoView) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    })
  }
  const combo = root.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!
  combo.click()
  await nextTick()
  const item = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (el) => el.textContent?.trim() === option,
  )
  if (!item) throw new Error('没有选项' + option)
  item.click()
  await nextTick()
}
it('直接保存只验证已改服务一次，失败不覆盖，暂存后重新验证并启用', async () => {
  const { root, vm } = await mount()
  await enter(root, '[data-service=text] [data-field=key]', 'sample')
  await enter(root, '[data-service=vision] [data-field=key]', 'other')
  vi.mocked(testService)
    .mockResolvedValueOnce()
    .mockRejectedValueOnce(new AppError('timeout', '连接超时，请稍后重试。'))
  expect(await vm.save()).toBe(false)
  expect(saveConfig).not.toHaveBeenCalled()
  expect(root.textContent).toContain('原设置仍生效')
  root.querySelector<HTMLButtonElement>('.stash')!.click()
  await vi.waitFor(() => expect(saveConfig).toHaveBeenCalledTimes(1))
  const temp = vi.mocked(saveConfig).mock.calls[0][0]
  expect(temp.services.text.apiKey).toBe('')
  expect(temp.pendingServices?.vision.apiKey).toBe('other')
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(testService).mock.calls.map((c) => c[0])).toEqual(['text', 'vision', 'vision'])
  expect(vi.mocked(saveConfig).mock.lastCall![0].pendingServices).toBeUndefined()
})
it('腾讯云保存时自动获取 AppID，获取失败允许手填，不发送不完整的转写请求', async () => {
  const { root, vm } = await mount()
  await choose(root, '语音转写服务商', '腾讯云')
  await enter(root, '[data-field=secretId]', 'sampleid')
  await enter(root, '[data-service=asr] [data-field=key]', 'samplekey')
  vi.mocked(getTencentAppId).mockRejectedValueOnce(new AppError('forbidden', '权限不足'))
  expect(await vm.save()).toBe(false)
  expect(testService).not.toHaveBeenCalled()
  await enter(root, '[data-field=appId]', '1250000068')
  expect(await vm.save()).toBe(true)
  expect(getTencentAppId).toHaveBeenCalledTimes(1)
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.asr).toMatchObject({
    secretId: 'sampleid',
    apiKey: 'samplekey',
    appId: '1250000068',
    model: '16k_zh',
  })
})
it.each([
  ['清空', '', true, ''],
  ['替换', 'replacement', true, 'replacement'],
  ['独立填写', '', false, 'standalone'],
] as const)('切回看图服务时检查隐藏配置的密钥来源（%s）', async (_label, next, shared, expected) => {
  const { root, vm } = await mount(undefined, (c) => {
    c.services.text.apiKey = 'previous'
    c.services.vision.apiKey = shared ? 'previous' : 'standalone'
    if (shared) c.services.vision.keySource = 'text'
  })
  await choose(root, '看图理解服务商', 'OpenAI')
  if (next) await enter(root, '[data-service=text] [data-field=key]', next)
  else root.querySelector<HTMLButtonElement>('[data-service=text] .clear-secret')!.click()
  await nextTick()
  vi.mocked(listModels).mockClear()
  await choose(root, '看图理解服务商', 'DeepSeek')
  expect(
    vi
      .mocked(listModels)
      .mock.calls.filter(([k]) => k === 'vision')
      .map(([, service]) => service.apiKey),
  ).toEqual(expected ? [expected] : [])
  expect(await vm.save()).toBe(true)
  const saved = vi.mocked(saveConfig).mock.lastCall![0].services.vision
  expect(saved.apiKey).toBe(expected)
  expect(saved.keySource).toBe(shared && next ? 'text' : undefined)
})

it('复用同一服务商的密钥，切换来源后不把新密钥带给旧服务商', async () => {
  const { root, vm } = await mount()
  await choose(root, '文字整理服务商', '通义千问')
  await choose(root, '看图理解服务商', '通义千问')
  vi.mocked(listModels).mockResolvedValueOnce(['qwen-plus']).mockResolvedValueOnce(['qwen-vl-plus'])
  await enter(root, '[data-service=text] [data-field=key]', 'example-q')
  root.querySelector<HTMLInputElement>('[data-service=text] [data-field=key]')!.dispatchEvent(new Event('blur'))
  await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1))
  root.querySelector<HTMLButtonElement>('[data-service=vision] .reuse')!.click()
  await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(2))
  expect(root.textContent).toContain('与文字整理共用')
  await choose(root, '文字整理服务商', 'OpenAI')
  await enter(root, '[data-service=text] [data-field=key]', 'example-o')
  expect(await vm.save()).toBe(true)
  const result = vi.mocked(saveConfig).mock.lastCall![0].services
  expect(result.text.apiKey).toBe('example-o')
  expect(result.vision.apiKey).toBe('example-q')
})

it('保存过程中取消不继续验证，手动测过的配置和仅改价格不重复请求', async () => {
  const { root, vm, fill } = await mount()
  await enter(root, '[data-service=text] [data-field=key]', 'test-text')
  await enter(root, '[data-service=vision] [data-field=key]', 'test-vision')
  let finish = () => {}
  vi.mocked(testService).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const saving = vm.save()
  await nextTick()
  expect(root.querySelector('.save-bar')?.textContent).toContain('正在验证文字整理（1/2）')
  expect(vm.committing).toBe(false)
  expect(await vm.save()).toBe(false)
  root.querySelector<HTMLButtonElement>('.save-bar .soft')!.click()
  expect(vi.mocked(testService).mock.calls[0][3]?.aborted).toBe(true)
  finish()
  expect(await saving).toBe(false)
  expect(testService).toHaveBeenCalledTimes(1)
  expect(saveConfig).not.toHaveBeenCalled()
  root.querySelector<HTMLButtonElement>('[data-service=text] .connection')!.click()
  await vi.waitFor(() => expect(root.textContent).toContain('连接成功'))
  expect(await vm.save()).toBe(true)
  await fill('3')
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(testService).mock.calls.map((call) => call[0])).toEqual(['text', 'text', 'vision'])
})
it('重开暂存的配置，未验证前仍用旧配置，撤销后清掉暂存', async () => {
  const { root, config } = await mount(undefined, (c) => {
    c.services.text.apiKey = 'original'
    c.pendingServices = { ...c.services, text: { ...c.services.text, apiKey: 'pending' } }
  })
  expect(config.services.text.apiKey).toBe('original')
  expect(root.textContent).toContain('验证并保存')
  root.querySelector<HTMLButtonElement>('.save-bar .soft')!.click()
  await vi.waitFor(() => expect(root.querySelector('.save-bar')).toBeNull())
  expect(testService).not.toHaveBeenCalled()
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.text.apiKey).toBe('original')
  expect(vi.mocked(saveConfig).mock.lastCall![0].pendingServices).toBeUndefined()
})
it('模型列表失败可手填，切换后迟到的旧列表不替换新输入', async () => {
  const { root } = await mount()
  let finish = (models: string[]) => {
    void models
  }
  vi.mocked(listModels)
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    .mockRejectedValueOnce(new Error('offline'))
  const input = '[data-service=text] [data-field=key]'
  await enter(root, input, 'deepseek-test')
  root.querySelector(input)!.dispatchEvent(new Event('blur'))
  await choose(root, '文字整理服务商', '通义千问')
  expect(vi.mocked(listModels).mock.calls[0][3]?.aborted).toBe(true)
  await enter(root, input, 'qwen-test')
  root.querySelector(input)!.dispatchEvent(new Event('blur'))
  await vi.waitFor(() => expect(root.textContent).toContain('可手动填写模型名'))
  await enter(root, '[data-service=text] [data-field=model]', 'new-model')
  finish(['old-model'])
  await nextTick()
  expect(root.querySelector<HTMLInputElement>('[data-service=text] [data-field=model]')!.value).toBe('new-model')
})
it('转写手动测试先确认，保存复用测试结果，改密钥重新获取 AppID', async () => {
  const { root, vm } = await mount()
  await choose(root, '语音转写服务商', '腾讯云')
  await enter(root, '[data-field=secretId]', 'sampleid')
  await enter(root, '[data-service=asr] [data-field=key]', 'samplekey')
  vi.mocked(getTencentAppId).mockResolvedValueOnce('1250000068').mockResolvedValueOnce('1250000069')
  vi.mocked(testService).mockImplementationOnce(async (_k, _s, _fetch, _signal, detect) => detect?.('word'))
  root.querySelector<HTMLButtonElement>('[data-service=asr] .connection')!.click()
  await nextTick()
  expect(getTencentAppId).not.toHaveBeenCalled()
  root.querySelector<HTMLButtonElement>('.test-notice .soft')!.click()
  await vi.waitFor(() => expect(root.textContent).toContain('已自动获取 AppID'))
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.asr.timing).toBe('word')
  await enter(root, '[data-service=asr] [data-field=key]', 'samplekey2')
  expect(await vm.save()).toBe(true)
  expect(getTencentAppId).toHaveBeenCalledTimes(2)
  expect(testService).toHaveBeenCalledTimes(2)
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.asr.appId).toBe('1250000069')
})

it('相同预设的旧地址带尾斜杠，复用后更新及清空不能遗留旧密钥', async () => {
  const { root, vm } = await mount(undefined, (c) => {
    c.services.text.baseUrl += '/'
    c.services.text.apiKey = 'previous'
  })
  root.querySelector<HTMLButtonElement>('[data-service=vision] .reuse')!.click()
  await nextTick()
  await enter(root, '[data-service=text] [data-field=key]', 'replacement')
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.vision.apiKey).toBe('replacement')
  root.querySelector<HTMLButtonElement>('[data-service=text] .clear-secret')!.click()
  await nextTick()
  expect(await vm.save()).toBe(true)
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.vision.apiKey).toBe('')
})
it('自动获取编号超时也能暂存，但不能启用未验证的密钥', async () => {
  const { root, vm } = await mount()
  await choose(root, '语音转写服务商', '腾讯云')
  await enter(root, '[data-field=secretId]', 'sampleid')
  await enter(root, '[data-service=asr] [data-field=key]', 'samplekey')
  vi.mocked(getTencentAppId).mockRejectedValueOnce(new AppError('timeout', '获取超时。'))
  expect(await vm.save()).toBe(false)
  root.querySelector<HTMLButtonElement>('.stash')!.click()
  await vi.waitFor(() => expect(saveConfig).toHaveBeenCalled())
  expect(vi.mocked(saveConfig).mock.lastCall![0].services.asr.apiKey).toBe('')
  expect(testService).not.toHaveBeenCalled()
})
it('同一密钥部分服务缺少价格时只统计次数', async () => {
  const id = await keyId('example')
  const row = { keyId: id, model: 'demo', time: new Date().toISOString(), item: 'example' }
  vi.mocked(readUsage).mockResolvedValueOnce([
    { ...row, service: 'text', cost: 1 },
    { ...row, service: 'asr', cost: null },
  ])
  const { root } = await mount(undefined, (c) => {
    c.services.text.apiKey = 'example'
  })
  await vi.waitFor(() => expect(root.querySelector('.spend')?.textContent).toBe('当前密钥已调用 2 次'))
})

it('同库外部新增领域时保留未保存的价格，保存时同时写入两项', async () => {
  const { config, vm, root, fill } = await mount(1)
  await fill('2')
  config.domains = [{ id: 3, name: '外部新增' }, ...config.domains]
  await nextTick()
  expect(root.querySelector('[aria-label="删除领域 外部新增"]')).not.toBeNull()
  expect(await vm.save()).toBe(true)
  const stored = vi.mocked(saveConfig).mock.lastCall?.[0]
  expect(stored?.domains).toEqual(config.domains)
  expect(stored?.services.text.price?.input).toBe(2)
})

it('设置页的接口地址、模型名和密钥输入框关闭自动更正与自动大写', async () => {
  const { root } = await mount()
  for (const name of ['文字整理', '看图理解', '语音转写']) await choose(root, name + '服务商', '自定义')
  const inputs = root.querySelectorAll<HTMLInputElement>(
    'input[data-field="address"], input[data-field="model"], input[data-field="key"]',
  )
  expect(inputs.length).toBeGreaterThanOrEqual(9)
  for (const input of inputs) {
    expect(input.getAttribute('spellcheck')).toBe('false')
    expect(input.getAttribute('autocorrect')).toBe('off')
    expect(input.getAttribute('autocapitalize')).toBe('off')
    expect(input.getAttribute('autocomplete')).toBe('off')
  }
})
