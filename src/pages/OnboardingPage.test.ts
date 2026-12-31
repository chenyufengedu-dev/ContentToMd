// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import OnboardingPage from './OnboardingPage.vue'
import { defaultConfig, type Config } from '../core/config'
import {
  defaultCollectionFolder,
  saveConfig,
  saveOnboarding,
  writeNote,
  pickFolder,
  inspectCollection,
  dirExists,
  listObsidianVaults,
  listSubfolders,
  ensureSubfolder,
  type OnboardingProgress,
} from '../shell/tauri'
import { testService, listModels, getTencentAppId } from '../core/services'
import { AppError } from '../core/errors'
import { toast } from '../components/useToast'

vi.mock('../shell/tauri', () => ({
  defaultCollectionFolder: vi.fn().mockResolvedValue('C:\\test\\收藏库'),
  listObsidianVaults: vi.fn().mockResolvedValue([]),
  listSubfolders: vi.fn().mockResolvedValue([]),
  pickFolder: vi.fn(),
  canSaveIn: vi.fn(async () => true),
  ensureSubfolder: vi.fn(),
  dirExists: vi.fn().mockResolvedValue(true),
  inspectCollection: vi.fn(async (config: Config) => ({ config, hasNotes: false })),
  saveConfig: vi.fn().mockResolvedValue(undefined),
  saveOnboarding: vi.fn().mockResolvedValue(undefined),
  writeNote: vi.fn().mockResolvedValue('其他/欢迎使用 ContentToMd.md'),
  noteDestination: vi.fn(async (_root: string, domain: string) => domain),
  httpFetch: vi.fn(),
  openLink: vi.fn(),
  guardClose: vi.fn().mockResolvedValue(() => {}),
}))
vi.mock('../core/services', () => ({
  testService: vi.fn().mockResolvedValue(undefined),
  listModels: vi.fn().mockResolvedValue(['qwen-plus', 'qwen-vl-plus']),
  getTencentAppId: vi.fn().mockResolvedValue('1250000072'),
}))
vi.mock('../components/useToast', () => ({ toast: vi.fn() }))
vi.mock('../components/OnboardingBrand.vue', () => ({ default: { template: '<span>品牌动画</span>' } }))

let app: App | undefined
const done = vi.fn()
let saved: OnboardingProgress[] = []
async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await nextTick()
}
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text,
  )
  if (!button) throw new Error(`没有按钮：${text}`)
  button.click()
  await settle()
}
async function mountOnboarding(progress?: OnboardingProgress) {
  app = createApp({
    render: () =>
      h(OnboardingPage, { config: defaultConfig(), progress, onDone: done, onProgress: (value) => saved.push(value) }),
  })
  app.mount('#test')
  await settle()
}
beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  saved = []
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  document.body.innerHTML = '<div id="test"></div>'
  await mountOnboarding()
})
afterEach(() => {
  app?.unmount()
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('三步引导说明可直接收藏，配置 AI 可跳过且费用由服务商收取', async () => {
  function expectStep(title: string) {
    expect(document.querySelectorAll('.progress li')).toHaveLength(3)
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain(title)
    expect(document.body.textContent).not.toMatch(/开始使用\s*\/\s*0[123]/)
  }
  expectStep('欢迎')
  expect(document.querySelector('.intro')?.textContent).toContain('直接收藏文字、图片和文档')
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  expectStep('保存位置')
  expect(document.querySelector('h1')?.textContent).toBe('笔记存在哪里')
  expect(document.body.textContent).toContain('笔记和图片会保存在这个文件夹里。')
  expect(document.body.textContent).not.toContain('收藏库文件夹')
  expect(document.querySelector('[aria-label="收藏库文件夹"]')?.textContent).toContain('收藏库')
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  expectStep('连接 AI（选填）')
  expect(document.querySelector('h1')?.textContent).toBe('连接 AI（选填）')
  expect(document.querySelector('.services .subtitle')?.textContent?.trim()).toBe(
    '跳过也能本地收藏，包括音视频。测试连接和使用 AI 时，费用由服务商收取。',
  )
  expect(document.querySelector('.finish-action')?.textContent?.trim()).toBe('暂时跳过')
  expect(testService).not.toHaveBeenCalled()
})

it('展开转写只在下方显示模型和申请入口，不滚动说明或转移焦点', async () => {
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  const content = document.querySelector<HTMLElement>('.content-scroll')!
  const panel = document.querySelector<HTMLElement>('#ai-mode-panel')!
  const toggle = document.querySelector<HTMLButtonElement>('.audio-toggle')!
  Object.defineProperty(content, 'scrollHeight', { value: 480 })
  panel.scrollTop = 12
  toggle.focus()
  for (const expanded of [true, false]) {
    toggle.click()
    await settle()
    expect(content.scrollTop).toBe(0)
    expect(panel.scrollTop).toBe(12)
    expect(document.activeElement).toBe(toggle)
    expect(document.body.textContent?.includes('SenseVoiceSmall')).toBe(expanded)
    expect(document.querySelectorAll('.services .tip-btn')).toHaveLength(expanded ? 2 : 1)
  }
})

it('申请步骤按需查看，支持键盘关闭，滚动表单时不悬在原处', async () => {
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  const tip = document.querySelector<HTMLButtonElement>('.services .tip-btn')!
  expect(document.body.textContent).not.toContain('注册')
  tip.focus()
  await settle()
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('创建并复制 API 密钥')
  tip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await vi.advanceTimersByTimeAsync(40)
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  tip.click()
  await settle()
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
  document.querySelector('#ai-mode-panel')!.dispatchEvent(new Event('scroll'))
  await vi.advanceTimersByTimeAsync(40)
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
  expect(testService).not.toHaveBeenCalled()
})

it('展开转写才显示对应的申请入口，收起再展开保留密钥和文字服务', async () => {
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  const toggle = document.querySelector<HTMLButtonElement>('.audio-toggle')!
  const links = () => [...document.querySelectorAll<HTMLAnchorElement>('.services a')].map((a) => a.href)
  const original = links()
  expect(original).toHaveLength(1)
  toggle.click()
  await settle()
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(new Set(links()).size).toBe(2)
  await fill('音视频转写 API 密钥', 'example-asr')
  await vi.advanceTimersByTimeAsync(650)
  expect(toggle.querySelector('[role="status"]')?.textContent).toContain('连接成功')
  toggle.click()
  await settle()
  expect(links()).toEqual(original)
  expect(document.querySelector('[aria-label="音视频转写 API 密钥"]')).toBeNull()
  toggle.click()
  await settle()
  expect(field('音视频转写 API 密钥').value).toBe('example-asr')
  expect(document.body.textContent).toContain('没有时间戳')
  expect(field('DeepSeek API 密钥').value).toBe('')
})

it('未选目录直接跳过使用默认目录，仍写欢迎笔记，不保存密钥', async () => {
  await click('暂时跳过')
  await settle()
  expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ vaultPath: 'C:\\test\\收藏库' }))
  const saved = vi.mocked(saveConfig).mock.calls[0][0]
  expect(Object.values(saved.services).every((s) => s.apiKey === '')).toBe(true)
  expect(saveOnboarding).toHaveBeenCalledWith({ finished: true, celebrated: false })
  expect(done).toHaveBeenCalledWith(saved, '其他/欢迎使用 ContentToMd.md')
  expect(testService).not.toHaveBeenCalled()
  expect(writeNote).toHaveBeenCalledTimes(1)
  const content = vi.mocked(writeNote).mock.calls[0][3]
  expect(content).toMatch(/^mode: 本地收藏$/m)
  expect(content).toMatch(/「新增」.*粘贴[\s\S]*「AI 整理」.*「下一步」.*「继续收藏」[\s\S]*「保存到收藏库」/)
  expect(content).toMatch(/完整的音频或视频.*附件.*暂不转写/)
  expect(content).toMatch(/「收藏库」.*「AI 整理」.*「开始整理」.*「应用整理结果」.*「保存修改」/)
  expect(content).toContain('本地收藏不产生 AI 服务费用')
  expect(content).toMatch(/本地收藏.*原图/)
  expect(content).toMatch(/视觉收藏.*手动截取.*结合视频画面整理/)
  expect(content).toMatch(/提取内容.*图片.*文字.*录音.*视频.*完整转写稿/)
  expect(content).toMatch(/导入笔记.*Markdown.*正文.*标签/)
})

it('只有默认收藏库提示自动创建，确认时请求创建默认目录', async () => {
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  expect(document.body.textContent).toContain('默认文件夹不存在时会自动创建。')
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  await click('暂时跳过')
  expect(defaultCollectionFolder).toHaveBeenCalledWith(true)
})

it('手选目录消失时提示返回重选，保留引导且不写入配置或笔记', async () => {
  vi.mocked(pickFolder).mockResolvedValueOnce('/Users/test/测试收藏库')
  vi.mocked(dirExists).mockResolvedValueOnce(false)
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('更换')
  expect(document.body.textContent).not.toContain('自动创建')
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  await click('暂时跳过')
  expect(document.querySelector('.content-scroll [role="alert"]')?.textContent).toBe(
    '找不到所选文件夹。请返回上一步，重新选择文件夹。',
  )
  expect(document.querySelector('[role="alert"] > svg[aria-hidden="true"]')).not.toBeNull()
  expect(defaultCollectionFolder).not.toHaveBeenCalledWith(true)
  expect(saveConfig).not.toHaveBeenCalled()
  expect(writeNote).not.toHaveBeenCalled()
})

it('已选择收藏库但跳过密钥，保留所选目录并返回欢迎笔记实际路径', async () => {
  vi.mocked(pickFolder).mockResolvedValueOnce('C:\\test\\朋友试用收藏库')
  vi.mocked(writeNote).mockResolvedValueOnce('其他/欢迎使用 ContentToMd-2.md')
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('更换')
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  await click('暂时跳过')
  await settle()
  expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ vaultPath: 'C:\\test\\朋友试用收藏库' }))
  expect(writeNote).toHaveBeenCalledWith('C:\\test\\朋友试用收藏库', '其他', '欢迎使用 ContentToMd', expect.any(String))
  expect(done).toHaveBeenCalledWith(expect.any(Object), '其他/欢迎使用 ContentToMd-2.md')
})

it('连接已有笔记的收藏库时导入领域，不写欢迎笔记，也不返回欢迎入口', async () => {
  vi.mocked(pickFolder).mockResolvedValueOnce('C:\\test\\已有库')
  vi.mocked(inspectCollection).mockImplementationOnce(async (config) => ({
    config: { ...config, domains: [{ id: 1, name: '设计UI' }, { id: 2, name: 'AI与Agent' }, ...config.domains] },
    hasNotes: true,
  }))
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('更换')
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  await click('暂时跳过')
  await settle()
  expect(inspectCollection).toHaveBeenCalledTimes(1)
  const saved = vi.mocked(saveConfig).mock.lastCall?.[0]
  expect(saved?.vaultPath).toBe('C:\\test\\已有库')
  expect(saved?.domains.map((d) => d.name)).toEqual(['设计UI', 'AI与Agent', '其他'])
  expect(writeNote).not.toHaveBeenCalled()
  expect(done).toHaveBeenCalledWith(saved, undefined)
})

it('无法检查已有收藏库时不保存配置或写欢迎笔记，允许重试', async () => {
  vi.mocked(inspectCollection).mockRejectedValueOnce(new Error('无法读取领域目录'))
  await click('暂时跳过')
  await settle()
  expect(writeNote).not.toHaveBeenCalled()
  expect(saveConfig).not.toHaveBeenCalled()
  expect(done).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('无法读取领域目录')
})

it('文字和图片通过即可完成，音视频选填；实际保存所选服务', async () => {
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  expect(document.querySelector('.key-application button')?.getAttribute('aria-label')).toContain('创建并复制 API 密钥')
  const input = document.querySelector<HTMLInputElement>('[aria-label="DeepSeek API 密钥"]')
  if (!input) throw new Error('没有密钥输入框')
  input.value = 'example-not-a-real-key'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  await vi.advanceTimersByTimeAsync(650)
  await settle()
  expect(testService).toHaveBeenCalledTimes(2)
  await click('开始使用')
  await settle()
  const saved = vi.mocked(saveConfig).mock.calls[0][0]
  expect(saved.services.text.apiKey).toBe('example-not-a-real-key')
  expect(saved.services.vision.apiKey).toBe('example-not-a-real-key')
  expect(saved.services.asr.apiKey).toBe('')
  expect(writeNote).toHaveBeenCalledTimes(1)
  const [root, domain, title, content] = vi.mocked(writeNote).mock.calls[0]
  expect(root).toBe('C:\\test\\收藏库')
  expect(domain).toBe('其他')
  expect(title).toBe('欢迎使用 ContentToMd')
  expect(content).toContain('title: "欢迎使用 ContentToMd"')
  expect(content).toMatch(/^mode: 本地收藏$/m)
  expect(content).toContain('原文精修')
  expect(content).toContain('要点提炼')
  expect(content).toContain('视觉收藏')
  expect(content).toContain('设置 → 关于 → 反馈问题')
  expect(content).not.toContain('朋友试用版')
  expect(content).not.toContain('微信群')
  expect(done).toHaveBeenCalledWith(saved, '其他/欢迎使用 ContentToMd.md')
})

it('保存失败不退出，也不标记引导完成', async () => {
  vi.mocked(saveConfig).mockRejectedValueOnce(new Error('无法写入测试配置'))
  await click('暂时跳过')
  await settle()
  expect(done).not.toHaveBeenCalled()
  expect(saveOnboarding).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('无法写入测试配置')
})

it('连接失败可以原位重试，不要求重新填写同一密钥', async () => {
  vi.mocked(testService).mockRejectedValueOnce(new AppError('balance', '旧余额提示'))
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  const input = document.querySelector<HTMLInputElement>('[aria-label="DeepSeek API 密钥"]')
  if (!input) throw new Error('没有密钥输入框')
  input.value = 'example-retry-key'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  await vi.advanceTimersByTimeAsync(650)
  await settle()
  expect(document.body.textContent).toContain('DeepSeek 账户余额不足，请先充值。')
  await click('重试')
  await vi.advanceTimersByTimeAsync(650)
  await settle()
  expect(input.value).toBe('example-retry-key')
  vi.mocked(writeNote).mockRejectedValueOnce(new Error('临时收藏库无法写入'))
  await click('开始使用')
  await settle()
  expect(done).toHaveBeenCalled()
  expect(saveOnboarding).toHaveBeenCalledWith({ finished: true, celebrated: false })
  expect(toast).toHaveBeenCalledWith('配置已保存，但欢迎笔记写入失败：Error: 临时收藏库无法写入。', { kind: 'error' })
})

it.each([
  ['/Users/test/测试仓库', '/Users/test/测试仓库/.obsidian'],
  ['C:\\test\\测试仓库', 'C:\\test\\测试仓库\\.obsidian'],
])('首次引导可保存 Obsidian 仓库 %s', async (vaultPath, markerPath) => {
  const vaults = vi.mocked(listObsidianVaults)
  const exists = vi.mocked(dirExists)
  vaults.mockResolvedValue([{ name: '测试仓库', path: vaultPath }])
  exists.mockImplementation(async (path) => path === vaultPath || path === markerPath)
  try {
    app?.unmount()
    await mountOnboarding()
    await click('开始')
    await vi.advanceTimersByTimeAsync(40)
    await click('Obsidian 仓库')
    expect(document.querySelector('.folder-section')).toBeNull()
    expect(document.querySelector('.obsidian-mark')).toBeNull()
    await click('选择仓库')
    const option = document.querySelector<HTMLButtonElement>('button[role=radio]')
    if (!option) throw new Error('未显示测试仓库')
    option.click()
    await settle()
    await click('普通文件夹')
    expect(document.querySelector('.folder-section')).not.toBeNull()
    expect(document.querySelector('.obsidian-section')).toBeNull()
    await click('Obsidian 仓库')
    expect(document.querySelector('.folder-section')).toBeNull()
    await click('下一步')
    await vi.advanceTimersByTimeAsync(40)
    await click('暂时跳过')
    expect(exists).toHaveBeenCalledWith(markerPath)
    expect(saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({ vaultPath, vault: { kind: 'obsidian', subfolder: '' } }),
    )
    expect(done).toHaveBeenCalled()
  } finally {
    vaults.mockResolvedValue([])
    exists.mockResolvedValue(true)
  }
})

async function customPage() {
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  await click('自定义')
  await vi.advanceTimersByTimeAsync(300)
  await settle()
  if (!Element.prototype.scrollIntoView) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    })
  }
}
async function choose(label: string, option: string) {
  await click(label)
  const item = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (el) => el.textContent?.trim() === option,
  )
  if (!item) throw new Error('没有选项' + option)
  item.click()
  await settle()
}
const customField = (name: string) =>
  document.querySelector<HTMLInputElement>(`.custom-fields input[data-field="${name}"]`)!
async function typeCustom(name: string, value: string) {
  const input = customField(name)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}
it('引导页自定义服务的接口地址、模型名称和密钥关闭自动更正与自动大写', async () => {
  await customPage()
  await choose('文字整理服务商', '自定义')
  const address = customField('address')
  const model = customField('model')
  const key = customField('key')
  for (const input of [address, model, key]) {
    expect(input.getAttribute('spellcheck')).toBe('false')
    expect(input.getAttribute('autocorrect')).toBe('off')
    expect(input.getAttribute('autocapitalize')).toBe('off')
  }
})

const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
async function fill(label: string, value: string) {
  field(label).value = value
  field(label).dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
const finishButton = () => document.querySelector<HTMLButtonElement>('.finish-action')!

it('没连上时，原因和重试在滚动区外、按钮上方；跳过是不醒目的次按钮，连上后才是主按钮', async () => {
  vi.mocked(testService).mockRejectedValueOnce(new AppError('auth', '旧提示'))
  await click('开始')
  await vi.advanceTimersByTimeAsync(40)
  await click('下一步')
  await vi.advanceTimersByTimeAsync(40)
  expect(finishButton().textContent?.trim()).toBe('暂时跳过')
  expect(finishButton().classList.contains('primary')).toBe(false)
  await fill('DeepSeek API 密钥', 'example-bad-key')
  await vi.advanceTimersByTimeAsync(650)
  await settle()
  const failure = document.querySelector('.failure')
  expect(failure?.getAttribute('role')).toBe('alert')
  expect(failure?.textContent).toContain('DeepSeek 密钥无效，请检查后重新填写。')
  expect(failure?.textContent).toContain('重试')
  expect(failure?.closest('.content-scroll')).toBeNull()
  expect(failure?.nextElementSibling).toBe(finishButton())
  await click('重试')
  await vi.advanceTimersByTimeAsync(650)
  await settle()
  expect(document.querySelector('.failure')).toBeNull()
  expect(finishButton().textContent?.trim()).toBe('开始使用')
  expect(finishButton().classList.contains('primary')).toBe(true)
})

it('自定义服务勾选后，看图跟着文字走，只填一份就能完成', async () => {
  await customPage()
  await choose('文字整理服务商', '自定义')
  const same = document.querySelector<HTMLInputElement>('.same-service input')!
  same.checked = true
  same.dispatchEvent(new Event('change', { bubbles: true }))
  await typeCustom('address', 'https://example.com/v1')
  await typeCustom('model', 'some-model')
  await typeCustom('key', 'example-key')
  await vi.advanceTimersByTimeAsync(650)
  await settle()
  expect(vi.mocked(testService).mock.calls.map(([kind]) => kind)).toEqual(['text', 'vision'])
  document.querySelector<HTMLButtonElement>('#purpose-vision')!.click()
  await settle()
  expect(document.querySelector('.custom-fields .service-fields')?.hasAttribute('inert')).toBe(true)
  expect([...document.querySelectorAll<HTMLInputElement>('.custom-fields input')].map((i) => i.value)).toEqual([
    'https://example.com/v1',
    'example-key',
    'some-model',
  ])
  await click('开始使用')
  const { services } = vi.mocked(saveConfig).mock.calls[0][0]
  expect(services.vision).toMatchObject({
    baseUrl: 'https://example.com/v1',
    model: 'some-model',
    apiKey: 'example-key',
  })
})

it('中途关掉再打开，从原来那一步继续，已选的仓库和文件夹还在；不记密钥', async () => {
  vi.mocked(listObsidianVaults).mockResolvedValue([{ name: '仓库', path: '/库' }])
  vi.mocked(listSubfolders).mockResolvedValue(['收藏'])
  try {
    app?.unmount()
    await mountOnboarding()
    expect(saved).toEqual([])
    await click('开始')
    await vi.advanceTimersByTimeAsync(40)
    await click('Obsidian 仓库')
    await click('选择仓库')
    document.querySelector<HTMLButtonElement>('button[role=radio]')!.click()
    await settle()
    await click('新建文件夹')
    await fill('新文件夹的名字', '剪藏')
    await click('新建')
    expect(ensureSubfolder).toHaveBeenCalledWith('/库', '剪藏')
    await click('下一步')
    await vi.advanceTimersByTimeAsync(40)
    await fill('DeepSeek API 密钥', 'example-secret')
    const progress = saved.at(-1)!
    expect(progress).toEqual({ step: 2, locationKind: 'obsidian', folder: '', vault: '/库', subfolder: '剪藏' })
    app?.unmount()
    await mountOnboarding(progress)
    expect(field('DeepSeek API 密钥').value).toBe('')
    await click('暂时跳过')
    expect(saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({ vaultPath: '/库', vault: { kind: 'obsidian', subfolder: '剪藏' } }),
    )
    // 仓库不在了，回到选位置那一步
    app?.unmount()
    vi.mocked(listObsidianVaults).mockResolvedValue([])
    await mountOnboarding(progress)
    await vi.advanceTimersByTimeAsync(40)
    expect(document.body.textContent).toContain('笔记存在哪里')
  } finally {
    vi.mocked(listObsidianVaults).mockResolvedValue([])
    vi.mocked(listSubfolders).mockResolvedValue([])
  }
})

it('自定义使用预设的模型列表，共用密钥通过两项测试后才启用，保存不重复验证', async () => {
  await customPage()
  await choose('文字整理服务商', '通义千问')
  await typeCustom('key', 'example-qwen')
  await vi.advanceTimersByTimeAsync(660)
  expect(listModels).toHaveBeenCalledTimes(1)
  await choose('文字整理模型', 'qwen-plus')
  await click('测试连接')
  await click('看图理解')
  await choose('看图理解服务商', '通义千问')
  await click('复用密钥')
  await choose('看图理解模型', 'qwen-vl-plus')
  await click('测试连接')
  await click('开始使用')
  const { services } = vi.mocked(saveConfig).mock.calls[0][0]
  expect(services.text).toMatchObject({ model: 'qwen-plus', apiKey: 'example-qwen' })
  expect(services.vision).toMatchObject({ model: 'qwen-vl-plus', apiKey: 'example-qwen', keySource: 'text' })
  expect(vi.mocked(testService).mock.calls.map(([kind]) => kind)).toEqual(['text', 'vision'])
})
it('引导切换服务商会清空显示的旧密钥并取消测试，不保存未验证的替代密钥', async () => {
  await customPage()
  let complete!: () => void
  vi.mocked(testService).mockReturnValueOnce(new Promise<void>((resolve) => (complete = resolve)))
  await typeCustom('key', 'example-first')
  await click('测试连接')
  const signal = vi.mocked(testService).mock.calls[0][3]
  await choose('文字整理服务商', '通义千问')
  expect(signal?.aborted).toBe(true)
  expect(customField('key').value).toBe('')
  await typeCustom('key', 'example-second')
  complete()
  await settle()
  await click('暂时跳过')
  await click('跳过并进入')
  expect(vi.mocked(saveConfig).mock.calls[0][0].services.text.apiKey).toBe('')
  expect(testService).toHaveBeenCalledTimes(1)
})
it('引导中腾讯云先确认样音再查 AppID，保留服务返回的时间戳能力和密钥，切换引擎后重新测试', async () => {
  await customPage()
  await click('语音转写选填')
  await choose('语音转写服务商', '腾讯云')
  await typeCustom('secretId', 'example-id')
  await typeCustom('key', 'example-secret')
  await vi.advanceTimersByTimeAsync(700)
  await click('测试连接')
  expect(document.body.textContent).toContain('示例语音')
  expect(getTencentAppId).not.toHaveBeenCalled()
  expect(testService).not.toHaveBeenCalled()
  vi.mocked(testService).mockImplementationOnce(async (_k, _s, _f, _c, detected) => detected?.('sentence'))
  await click('继续测试')
  expect(document.body.textContent).toContain('已自动获取 AppID')
  expect(document.body.textContent).toContain('支持逐句时间戳')
  await choose('语音转写模型', '粤语（16k_yue）')
  expect(document.body.textContent).not.toContain('支持逐句时间戳')
  await click('测试连接')
  vi.mocked(testService).mockImplementationOnce(async (_k, _s, _f, _c, detected) => detected?.('text'))
  await click('继续测试')
  expect(document.body.textContent).toContain('本次只返回文字稿')
  await click('开始使用')
  const saved = vi.mocked(saveConfig).mock.calls[0][0].services
  expect(saved.asr).toMatchObject({
    appId: '1250000072',
    secretId: 'example-id',
    apiKey: 'example-secret',
    timing: 'text',
    model: '16k_yue',
  })
  expect(getTencentAppId).toHaveBeenCalledTimes(1)
  expect(testService).toHaveBeenCalledTimes(2)
})

it('腾讯云自动获取失败时可以手填 AppID，取消费用确认不发转写，手填后只发一次', async () => {
  await customPage()
  await click('语音转写选填')
  await choose('语音转写服务商', '腾讯云')
  await typeCustom('secretId', 'example-test-id')
  await typeCustom('key', 'example-test-token')
  vi.mocked(getTencentAppId).mockRejectedValueOnce(new AppError('forbidden', '权限不足'))
  await click('测试连接')
  await click('继续测试')
  expect(testService).not.toHaveBeenCalled()
  expect(document.querySelector('.failure')?.textContent).toContain('无法自动获取 AppID')
  await typeCustom('appId', '1250000073')
  await click('测试连接')
  await click('取消')
  expect(testService).not.toHaveBeenCalled()
  await click('测试连接')
  await click('继续测试')
  await click('开始使用')
  expect(vi.mocked(saveConfig).mock.calls[0][0].services.asr.appId).toBe('1250000073')
  expect(testService).toHaveBeenCalledTimes(1)
  expect(getTencentAppId).toHaveBeenCalledTimes(1)
})
it('共用密钥的服务独立验证，跳过失败项后保留成功项，不保留已失效的复用关系', async () => {
  await customPage()
  await typeCustom('key', 'example-text-key')
  await click('看图理解')
  await click('复用密钥')
  await click('测试连接')
  await click('暂时跳过')
  await click('跳过并进入')
  const { text, vision } = vi.mocked(saveConfig).mock.calls[0][0].services
  expect(text.apiKey).toBe('')
  expect(vision.apiKey).toBe('example-text-key')
  expect(vision.keySource).toBeUndefined()
})
it('离开自定义配置后，潜在的自动取模型和迟到的 AppID 请求不会继续发起转写或进入推荐配置', async () => {
  await customPage()
  await typeCustom('key', 'example-text-key')
  await click('语音转写选填')
  await choose('语音转写服务商', '腾讯云')
  await typeCustom('secretId', 'example-id')
  await typeCustom('key', 'example-token')
  let resolve!: (v: string) => void
  vi.mocked(getTencentAppId).mockReturnValueOnce(new Promise<string>((r) => (resolve = r)))
  await click('测试连接')
  await click('继续测试')
  const signal = vi.mocked(getTencentAppId).mock.calls[0][2]
  await click('推荐配置')
  resolve('1250000074')
  await vi.advanceTimersByTimeAsync(710)
  expect(signal?.aborted).toBe(true)
  expect(testService).not.toHaveBeenCalled()
  expect(listModels).not.toHaveBeenCalled()
  await click('暂时跳过')
  const { asr, text } = vi.mocked(saveConfig).mock.calls[0][0].services
  expect(asr.appId).toBeUndefined()
  expect(asr.apiKey).toBe('')
  expect(text.apiKey).toBe('')
})
