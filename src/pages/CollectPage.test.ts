// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import type * as DocText from '../core/docText'
import type * as Pipeline from '../core/pipeline'
import CollectPage from './CollectPage.vue'
import { collectionSnapshot, defaultConfig, notesRoot, OTHER_DOMAIN_ID } from '../core/config'
import { DEFAULT_PROMPTS } from '../core/defaultPrompts'
import { readDocx, readPdf } from '../core/docText'
import * as audioProbe from '../core/audio'
import * as videoFrames from '../core/videoFrames'
import { toDraft } from '../core/draft'
import { newFrameJob, newJob, newTextJob, runJob } from '../core/pipeline'
import {
  clearDraft,
  saveDraft,
  loadDraft,
  writeNote,
  writeAttachment,
  httpFetch,
  guardClose,
  listVaultTags,
  writeClipboard,
  prepareImportNote,
  requestAttention,
  destroyWindow,
} from '../shell/tauri'
import { current } from '../components/useToast'

vi.mock('../shell/tauri', () => ({
  loadDraft: vi.fn().mockResolvedValue(null),
  guardClose: vi.fn().mockResolvedValue(() => {}),
  clearDraft: vi.fn().mockResolvedValue(undefined),
  saveDraft: vi.fn().mockResolvedValue(undefined),
  listVaultTags: vi.fn().mockResolvedValue([]),
  appendUsage: vi.fn(),
  writeClipboard: vi.fn().mockResolvedValue(undefined),
  httpFetch: vi.fn(),
  destroyWindow: vi.fn(),
  requestAttention: vi.fn().mockResolvedValue(undefined),
  writeAttachment: vi.fn().mockResolvedValue('附件/2026-11/测试-原文.txt'),
  writeNote: vi.fn().mockResolvedValue('为人处世/测试.md'),
  noteDestination: vi.fn(async (_root: string, domain: string) => domain),
  prepareImportNote: vi.fn().mockResolvedValue({
    body: '原样正文',
    source: 'https://example.com/note',
    author: '原作者',
    facts: { title: '自带标题', tags: ['设计'], keywords: ['圆角'] },
  }),
}))
vi.mock('../core/docText', async (original) => ({
  ...(await original<typeof DocText>()),
  setPdfWorker: vi.fn(),
  readPdf: vi.fn(),
  readDocx: vi.fn(),
}))
vi.mock('../core/pipeline', async (original) => ({
  ...(await original<typeof Pipeline>()),
  runJob: vi.fn().mockRejectedValue(new Error('隔离测试停止处理')),
}))
let app: App | undefined
beforeEach(() => {
  vi.clearAllMocks()
  const preferences = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => preferences.get(key) ?? null,
    setItem: (key: string, value: string) => preferences.set(key, value),
  })
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ close: vi.fn() }))
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  let url = 0
  // 只替换本地预览地址，服务配置仍用原生 URL 构造器校验。
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:test-' + ++url),
      revokeObjectURL: vi.fn(),
    }),
  )
})
afterEach(() => {
  app?.unmount()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
const bytes = (text: string) => new TextEncoder().encode(text).buffer
function deferred<T>() {
  let resolve: (v: T) => void = () => {}
  let reject: (e: Error) => void = () => {}
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
async function flush() {
  for (let i = 0; i < 5; i++) await nextTick()
}
async function mount(active = true, configured = true) {
  const config = reactive(defaultConfig())
  if (configured) config.services.text.apiKey = 'isolated-test'
  const state = reactive({ active })
  const root = document.createElement('div')
  const goSettings = vi.fn()
  const revealForClose = vi.fn(() => (state.active = true))
  document.body.append(root)
  app = createApp({
    render: () =>
      h(CollectPage, {
        config,
        prompts: DEFAULT_PROMPTS,
        active: state.active,
        onGoSettings: goSettings,
        onRevealForClose: revealForClose,
      }),
  })
  app.mount(root)
  await flush()
  function pickFiles(files: File[]) {
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error('缺少文件输入框')
    Object.defineProperty(input, 'files', { configurable: true, value: files })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  function pick(name: string, promise = Promise.resolve(bytes('测试正文'))) {
    const file = new File([], name, { type: name.endsWith('.png') ? 'image/png' : '' })
    Object.defineProperty(file, 'arrayBuffer', { value: () => promise })
    pickFiles([file])
  }
  return { root, state, pick, pickFiles, config, goSettings, revealForClose }
}

function aiSwitch(root: HTMLElement) {
  const toggle = root.querySelector<HTMLInputElement>('[role="switch"][aria-label="AI 整理"]')
  if (!toggle) throw Error('缺少 AI 整理开关')
  return toggle
}
const startButton = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('.start')!

it('未配置时先提示，Esc 留在原页，去配置服务保留文件且不自动处理', async () => {
  const { root, pick, goSettings, config } = await mount(true, false)
  expect(aiSwitch(root).checked).toBe(false)
  expect(root.querySelector('.modes')?.closest('[inert]')).toBeTruthy()
  expect(startButton(root).disabled).toBe(true)
  pick('课堂.txt')
  await flush()
  expect(startButton(root).textContent).toContain('下一步')
  primaryKey('Enter')
  await flush()
  const dialog = root.querySelector<HTMLElement>('[role=alertdialog]')!
  expect(dialog.textContent).toContain('未配置 AI 服务')
  expect(dialog.textContent).toContain('本次仅保留原始内容，不进行 AI 整理。')
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await flush()
  expect(root.querySelector('[role=alertdialog]')).toBeNull()
  expect(goSettings).not.toHaveBeenCalled()
  startButton(root).click()
  await flush()
  clickButton(root, '去配置服务')
  await flush()
  expect(goSettings).toHaveBeenCalledWith(['text'])
  expect(root.querySelector('.item-name')?.textContent).toBe('课堂.txt')
  config.services.text.apiKey = 'isolated-restored'
  await flush()
  expect(aiSwitch(root).checked).toBe(true)
  expect(startButton(root).textContent).toContain('开始处理')
  expect(runJob).not.toHaveBeenCalled()
})

it('未配置仍可确认、编辑和保存原文，下次不再提示只在继续后生效', async () => {
  const { root } = await mount(true, false)
  pasteText('读书记录\n\n    保留缩进')
  await flush()
  startButton(root).click()
  await flush()
  root.querySelector<HTMLInputElement>('[role=alertdialog] input')!.click()
  clickButton(root, '继续收藏')
  await flush()
  expect(root.querySelector<HTMLTextAreaElement>('textarea.title')?.value).toBe('读书记录')
  expect(writeNote).not.toHaveBeenCalled()
  const draft = vi.mocked(saveDraft).mock.calls[0][0]
  expect(draft.draft).toMatchObject({
    domainId: OTHER_DOMAIN_ID,
    body: '读书记录\n\n    保留缩进',
    tags: [],
    keywords: [],
    summary: '',
  })
  root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await vi.waitFor(() => expect(writeNote).toHaveBeenCalledOnce())
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain('读书记录\n\n    保留缩进')
  expect(writeAttachment).not.toHaveBeenCalled()
  app?.unmount()
  const again = await mount(true, false)
  again.pick('再次.txt')
  await flush()
  startButton(again.root).click()
  await flush()
  expect(again.root.querySelector('textarea.title')).not.toBeNull()
  expect(runJob).not.toHaveBeenCalled()
  expect(httpFetch).not.toHaveBeenCalled()
})

it.each(['文字', '截图'])('键盘关闭 AI 后焦点还在开关上，可以直接粘贴%s', async (kind) => {
  const { root } = await mount()
  const toggle = aiSwitch(root)
  toggle.focus()
  toggle.click()
  await flush()
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  const files = kind === '截图' ? [new File(['图'], '截图.png', { type: 'image/png' })] : []
  Object.defineProperty(paste, 'clipboardData', { value: { files, getData: () => '摘录' } })
  document.activeElement!.dispatchEvent(paste)
  await flush()
  expect(startButton(root).disabled).toBe(false)
  startButton(root).click()
  await flush()
  const job = vi.mocked(saveDraft).mock.calls[0][0]
  if (files.length) expect(job.images?.[0].file.size).toBe(files[0].size)
  else expect(job.draft?.body).toBe('摘录')
  expect(runJob).not.toHaveBeenCalled()
})

it('手动关闭后收起 AI 选项与耗时，切回恢复要求，重开记住关闭选择', async () => {
  const { root, pick } = await mount()
  pick('计划.txt', Promise.resolve(bytes('重点'.repeat(6000))))
  await flush()
  expect(aiSwitch(root).checked).toBe(true)
  clickButton(root, '要点提炼')
  await flush()
  const request = root.querySelector<HTMLTextAreaElement>('textarea[maxlength]')!
  request.value = '只留结论'
  request.dispatchEvent(new Event('input', { bubbles: true }))
  aiSwitch(root).click()
  await flush()
  expect(root.querySelector('.modes')?.closest('[inert]')).toBeTruthy()
  expect(root.querySelector('textarea[maxlength]')?.closest('[inert]')).toBeTruthy()
  expect(root.querySelector('.notice.info')).toBeNull()
  aiSwitch(root).click()
  await flush()
  expect(chosenMode(root)).toBe('要点提炼')
  expect(root.querySelector<HTMLTextAreaElement>('textarea[maxlength]')?.value).toBe('只留结论')
  aiSwitch(root).click()
  await flush()
  primaryKey('Enter')
  await flush()
  expect(root.querySelector('textarea.title')).not.toBeNull()
  expect(root.querySelector('[role=alertdialog]')).toBeNull()
  expect(vi.mocked(saveDraft).mock.calls[0][0].request).toBeFalsy()
  expect(runJob).not.toHaveBeenCalled()
  app?.unmount()
  expect(aiSwitch((await mount()).root).checked).toBe(false)
})

it.each([
  ['mp4', '视频'],
  ['mp3', '音频'],
])('关闭 AI 时保留 %s 完整原文件，下一步不转写，保存才写入附件', async (ext, type) => {
  const { root, pick, goSettings } = await mount(true, false)
  pick('访谈.' + ext)
  await flush()
  expect(root.textContent).toContain('将完整' + type + '保存到收藏库附件中')
  expect(startButton(root).disabled).toBe(false)
  primaryKey('Enter')
  await flush()
  expect(root.querySelector('[role=alertdialog]')).not.toBeNull()
  clickButton(root, '继续收藏')
  await flush()
  const job = vi.mocked(saveDraft).mock.calls[0][0]
  expect(job).toMatchObject({ mode: '本地收藏', type, steps: [], fileName: '访谈.' + ext, mediaIdentity: { size: 0 } })
  expect(root.querySelector('.media-summary')?.textContent).toContain('访谈.' + ext)
  expect(writeAttachment).not.toHaveBeenCalled()
  expect(goSettings).not.toHaveBeenCalled()
  const path = '附件/2026-12/访谈-原' + type + '.' + ext
  vi.mocked(writeAttachment).mockResolvedValueOnce(path)
  root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await vi.waitFor(() => expect(writeNote).toHaveBeenCalledOnce())
  expect(vi.mocked(writeAttachment).mock.calls[0][3]).toMatchObject({ name: '访谈.' + ext })
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain('../' + path)
  expect(runJob).not.toHaveBeenCalled()
  expect(httpFetch).not.toHaveBeenCalled()
})

it.each(['mp4', 'mp3'])('本地放入 %s 再切换 AI 后保留文件和缺配置入口', async (ext) => {
  const { root, pick, goSettings } = await mount(true, false)
  pick('访谈.' + ext)
  await flush()
  aiSwitch(root).click()
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('访谈.' + ext)
  clickButton(root, '去配置服务')
  expect(goSettings).toHaveBeenCalledWith(['asr', 'text'])
})

it.each(['pdf', 'docx'])('关闭 AI 保留 %s 的本地提取结果，不执行整理', async (ext) => {
  const { root, pick } = await mount()
  aiSwitch(root).click()
  vi.mocked(ext === 'pdf' ? readPdf : readDocx).mockResolvedValueOnce({ text: '报告\n\n年度结余 70 万' })
  pick('预算.' + ext)
  await flush()
  startButton(root).click()
  await flush()
  expect(vi.mocked(saveDraft).mock.calls[0][0].draft).toMatchObject({ title: '预算', body: '报告\n\n年度结余 70 万' })
  expect(runJob).not.toHaveBeenCalled()
})

it('关闭 AI 保存图文时不沿用识别选区，也不丢文字和图片', async () => {
  const { root, pick } = await mount()
  pasteText('图片说明')
  await flush()
  pick('设计.png')
  await flush()
  clickButton(root, '提取内容')
  aiSwitch(root).click()
  await flush()
  expect(root.textContent).not.toContain('框选')
  expect(root.querySelector('[aria-label*="识别范围"]')).toBeNull()
  startButton(root).click()
  await flush()
  const job = vi.mocked(saveDraft).mock.calls[0][0]
  expect(job.images?.[0].file.name).toBe('设计.png')
  expect(job.draft?.body).toBe('图片说明')
  expect(job.images?.[0].region).toBeFalsy()
  expect(runJob).not.toHaveBeenCalled()
})

it('本地只保存原图时，收起的补充文字只保留在草稿里', async () => {
  const { root, pick } = await mount()
  aiSwitch(root).click()
  pick('墙面.png')
  await flush()
  pasteText('未决定要不要保留的尺寸')
  await flush()
  root.querySelector<HTMLButtonElement>('[aria-label="收起补充文字"]')!.click()
  await flush()
  startButton(root).click()
  await flush()
  const local = vi.mocked(saveDraft).mock.calls[0][0]
  expect(local.draft?.body).toBe('')
  expect(local.postDraft).toEqual({ text: '未决定要不要保留的尺寸', enabled: false })
})

it.each(['音频', '导入笔记'])('关闭 AI 时保留未完成的%s草稿，手动开启并点继续才续做', async (kind) => {
  const old =
    kind === '音频' ? newJob('访谈.mp3', '音频', '要点提炼') : newTextJob('读书.md', '# 第二个标题\n\n内容', '导入笔记')
  if (kind === '音频') {
    old.steps[0].status = old.steps[1].status = 'done'
    old.transcript = '已经转写的内容'
  } else {
    old.imported = { title: '书摘', tags: ['文史'], keywords: ['历史'] }
    old.draft = {
      ...old.imported,
      domainId: OTHER_DOMAIN_ID,
      body: old.transcript!,
      summary: '',
      image_texts: [],
      image_captions: [],
    }
    old.steps[0].status = 'failed'
  }
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root } = await mount()
  aiSwitch(root).click()
  await flush()
  clickButton(root, '继续')
  await flush()
  expect(root.querySelector('.draft-line')?.textContent).toContain(old.fileName)
  expect(root.textContent).toContain('需要开启 AI 整理')
  expect(clearDraft).not.toHaveBeenCalled()
  expect(runJob).not.toHaveBeenCalled()
  aiSwitch(root).click()
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  clickButton(root, '继续')
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0].transcript).toBe(old.transcript)
  expect(vi.mocked(runJob).mock.calls[0][0].imported).toEqual(old.imported)
})

it('本地收藏图文时改过正文仍按最新 Markdown 读标题、标签和缺图', async () => {
  const { root, pick } = await mount()
  aiSwitch(root).click()
  const header = '---\ntags: [计划]\n---\n'
  const body = '# 会议\n\n周一讨论\n\n![[座位图.png]]'
  const edited = body.replace('周一', '周二') + '\n\n![[路线.png]]'
  const facts = { title: '会议', tags: ['计划'], keywords: [] }
  const imported = { source: '', author: '', facts }
  vi.mocked(prepareImportNote)
    .mockResolvedValueOnce({ ...imported, body })
    .mockResolvedValueOnce({ ...imported, body: edited })
  pick('会议.md', Promise.resolve(bytes(header + body)))
  await flush()
  pick('照片.png')
  await flush()
  startButton(root).click()
  await flush()
  expect(root.textContent).toContain('1 张本地图片')
  clickButton(root, '取消')
  await flush()
  const field = root.querySelector<HTMLTextAreaElement>('#post-input')!
  field.value = header + edited
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
  startButton(root).click()
  await flush()
  expect(prepareImportNote).toHaveBeenLastCalledWith('会议.md', header + edited, true)
  expect(root.textContent).toContain('2 张本地图片')
  clickButton(root, '继续导入')
  await flush()
  const job = vi.mocked(saveDraft).mock.calls[0][0]
  expect(job.draft).toMatchObject({ ...facts, body: edited })
  expect(job.images?.[0].file.name).toBe('照片.png')
  expect(runJob).not.toHaveBeenCalled()
})

it('本地收藏 Markdown 沿用缺图提示，重开草稿也不自动使用 AI', async () => {
  const { root, pick } = await mount()
  aiSwitch(root).click()
  const body = '## 警示\n\n**示例** ![[说明.png]]'
  vi.mocked(prepareImportNote).mockResolvedValueOnce({
    body,
    source: 'https://example.com',
    author: '作者',
    facts: { title: '课堂', tags: ['资料'], keywords: [] },
  })
  pick('笔记.md')
  await flush()
  startButton(root).click()
  await flush()
  expect(root.textContent).toContain('1 张本地图片')
  expect(prepareImportNote).toHaveBeenCalledWith('笔记.md', '测试正文', true)
  clickButton(root, '继续导入')
  await flush()
  const job = vi.mocked(saveDraft).mock.calls[0][0]
  expect(job.draft).toMatchObject({ title: '课堂', body, tags: ['资料'] })
  expect(job.source).toBe('https://example.com')
  expect(root.querySelector('.facts')?.textContent).toContain('本地收藏')
  expect(root.textContent).not.toContain('原文对照')
  app?.unmount()
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(job).data, files: {} })
  const again = await mount()
  clickButton(again.root, '继续')
  await flush()
  expect(again.root.querySelector<HTMLTextAreaElement>('textarea.title')?.value).toBe('课堂')
  clickButton(again.root, '返回修改')
  await flush()
  clickButton(again.root, '放弃并返回')
  await flush()
  expect(again.root.textContent).toContain('4 字')
  expect(startButton(again.root).disabled).toBe(false)
  expect(runJob).not.toHaveBeenCalled()
})
it('隐藏页有未处理内容时，先请求App显示新增页，再显示关闭询问', async () => {
  const { root, pick, state, revealForClose } = await mount(false)
  pick('未处理.txt')
  await flush()
  const guard = vi.mocked(guardClose).mock.lastCall
  if (!guard) throw new Error('缺少关闭保护')
  expect(guard[0]()).toBe(true)
  guard[1]()
  expect(revealForClose).toHaveBeenCalledTimes(1)
  expect(state.active).toBe(true)
  expect(root.textContent).not.toContain('关闭软件？')
  await flush()
  expect(root.textContent).toContain('关闭软件？')
})
it.each([
  ['测试.txt', '尚未配置文字整理服务，请先完成配置。', ['text']],
  ['测试.png', '尚未配置看图理解服务，请先完成配置。', ['vision']],
  ['测试.mp3', '未配置语音转写，无法生成转写稿。', ['asr', 'text']],
] as const)('缺少服务时%s显示设置主按钮，点击跳转而快捷键不触发', async (fileName, message, missing) => {
  const { root, pick, config, goSettings } = await mount()
  config.services.text.apiKey = ''
  await flush()
  aiSwitch(root).click()
  pick(fileName)
  await flush()
  const button = root.querySelector<HTMLButtonElement>('.actions .primary')
  if (!button) throw new Error('缺少主按钮')
  expect(button.textContent?.trim()).toBe('去配置服务')
  expect(button.disabled).toBe(false)
  expect(root.querySelector('.form-footer .actions .service-hint')?.textContent?.trim()).toBe(message)
  expect(root.querySelector('.notice:not(.info)')).toBeNull()
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  await flush()
  expect(goSettings).not.toHaveBeenCalled()
  expect(runJob).not.toHaveBeenCalled()
  button.click()
  expect(goSettings).toHaveBeenCalledExactlyOnceWith(missing)
  expect(runJob).not.toHaveBeenCalled()
})

it('服务配好后主按钮自动恢复开始处理并移除缺配置说明', async () => {
  const { root, pick, config, goSettings } = await mount()
  config.services.text.apiKey = ''
  await flush()
  aiSwitch(root).click()
  pick('测试.txt')
  await flush()
  expect(root.querySelector('.actions .primary')?.textContent?.trim()).toBe('去配置服务')
  config.services.text.apiKey = 'isolated-restored'
  await flush()
  const button = root.querySelector<HTMLButtonElement>('.actions .primary')
  if (!button) throw new Error('缺少主按钮')
  expect(button.textContent).toContain('开始处理')
  expect(button.disabled).toBe(false)
  expect(root.querySelector('.actions')?.textContent).not.toContain('尚未配置')
  button.click()
  await flush()
  expect(runJob).toHaveBeenCalledTimes(1)
  expect(goSettings).not.toHaveBeenCalled()
})
it('较早的文字读取完成不能覆盖后来选择的文件', async () => {
  const { root, pick } = await mount()
  const old = deferred<ArrayBuffer>()
  pick('旧.txt', old.promise)
  pick('新.txt')
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('新.txt')
  old.resolve(bytes('迟到的旧正文'))
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('新.txt')
})
it.each(['pdf', 'docx'])('较早的%s解析失败不污染新的文件', async (ext) => {
  const { root, pick } = await mount()
  const old = deferred<Awaited<ReturnType<typeof readPdf>>>()
  vi.mocked(ext === 'pdf' ? readPdf : readDocx).mockReturnValueOnce(old.promise)
  pick(`旧.${ext}`)
  await flush()
  pick('新.txt')
  await flush()
  old.reject(new Error('旧文件损坏'))
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('新.txt')
  expect(root.querySelector('.notice:not(.info)')).toBeNull()
})
it('移除文件后，尚未完成的文字读取不能重新加入文件', async () => {
  const { root, pick } = await mount()
  pick('现有.txt')
  await flush()
  const old = deferred<ArrayBuffer>()
  pick('等待读取.txt', old.promise)
  const remove = root.querySelector<HTMLButtonElement>('[aria-label="移除文件"]')
  if (!remove) throw new Error('缺少移除按钮')
  remove.click()
  old.resolve(bytes('迟到'))
  await flush()
  expect(root.querySelector('.item-name')).toBeNull()
})
it('隐藏首页不拦截粘贴或响应开始快捷键，返回后恢复', async () => {
  const { root, state, pick } = await mount(false)
  pick('测试.txt')
  await flush()
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [new File([''], '其他.txt')] } })
  document.body.dispatchEvent(paste)
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  await flush()
  expect(paste.defaultPrevented).toBe(false)
  expect(runJob).not.toHaveBeenCalled()
  state.active = true
  await flush()
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  await flush()
  expect(runJob).toHaveBeenCalledTimes(1)
  expect(root.textContent).toContain('操作失败，请重试。')
  const copy = [...root.querySelectorAll('button')].find((b) => b.textContent === '复制错误信息')
  if (!copy) throw new Error('缺少错误原文复制入口')
  copy.click()
  await flush()
  expect(writeClipboard).toHaveBeenCalledExactlyOnceWith('隔离测试停止处理')
})
it('隐藏的确认页也不响应保存快捷键，返回后正常保存', async () => {
  const { root, state, pick } = await mount()
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    job.draft = {
      title: '测试笔记',
      domainId: OTHER_DOMAIN_ID,
      tags: [],
      keywords: [],
      summary: '',
      body: '正文',
      image_captions: [],
    }
  })
  pick('测试.txt')
  await flush()
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  await flush()
  expect(root.querySelector('textarea.title')).not.toBeNull()
  state.active = false
  await flush()
  const saveKey = new KeyboardEvent('keydown', { ctrlKey: true, key: 's', cancelable: true })
  window.dispatchEvent(saveKey)
  await flush()
  expect(writeNote).not.toHaveBeenCalled()
  expect(saveKey.defaultPrevented).toBe(false)
  state.active = true
  await flush()
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 's' }))
  await flush()
  expect(writeNote).toHaveBeenCalledTimes(1)
})
it.each(['pdf', 'docx'])('较早的%s解析成功也不能覆盖后来选择的文件', async (ext) => {
  const { root, pick } = await mount()
  const old = deferred<Awaited<ReturnType<typeof readPdf>>>()
  vi.mocked(ext === 'pdf' ? readPdf : readDocx).mockReturnValueOnce(old.promise)
  pick(`旧.${ext}`)
  await flush()
  pick('新.txt')
  await flush()
  old.resolve({ text: '旧文档的正文' })
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('新.txt')
})
it('少字 PDF 可以继续，缺页提示跟随文件，全部没有文字才拦截', async () => {
  const { root, pick } = await mount()
  vi.mocked(readPdf).mockResolvedValueOnce({ text: 'AI', pages: 6, emptyPages: [2, 3, 4, 6] })
  pick('课件.pdf')
  await flush()
  expect(root.textContent).toContain('第 2–4、6 页未读取到文字，仅整理其余页面。')
  expect(root.querySelector<HTMLButtonElement>('.start')?.disabled).toBe(false)
  pick('下一条.txt')
  await flush()
  expect(root.textContent).not.toContain('未读取到文字')
  vi.mocked(readPdf).mockResolvedValueOnce({ text: '', pages: 1, emptyPages: [1] })
  pick('扫描.pdf')
  await flush()
  expect(root.textContent).toContain('可能是扫描件')
  expect(root.querySelector('.item-name')?.textContent).toBe('下一条.txt')
})
it('当前文字读取失败显示提示，旧读取失败则丢弃', async () => {
  const { root, pick } = await mount()
  const old = deferred<ArrayBuffer>()
  const current = deferred<ArrayBuffer>()
  pick('旧.txt', old.promise)
  pick('新.txt', current.promise)
  old.reject(new Error('旧文件不可读'))
  await flush()
  expect(root.querySelector('.notice:not(.info)')).toBeNull()
  current.reject(new Error('新文件不可读'))
  await flush()
  expect(root.querySelector('.notice')?.textContent).toContain('新.txt')
})
it.each(['新.mp3', '新.png'])('选择%s后，旧文字读取不能混入当前内容', async (name) => {
  const { root, pick } = await mount()
  const old = deferred<ArrayBuffer>()
  pick('旧.txt', old.promise)
  pick(name)
  await flush()
  old.resolve(bytes('旧正文'))
  await flush()
  expect(root.textContent).not.toContain('旧.txt')
  if (name.endsWith('.png')) expect(root.querySelector('img')?.alt).toBe(name)
  else expect(root.querySelector('.item-name')?.textContent).toBe(name)
})
it('导入 Markdown 保留本次手动选择，移除后下一份文件恢复推荐', async () => {
  const { root, pick } = await mount()
  const points = [...root.querySelectorAll<HTMLButtonElement>('button.mode')].find(
    (button) => button.textContent?.trim() === '要点提炼',
  )!
  points.click()
  pick('测试.md', Promise.resolve(bytes('用于整理的测试正文')))
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('测试.md')
  expect(points.getAttribute('aria-pressed')).toBe('true')
  expect(root.querySelector('.mode-summary')?.textContent).toBe('提炼关键信息')
  root.querySelector<HTMLButtonElement>('[aria-label=移除文件]')!.click()
  pick('下一份.md', Promise.resolve(bytes('下一份测试正文')))
  await flush()
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('导入笔记')
  expect(root.querySelector('.mode-summary')?.textContent).toBe('保留笔记正文')
})

it('5-6：放入 Markdown 文件默认选中导入笔记，TXT 保持原文精修，且可手动切换', async () => {
  const { root, pick } = await mount()
  pick('旧笔记.md', Promise.resolve(bytes('# 标题\n\n正文内容')))
  await flush()
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('导入笔记')
  expect(root.querySelector('.mode-summary')?.textContent).toBe('保留笔记正文')
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    expect(job.mode).toBe('导入笔记')
    const { AppError } = await import('../core/errors')
    throw new AppError('cancelled', '已取消')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(root.querySelector('input[type="file"]')).not.toBeNull())
  expect(prepareImportNote).toHaveBeenCalledTimes(1)

  // 换成 .markdown 同样默认导入笔记
  pick('另一篇.markdown', Promise.resolve(bytes('# 标题二\n\n正文二')))
  await flush()
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('导入笔记')

  // 换成 .txt 仍默认原文精修
  pick('纯文本.txt', Promise.resolve(bytes('普通文字')))
  await flush()
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('原文精修')

  // 切回 .md 默认导入笔记，但手动切到原文精修后按原文精修处理
  pick('再试.md', Promise.resolve(bytes('# 标题三\n\n正文三')))
  await flush()
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('导入笔记')
  clickButton(root, '原文精修')
  await flush()
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('原文精修')
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    expect(job.mode).toBe('原文精修')
    throw new Error('测试结束')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(2))
  expect(prepareImportNote).toHaveBeenCalledTimes(1)
})

it('5-6：Markdown 与配图同时放入时不误停留在导入笔记，移除图片后恢复导入笔记', async () => {
  const { root, pickFiles } = await mount()
  const article = new File([], '图文.md')
  Object.defineProperty(article, 'arrayBuffer', { value: async () => bytes('# 标题\n\n配文') })
  pickFiles([article, new File([], '图.png', { type: 'image/png' })])
  await vi.waitFor(() => expect(root.querySelector('.thumb-x')).not.toBeNull())
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('原文精修')

  root.querySelector<HTMLButtonElement>('.thumb-x')!.click()
  await flush()
  expect(root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()).toBe('导入笔记')
})

const chosenMode = (root: HTMLElement) => root.querySelector('button.mode[aria-pressed=true]')?.textContent?.trim()

it('先放 Markdown 再加图片：自动选中的导入笔记切回原来的方式，移除图片后恢复', async () => {
  const { root, pick } = await mount()
  pick('图文.md', Promise.resolve(bytes('配文')))
  await flush()
  expect(chosenMode(root)).toBe('导入笔记')

  pick('图.png')
  await vi.waitFor(() => expect(root.querySelector('.thumb-x')).not.toBeNull())
  expect(chosenMode(root)).toBe('原文精修')
  expect(root.textContent).not.toContain('已有文件，请先移除再添加图片。')
  expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充文字"]')?.value).toBe('配文')

  root.querySelector<HTMLButtonElement>('.thumb-x')!.click()
  await flush()
  expect(chosenMode(root)).toBe('导入笔记')
  pick('图二.png')
  await vi.waitFor(() => expect(root.querySelector('.thumb-x')).not.toBeNull())
  expect(chosenMode(root)).toBe('原文精修')
})

it('自己点过导入笔记再加图片：不替用户切换，提示先移除；换一份文件后重新按自动选中算', async () => {
  const { root, pick } = await mount()
  pick('笔记.md')
  await flush()
  clickButton(root, '导入笔记')
  pick('图.png')
  await flush()
  expect(root.textContent).toContain('已有文件，请先移除再添加图片。')
  expect(root.querySelector('.thumb-x')).toBeNull()
  expect(chosenMode(root)).toBe('导入笔记')

  pick('另一篇.md')
  await flush()
  pick('图.png')
  await vi.waitFor(() => expect(root.querySelector('.thumb-x')).not.toBeNull())
  expect(chosenMode(root)).toBe('原文精修')
})

it('本地图片提示等待确认时，加图片不切换整理方式', async () => {
  const { root, pick } = await mount()
  vi.mocked(prepareImportNote).mockResolvedValueOnce({
    body: '正文\n\n![图](assets/a.png)',
    source: '',
    author: '',
    facts: { title: '', tags: [], keywords: [] },
  })
  pick('含图笔记.md', Promise.resolve(bytes('正文\n\n![图](assets/a.png)')))
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(root.querySelector('[role="alertdialog"]')).not.toBeNull()
  pick('图.png')
  await flush()
  expect(root.querySelector('.thumb-x')).toBeNull()
  expect(chosenMode(root)).toBe('导入笔记')
})

it('放入 Markdown 后显示「添加图片」，自己点过导入笔记后隐藏，正在开始时不能点', async () => {
  const { root, pick } = await mount()
  const addImage = () =>
    [...root.querySelectorAll<HTMLButtonElement>('.item button')].find((b) => b.textContent?.trim() === '添加图片')
  pick('笔记.md')
  await flush()
  expect(chosenMode(root)).toBe('导入笔记')
  expect(addImage()?.disabled).toBe(false)

  clickButton(root, '导入笔记')
  await flush()
  expect(addImage()).toBeUndefined()
  clickButton(root, '原文精修')
  await flush()
  expect(addImage()).toBeDefined()

  root.querySelector<HTMLButtonElement>('[aria-label=移除文件]')!.click()
  await flush()
  pick('另一篇.md')
  await flush()
  vi.mocked(prepareImportNote).mockReturnValueOnce(new Promise(() => {}))
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(addImage()?.disabled).toBe(true)
})

it('图片读不出来时不切换整理方式', async () => {
  const { root, pick } = await mount()
  pick('笔记.md')
  await flush()
  vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('坏图'))
  pick('坏图.png')
  await vi.waitFor(() => expect(root.textContent).toContain('图片无法读取'))
  expect(chosenMode(root)).toBe('导入笔记')
})

it('自动选中的导入笔记正在开始时，加图片不改变正在处理的内容', async () => {
  const { root, pick } = await mount()
  pick('笔记.md')
  await flush()
  vi.mocked(prepareImportNote).mockReturnValueOnce(new Promise(() => {}))
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  pick('图.png')
  await flush()
  expect(root.querySelector('.thumb-x')).toBeNull()
  expect(chosenMode(root)).toBe('导入笔记')
})

it('开始处理后丢弃尚未完成的导入，不替换正在处理的内容', async () => {
  const { root, pick } = await mount()
  pick('当前.txt')
  await flush()
  const old = deferred<ArrayBuffer>()
  pick('待完成.txt', old.promise)
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  await flush()
  old.resolve(bytes('旧正文'))
  await flush()
  expect(root.textContent).not.toContain('待完成.txt')
  expect(vi.mocked(runJob).mock.calls[0][0].fileName).toBe('当前.txt')
})
it('读取标签时锁定本次方式和输入，等待结束仍用原来选中的画面和服务', async () => {
  const { root, pick, config } = await mount()
  config.services.text.apiKey = ''
  config.services.vision.apiKey = 'test'
  config.services.asr.apiKey = 'test'
  pick('教程.mp4')
  await flush()
  root.querySelector<HTMLInputElement>('.frame-option input')!.click()
  await flush()
  const tags = deferred<string[]>()
  vi.mocked(listVaultTags).mockReturnValueOnce(tags.promise)
  startButton(root).click()
  await flush()
  expect(listVaultTags).toHaveBeenCalledOnce()
  clickButton(root, '提取内容')
  await flush()
  expect(root.querySelector('.mode.on')?.textContent).toContain('要点提炼')
  expect(root.querySelector<HTMLInputElement>('.link-input input')!.disabled).toBe(true)
  expect(root.querySelector<HTMLTextAreaElement>('.input textarea[rows="2"]')!.disabled).toBe(true)
  tags.resolve([])
  await flush()
  expect(runJob).toHaveBeenCalledTimes(1)
  expect(vi.mocked(runJob).mock.calls[0][1].readVideoFrames).toBeTypeOf('function')
})

it.each([false, true])('等待标签时保存了新服务，不自动改发新地址，保留输入或转写草稿（续做 %s）', async (resume) => {
  const old = newJob('采访.m4a', '音频', '要点提炼')
  old.transcript = '采访中的原话。'
  old.steps[0].status = old.steps[1].status = 'done'
  if (resume) vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, pick, config } = await mount()
  if (!resume) {
    pick('内容.txt')
    await flush()
  }
  const pending = deferred<string[]>()
  vi.mocked(listVaultTags).mockReturnValueOnce(pending.promise)
  if (resume) clickButton(root, '继续')
  else startButton(root).click()
  await flush()
  expect(listVaultTags).toHaveBeenCalledOnce()
  config.services = { ...config.services, text: { ...config.services.text, baseUrl: 'https://other.invalid/v1' } }
  pending.resolve([])
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  expect(root.textContent).toContain(resume ? old.fileName : '内容.txt')
  if (resume) clickButton(root, '继续')
  else startButton(root).click()
  await flush()
  expect(runJob).toHaveBeenCalledOnce()
  if (resume) expect(vi.mocked(runJob).mock.calls[0][0].transcript).toBe(old.transcript)
})

it.each([false, true])(
  '等待标签时对照实际连接，原地换模型会拦截，保存相同服务不打断（换模型 %s）',
  async (changeModel) => {
    const { root, pick, config } = await mount()
    pick('内容.txt')
    await flush()
    const tags = deferred<string[]>()
    vi.mocked(listVaultTags).mockReturnValueOnce(tags.promise)
    startButton(root).click()
    await flush()
    if (changeModel) config.services.text.model = 'other-model'
    else config.services = { ...config.services, text: { ...config.services.text } }
    tags.resolve([])
    await flush()
    expect(runJob).toHaveBeenCalledTimes(changeModel ? 0 : 1)
  },
)

it('读取收藏库标签期间连续开始只运行一次', async () => {
  const { pick } = await mount()
  pick('当前.txt')
  await flush()
  const tags = deferred<string[]>()
  vi.mocked(listVaultTags).mockReturnValueOnce(tags.promise)
  for (let i = 0; i < 2; i++) {
    window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  }
  expect(listVaultTags).toHaveBeenCalledTimes(1)
  expect(runJob).not.toHaveBeenCalled()
  tags.resolve([])
  await flush()
  expect(runJob).toHaveBeenCalledTimes(1)
})
it('卸载后未完成的文档读取不再启动解析', async () => {
  const { pick } = await mount()
  const old = deferred<ArrayBuffer>()
  pick('旧.docx', old.promise)
  if (!app) throw new Error('页面未挂载')
  app.unmount()
  app = undefined
  old.resolve(bytes('迟到的正文'))
  await flush()
  expect(readDocx).not.toHaveBeenCalled()
})
it('旧音视频的检测错误不能取消新文件的读取', async () => {
  const { root, pick } = await mount()
  const create = vi.spyOn(document, 'createElement')
  pick('旧.mp3')
  const probe: unknown = create.mock.results.find(
    (r) => r.type === 'return' && r.value instanceof HTMLAudioElement,
  )?.value
  create.mockRestore()
  if (!(probe instanceof HTMLAudioElement)) throw new Error('未创建音频检测元素')
  const current = deferred<ArrayBuffer>()
  pick('新.txt', current.promise)
  probe.dispatchEvent(new Event('error'))
  current.resolve(bytes('新正文'))
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('新.txt')
  expect(root.querySelector('.notice:not(.info)')).toBeNull()
})

it('图片导入先解码，坏图提示文件名，后续正常图仍可导入', async () => {
  const bitmap = { width: 1, height: 1, close: vi.fn() }
  const decode = vi.mocked(createImageBitmap)
  decode.mockRejectedValueOnce(new Error('The source image could not be decoded.'))
  decode.mockResolvedValueOnce(bitmap)
  const { root, pickFiles } = await mount()
  pickFiles(['坏图.png', '好图.png'].map((name) => new File([], name, { type: 'image/png' })))
  await flush()
  expect(root.querySelector('img[alt="坏图.png"]')).toBeNull()
  expect(root.textContent).toContain('坏图.png')
  expect(root.textContent).toContain('图片无法读取')
  expect(root.querySelector('img[alt="好图.png"]')).not.toBeNull()
  expect(bitmap.close).toHaveBeenCalledOnce()
})

function pasteText(text: string) {
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [], getData: () => text } })
  document.body.dispatchEvent(paste)
}

it.each(['正文', '图片'])('先放%s都能合并为图文，改选模式后编辑正文不丢选择', async (first) => {
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'isolated-vision'
  const text = () => pasteText('正文第一段\n第二段')
  const picture = () => pick('图.png')
  for (const place of first === '正文' ? [text, picture] : [picture, text]) {
    place()
    await flush()
  }
  const field = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充文字"]')!
  expect(root.querySelector('#post-text')?.hasAttribute('inert')).toBe(false)
  expect(field.value).toBe('正文第一段\n第二段')
  expect(root.querySelector('.mode.on')?.textContent?.trim()).toBe('原文精修')
  clickButton(root, '要点提炼')
  field.value += '，更正场地'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0]).toMatchObject({
    type: '图片',
    mode: '要点提炼',
    transcript: field.value,
    source: '',
    request: '',
  })
})

it('图文导入时迟到的文件不能覆盖刚粘贴的正文，图片仍加入', async () => {
  const { root, pickFiles } = await mount()
  const delayed = deferred<ArrayBuffer>()
  const article = new File([], '旧稿.md')
  Object.defineProperty(article, 'arrayBuffer', { value: () => delayed.promise })
  pickFiles([article, new File([], '图.png', { type: 'image/png' })])
  pasteText('新稿')
  delayed.resolve(bytes('旧稿'))
  await vi.waitFor(() => expect(root.querySelector('.thumb-x')).not.toBeNull())
  expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充文字"]')?.value).toBe('新稿')
  expect(root.querySelector('.notice')?.textContent).toContain('旧稿.md')
})

it('一份文字文件和配图同时导入，移除最后一张图后可继续整理正文', async () => {
  const { root, pickFiles } = await mount()
  const article = new File([], '来稿.txt')
  Object.defineProperty(article, 'arrayBuffer', { value: async () => bytes('完整的来稿') })
  pickFiles([new File([], '图.png', { type: 'image/png' }), article])
  await vi.waitFor(() => expect(root.querySelector('.thumb-x')).not.toBeNull())
  expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充文字"]')?.value).toBe('完整的来稿')
  root.querySelector<HTMLButtonElement>('.thumb-x')!.click()
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0]).toMatchObject({ type: '文字', transcript: '完整的来稿' })
})

it('空白页可直接输入文字，空格不能开始，默认精修', async () => {
  const { root } = await mount()
  clickButton(root, '输入文字')
  await flush()
  const field = root.querySelector<HTMLTextAreaElement>('#post-input')!
  expect(document.activeElement).toBe(field)
  field.value = '  '
  field.dispatchEvent(new Event('input'))
  await flush()
  expect(root.querySelector<HTMLButtonElement>('.start')!.disabled).toBe(true)
  field.value = '第一句。第二句。'
  field.dispatchEvent(new Event('input'))
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0]).toMatchObject({ type: '文字', mode: '原文精修', transcript: field.value })
})

it('加号只选图，满 12 张仍可补充文字', async () => {
  const { root, pick, pickFiles } = await mount()
  pick('配图.png')
  await flush()
  const chooser = vi.spyOn(root.querySelector<HTMLInputElement>('input[type=file]')!, 'click')
  root.querySelector<HTMLButtonElement>('[aria-label="继续添加图片"]')!.click()
  expect(chooser).toHaveBeenCalledOnce()
  pickFiles(Array.from({ length: 11 }, (_, i) => new File([], i + '.png', { type: 'image/png' })))
  await vi.waitFor(() => expect(root.querySelectorAll('.thumb-region')).toHaveLength(12))
  expect(root.querySelector('.thumb-add')).toBeNull()
  clickButton(root, '补充文字')
  await flush()
  expect(document.activeElement?.getAttribute('aria-label')).toBe('补充文字')
})

it('先写文字再放入音频，移除音频后保留输入', async () => {
  const { root, pick, config } = await mount()
  config.services.asr.apiKey = 'test'
  pasteText('播客节目简介')
  await flush()
  pick('一期.mp3')
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('一期.mp3')
  expect(root.querySelector<HTMLTextAreaElement>('#post-input')?.value).toBe('播客节目简介')
  root.querySelector<HTMLButtonElement>('[aria-label="移除文件"]')!.click()
  await flush()
  expect(root.querySelector<HTMLTextAreaElement>('#post-input')?.value).toBe('播客节目简介')
  expect(root.querySelector('.mode.on')?.textContent?.trim()).toBe('原文精修')
})

async function openClip(root: HTMLElement, pick: (name: string) => void, ext = 'mp4') {
  pick('访谈.' + ext)
  await flush()
  const player = root.querySelector('video, audio')!
  Object.defineProperty(player, 'duration', { value: 65 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await flush()
  clickButton(root, '选择片段')
  await flush()
}
async function enterTime(root: HTMLElement, label: string, value: string, blur = true) {
  const input = root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  input.value = value
  input.dispatchEvent(new Event('input'))
  if (blur) input.dispatchEvent(new Event('blur'))
  await flush()
  return input
}
it('时间框没有收到失焦事件时，直接开始也要按输入的范围处理', async () => {
  const { root, config, pick } = await mount()
  config.services.asr.apiKey = 'test'
  await openClip(root, pick, 'mp3')
  await enterTime(root, '开始时间', '15', false)
  startButton(root).click()
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0].mediaRange).toEqual({ start: 15, end: 65 })
})

it('未离开时间框就点胶片或按方向键，沿用刚填的起点', async () => {
  const { root, pick } = await mount()
  const preview = vi.spyOn(videoFrames, 'previewVideoFrames').mockResolvedValue(undefined)
  try {
    await openClip(root, pick)
    const input = await enterTime(root, '开始时间', '15', false)
    const band = root.querySelector<HTMLElement>('.band')!
    Object.defineProperty(band, 'setPointerCapture', { value: vi.fn() })
    vi.spyOn(band, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 650, 56))
    const event = (name: string) =>
      Object.assign(new MouseEvent(name, { clientX: 320, bubbles: true }), { isPrimary: true, pointerId: 7 })
    band.dispatchEvent(event('pointerdown'))
    await flush()
    band.dispatchEvent(event('pointerup'))
    await flush()
    expect(input.value).toBe('00:15')
    await enterTime(root, '开始时间', '18', false)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    await flush()
    expect(input.value).toBe('00:19')
    await enterTime(root, '开始时间', '90', false)
    band.dispatchEvent(event('pointerdown'))
    await flush()
    expect(startButton(root).disabled).toBe(true)
    expect(input.value).toBe('90')
  } finally {
    preview.mockRestore()
  }
})

it('选段不沿用整段开头的有声检测结果，恢复全部后仍提示缺少服务', async () => {
  const { root, pick, config } = await mount()
  const preview = vi.spyOn(videoFrames, 'previewVideoFrames').mockResolvedValue(undefined)
  const probe = vi.spyOn(audioProbe, 'probeVideoSound').mockResolvedValue(true)
  try {
    config.services.vision.apiKey = 'test'
    await openClip(root, pick)
    clickButton(root, '视觉收藏')
    await flush()
    expect(startButton(root).textContent).toContain('去配置服务')
    await enterTime(root, '开始时间', '15')
    expect(startButton(root).textContent).toContain('开始处理')
    clickButton(root, '恢复全部')
    await flush()
    expect(startButton(root).textContent).toContain('去配置服务')
  } finally {
    preview.mockRestore()
    probe.mockRestore()
  }
})

it('仅分析画面后调回曾转写的选段，仍只发画面，不带上旧转写', async () => {
  const old = newJob('访谈.mp4', '视频', '要点提炼')
  old.mediaRange = { start: 10, end: 40 }
  old.transcript = '旧内容'
  old.steps[0].status = old.steps[1].status = 'done'
  old.frameTimes = []
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, config, pick } = await mount()
  config.services.vision.apiKey = 'test'
  const preview = vi.spyOn(videoFrames, 'previewVideoFrames').mockResolvedValue(undefined)
  try {
    clickButton(root, '继续')
    await flush()
    pick('访谈.mp4')
    await flush()
    const video = root.querySelector('video')!
    Object.defineProperty(video, 'duration', { value: 65 })
    video.dispatchEvent(new Event('loadedmetadata'))
    await flush()
    clickButton(root, '调整片段')
    await flush()
    await enterTime(root, '开始时间', '20')
    clickButton(root, '仅分析画面')
    await flush()
    await enterTime(root, '开始时间', '10')
    startButton(root).click()
    await flush()
    expect(runJob).toHaveBeenCalledOnce()
    const [job] = vi.mocked(runJob).mock.calls[0]
    expect(job.mediaRange).toEqual(old.mediaRange)
    expect(job.steps.map((s) => s.id)).toEqual(['organize'])
    expect(job.transcript).toBeFalsy()
  } finally {
    preview.mockRestore()
  }
})

it.each(['mp4', 'mp3'])('选择片段、收起、返回后改选不复用旧转写（%s）', async (ext) => {
  const { root, pick, config } = await mount()
  config.services.asr.apiKey = 'test'
  const preview = vi.spyOn(videoFrames, 'previewVideoFrames').mockResolvedValue(undefined)
  try {
    await openClip(root, pick, ext)
    const enter = (label: string, value: string) => enterTime(root, label, value)
    await enter('开始时间', '00:12')
    await enter('结束时间', '00:10')
    expect(startButton(root).disabled).toBe(true)
    await enter('结束时间', '00:42')
    clickButton(root, '收起')
    await flush()
    expect(root.textContent).toContain('已选择 00:12 至 00:42，共 30 秒')
    const fail = async () => {
      vi.mocked(runJob).mockImplementationOnce(async (job) => {
        job.steps[0].status = job.steps[1].status = 'done'
        job.transcript = '原片段'
        throw new Error('整理失败')
      })
      startButton(root).click()
      await vi.waitFor(() => expect(root.textContent).toContain('返回修改'))
      clickButton(root, '返回修改')
      await flush()
      return vi.mocked(runJob).mock.calls.at(-1)![0]
    }
    const first = await fail()
    expect(toDraft(first).data.job.mediaRange).toEqual({ start: 12, end: 42 })
    expect(await fail()).toBe(first)
    clickButton(root, '调整片段')
    await flush()
    await enter('开始时间', '00:25')
    const second = await fail()
    expect(second).not.toBe(first)
    expect(second.mediaRange).toEqual({ start: 25, end: 42 })
    clickButton(root, '调整片段')
    await flush()
    clickButton(root, '恢复全部')
    await flush()
    expect((await fail()).mediaRange).toBeUndefined()
  } finally {
    preview.mockRestore()
  }
})

it('视频补充文字改动后保留转写和已选画面，提取内容排除补充文字', async () => {
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  const read = vi.spyOn(videoFrames, 'readVideoFrames').mockResolvedValue([{ time: 1, url: 'test' }])
  try {
    pick('测试.mp4')
    await flush()
    root.querySelector<HTMLInputElement>('.frame-option input')!.click()
    pasteText('作者补充')
    await flush()
    const start = async () => {
      vi.mocked(runJob).mockImplementationOnce(async (job, context) => {
        if (context.readVideoFrames) await context.readVideoFrames(context.cancel, '要点提炼')
        job.steps[0].status = job.steps[1].status = 'done'
        job.steps[2].status = 'failed'
        job.transcript = '转写原话'
        throw new Error('整理失败')
      })
      root.querySelector<HTMLButtonElement>('.start')!.click()
      await vi.waitFor(() => expect(root.textContent).toContain('返回修改'))
      clickButton(root, '返回修改')
      await flush()
    }
    await start()
    const job = vi.mocked(runJob).mock.calls[0][0]
    expect(job.supplement).toBe('作者补充')
    const input = root.querySelector<HTMLTextAreaElement>('#post-input')!
    input.value = '新的简介'
    input.dispatchEvent(new Event('input'))
    await flush()
    await start()
    expect(vi.mocked(runJob).mock.calls[1][0]).toBe(job)
    expect(job.supplement).toBe('新的简介')
    expect(read).toHaveBeenCalledOnce()
    clickButton(root, '提取内容')
    await flush()
    const preserved = root.querySelector<HTMLTextAreaElement>('#post-input')!
    expect(preserved.readOnly).toBe(true)
    expect(preserved.value).toBe('新的简介')
    await start()
    expect(job.supplement).toBeFalsy()
    expect(toDraft(job).data.job.postDraft?.text).toBe('新的简介')
    expect(job.transcript).toBe('转写原话')
  } finally {
    read.mockRestore()
  }
})

it('关闭原帖文字后只处理图片，草稿恢复仍可重新开启并找回文字', async () => {
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'isolated-vision'
  pick('配图.png')
  await flush()
  expect(root.querySelectorAll('[role="switch"]')).toHaveLength(1)
  expect(aiSwitch(root).checked).toBe(true)
  expect(root.querySelector('#post-text')?.hasAttribute('inert')).toBe(true)
  clickButton(root, '补充文字')
  await flush()
  const field = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充文字"]')!
  expect(document.activeElement).toBe(field)
  expect(root.querySelector('[role="menu"]')).toBeNull()
  field.value = '作者补充的活动时间'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flush()
  root.querySelector<HTMLButtonElement>('[aria-label="收起补充文字"]')!.click()
  await flush()
  pick('配图2.png')
  await flush()
  expect(field.disabled).toBe(true)
  expect(root.querySelector('.mode.on')?.textContent?.trim()).toBe('视觉收藏')
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  const job = vi.mocked(runJob).mock.calls[0][0]
  expect(job.transcript).toBeFalsy()
  const { data, files } = toDraft(job)
  app?.unmount()
  document.body.replaceChildren()
  vi.mocked(loadDraft).mockResolvedValueOnce({ data, files: Object.fromEntries(files.map((f) => [f.name, f.blob])) })
  const { root: restored } = await mount()
  clickButton(restored, '继续')
  await vi.waitFor(() => expect(restored.textContent).toContain('返回修改'))
  clickButton(restored, '返回修改')
  await flush()
  expect(restored.querySelector('#post-text')?.hasAttribute('inert')).toBe(true)
  clickButton(restored, '恢复补充文字')
  await flush()
  expect(restored.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充文字"]')?.value).toBe(
    '作者补充的活动时间',
  )
})

it('多图切换提取内容时保留提示行和已展开的原帖文字，返回可继续编辑', async () => {
  const { root, pickFiles } = await mount()
  pickFiles(['一.png', '二.png'].map((name) => new File([], name, { type: 'image/png' })))
  await flush()
  const hint = root.querySelector('.material-tools .hint')
  expect(hint?.textContent).toContain('拖动排序')
  clickButton(root, '提取内容')
  await flush()
  expect(root.querySelector('.material-tools .hint')).toBe(hint)
  expect(root.querySelector('.supplement')?.hasAttribute('inert')).toBe(true)
  expect(root.querySelector('.mode-summary')?.textContent).toBe('逐张提取文字')
  clickButton(root, '视觉收藏')
  await flush()
  clickButton(root, '补充文字')
  await flush()
  const input = root.querySelector<HTMLTextAreaElement>('#post-input')!
  input.value = '原帖'
  input.dispatchEvent(new Event('input'))
  clickButton(root, '提取内容')
  await flush()
  expect(input.readOnly).toBe(true)
  expect(root.querySelector('.post-label')?.textContent).toContain('本次提取不使用')
  clickButton(root, '原文精修')
  await flush()
  expect(root.querySelector('#post-input')).toBe(input)
  expect(input.readOnly).toBe(false)
  expect(input.value).toBe('原帖')
})

it('多图不常驻推荐语，调整顺序后按画面上的顺序处理', async () => {
  const { root, pickFiles, config } = await mount()
  config.services.vision.apiKey = 'isolated-vision'
  pickFiles(['下.png', '上.png'].map((name) => new File([], name, { type: 'image/png' })))
  await flush()
  expect(root.textContent).not.toContain('连成一篇')
  expect(root.textContent).not.toContain('添加正文')
  expect(root.textContent).not.toContain('结合原帖文字整理')
  clickButton(root, '原文精修')
  const thumbs = () => [...root.querySelectorAll<HTMLButtonElement>('.thumb-region')]
  thumbs()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }))
  await flush()
  expect(thumbs().map((b) => b.querySelector('img')?.alt)).toEqual(['上.png', '下.png'])
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  await flush()
  const job = vi.mocked(runJob).mock.calls[0][0]
  expect(job.images?.map((img) => img.file.name)).toEqual(['上.png', '下.png'])
  expect(job.mode).toBe('原文精修')
})

it('图片的提取内容可框选识别范围，开始处理时随任务带上选区', async () => {
  const { root, pickFiles, config } = await mount()
  config.services.vision.apiKey = 'isolated-vision'
  pickFiles([new File([], '聊天.png', { type: 'image/png' }), new File([], '白板.png', { type: 'image/png' })])
  await flush()
  const extractMode = [...root.querySelectorAll<HTMLButtonElement>('.mode')].find(
    (button) => button.textContent?.trim() === '提取内容',
  )
  if (!extractMode) throw new Error('图片缺少提取内容模式')
  extractMode.click()
  await flush()
  const regions = root.querySelectorAll<HTMLButtonElement>('.thumb-region')
  expect(regions).toHaveLength(2)
  regions[0].click()
  await flush()
  const img = document.querySelector<HTMLImageElement>('.dialog .frame img')
  const stage = document.querySelector<HTMLElement>('.dialog .stage')
  if (!img || !stage) throw new Error('框选浮层没有打开')
  Object.defineProperties(stage, { clientWidth: { value: 600 }, clientHeight: { value: 500 } })
  Object.defineProperties(img, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } })
  img.dispatchEvent(new Event('load'))
  await flush()
  expect(document.querySelector('.dialog h2')?.textContent).toBe('框选处理范围')
  const left = document.querySelector<HTMLButtonElement>('.dialog .handle.w')
  const done = document.querySelector<HTMLButtonElement>('.dialog .buttons button.primary')
  if (!left || !done) throw new Error('缺少框选控件')
  expect(document.querySelector('.dialog .thumbs')).toBeNull()
  expect(left.hasAttribute('title')).toBe(false)
  expect(done.textContent).toBe('完成')
  left.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
  done.click()
  await flush()
  expect(root.querySelector('.thumb-region .region-mark')?.textContent).toBe('已框选')
  window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'Enter' }))
  await flush()
  const job = vi.mocked(runJob).mock.calls[0]?.[0]
  if (!job) throw new Error('没有开始处理')
  expect(job.mode).toBe('提取内容')
  expect(job.images?.[0].region).toEqual({ x: 10, y: 0, w: 390, h: 300 })
  expect(job.images?.[1].region).toBeNull()
})

it('连续导入按批次保序，坏图不占 12 张额度', async () => {
  const pending = deferred<ImageBitmap>()
  const decode = vi.mocked(createImageBitmap)
  decode.mockReturnValueOnce(pending.promise)
  const { root, pickFiles } = await mount()
  const files = (names: string[]) => names.map((name) => new File([], name, { type: 'image/png' }))
  pickFiles(files(['坏图.png', '首图.png']))
  pickFiles(files(Array.from({ length: 12 }, (_, i) => `追加-${i + 1}.png`)))
  expect(decode).toHaveBeenCalledTimes(1)
  pending.reject(new Error('无法解码'))
  await vi.waitFor(() => expect(root.querySelectorAll('.thumb img')).toHaveLength(12))
  expect([...root.querySelectorAll<HTMLImageElement>('.thumb img')].map((image) => image.alt)).toEqual([
    '首图.png',
    ...Array.from({ length: 11 }, (_, i) => `追加-${i + 1}.png`),
  ])
  expect(root.textContent).toContain('坏图.png')
  expect(root.textContent).toContain('追加-12.png')
})
it('长文的一段拆成两半后，做好一半就存进草稿，不等整条做完', async () => {
  const { root, pick } = await mount()
  pick('原文.txt')
  await flush()
  vi.mocked(runJob).mockImplementationOnce(async (job, ctx) => {
    ctx.onUpdate()
    const before = vi.mocked(saveDraft).mock.calls.length
    job.chunkPlan = { target: 3000, sizes: [2, 2], halves: { '第 1/2 段': ['skip'] } }
    ctx.onUpdate()
    expect(saveDraft).toHaveBeenCalledTimes(before + 1)
    ctx.onUpdate()
    expect(saveDraft).toHaveBeenCalledTimes(before + 1)
    const { AppError } = await import('../core/errors')
    throw new AppError('cancelled', '已取消')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('.start')?.disabled).toBe(false))
  await expect(vi.mocked(runJob).mock.results[0].value).rejects.toMatchObject({ code: 'cancelled' })
})
it.each(['request', 'source', 'unchanged'] as const)('重新开始时按 %s 判断是否重用整理结果', async (change) => {
  const { root, pick } = await mount()
  pick('原文.txt')
  await flush()
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    job.chunkResults = { 0: 'skip' }
    job.chunkPlan = { target: 3000, sizes: [2, 2] }
    job.steps[0].status = 'done'
    const { AppError } = await import('../core/errors')
    throw new AppError('cancelled', '已取消')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('.start')?.disabled).toBe(false))
  if (change !== 'unchanged') {
    const input = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      change === 'request' ? 'textarea' : 'input[placeholder^="粘贴来源链接"]',
    )!
    input.value = change === 'request' ? '只保留结论' : 'https://example.com/source'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
  }
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    expect(job.transcript).toBe('测试正文')
    expect(job.chunkResults).toEqual(change === 'unchanged' ? { 0: 'skip' } : undefined)
    expect(job.steps[0].status).toBe(change === 'unchanged' ? 'done' : 'pending')
    throw new Error('测试结束')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(vi.mocked(runJob)).toHaveBeenCalledTimes(2))
  await expect(vi.mocked(runJob).mock.results[1].value).rejects.toThrow('测试结束')
})

it('草稿恢复后返回修改仍保留图片框选范围', async () => {
  const { newImageJob } = await import('../core/pipeline')
  const file = new File(['image'], '图.png', { type: 'image/png' })
  const region = { x: 4, y: 8, w: 60, h: 40 }
  const { data } = toDraft({ ...newImageJob([{ file, region }], '提取内容'), transcript: '原帖子正文' })
  vi.mocked(loadDraft).mockResolvedValueOnce({ data, files: { 'image-0': file } })
  const { root } = await mount()
  const click = (label: string) =>
    [...root.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)?.click()
  click('继续')
  await vi.waitFor(() => expect(root.textContent).toContain('返回修改'))
  click('返回修改')
  await flush()
  expect(root.querySelector('.region-mark')?.textContent).toBe('已框选')
  expect(root.querySelector('[aria-haspopup="menu"]')).toBeNull()
  expect(root.querySelector<HTMLTextAreaElement>('#post-input')?.readOnly).toBe(true)
  expect(root.querySelector('.post-label')?.textContent).toContain('本次提取不使用')
  clickButton(root, '原文精修')
  await flush()
  expect(root.querySelector('#post-text')?.hasAttribute('inert')).toBe(false)
  expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="补充文字"]')?.value).toBe('原帖子正文')
})

it('导入笔记保留原笔记作者和导入笔记方式，取消后再次开始沿用同一任务', async () => {
  const { root, pick } = await mount()
  pick('设计规范.md', Promise.resolve(bytes('# 自带标题\n\n原样正文')))
  await flush()
  const importBtn = [...root.querySelectorAll<HTMLButtonElement>('.mode')].find(
    (b) => b.textContent?.trim() === '导入笔记',
  )
  if (!importBtn) throw new Error('缺少导入笔记按钮')
  importBtn.click()
  await flush()

  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    expect(job.mode).toBe('导入笔记')
    expect(job.author).toBe('原作者')
    expect(job.source).toBe('https://example.com/note')
    const { AppError } = await import('../core/errors')
    throw new AppError('cancelled', '已取消')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('.start')?.disabled).toBe(false))

  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    expect(job.mode).toBe('导入笔记')
    expect(job.author).toBe('原作者')
    throw new Error('测试结束')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(2))
  expect(prepareImportNote).toHaveBeenCalledTimes(1)
})

it('选了导入笔记后再换放非 Markdown 文件，自动取消导入笔记选中态', async () => {
  const { root, pick } = await mount()
  pick('原稿.md', Promise.resolve(bytes('# 标题\n\n正文')))
  await flush()
  const findImport = () =>
    [...root.querySelectorAll<HTMLButtonElement>('.mode')].find((b) => b.textContent?.trim() === '导入笔记')!
  findImport().click()
  await flush()
  expect(findImport().classList.contains('on')).toBe(true)

  pick('纯文本.txt', Promise.resolve(bytes('一段普通文字')))
  await flush()
  expect(findImport()).toBeUndefined()
  expect(root.querySelector('.mode.on')?.textContent?.trim()).toBe('原文精修')

  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    expect(job.imported).toBeUndefined()
    expect(job.mode).toBe('原文精修')
    throw new Error('测试结束')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(1))
  expect(prepareImportNote).not.toHaveBeenCalled()
})

it('视频提取只接受标题和分段要求，切回提炼仍保留原要求', async () => {
  const { root, pick } = await mount()
  pick('录屏.mp4')
  await flush()
  const input = root.querySelector<HTMLTextAreaElement>('textarea[maxlength]')!
  input.value = '只写结论'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  clickButton(root, '提取内容')
  await flush()
  expect(root.querySelector<HTMLTextAreaElement>('textarea[maxlength]')!.placeholder).toContain('保留完整转写')
  expect(root.querySelector<HTMLTextAreaElement>('textarea[maxlength]')!.value).toBe('')
  clickButton(root, '要点提炼')
  await flush()
  expect(root.querySelector<HTMLTextAreaElement>('textarea[maxlength]')!.value).toBe('只写结论')
})

it.each(['演示.mp4', '采访.m4a'])(
  '%s 选提取内容时，只配了语音转写服务就能开始处理，不强制要求文字服务',
  async (name) => {
    const { root, pick, config } = await mount()
    config.services.text.apiKey = ''
    config.services.asr.apiKey = 'asr-only'
    pick(name)
    await flush()
    const extractBtn = [...root.querySelectorAll<HTMLButtonElement>('.mode')].find(
      (b) => b.textContent?.trim() === '提取内容',
    )
    if (!extractBtn) throw new Error(name + ' 缺少提取内容按钮')
    extractBtn.click()
    await flush()
    expect(root.querySelector('textarea')).toBeNull()
    const button = root.querySelector<HTMLButtonElement>('.actions .primary')!
    expect(button.textContent).toContain('开始处理')
    expect(button.disabled).toBe(false)
  },
)

it('提取录音时保留模式，换一段录音不会发送补充文字或画面', async () => {
  const { root, config, pick } = await mount()
  config.services.asr.apiKey = 'asr-only'
  pick('采访.mp3')
  await flush()
  clickButton(root, '提取内容')
  await flush()
  pick('会议.wav')
  await flush()
  expect(root.querySelector('.mode.on')?.textContent?.trim()).toBe('提取内容')
  expect(root.querySelector('.modes')?.textContent).not.toContain('视觉收藏')
  clickButton(root, '要点提炼')
  await flush()
  pasteText('不发送的会议说明')
  await flush()
  clickButton(root, '提取内容')
  await flush()
  startButton(root).click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledOnce())
  const [job, context] = vi.mocked(runJob).mock.calls[0]
  expect(job).toMatchObject({ type: '音频', mode: '提取内容', fileName: '会议.wav' })
  expect(job.postDraft?.text).toBe('不发送的会议说明')
  expect(job.supplement).toBe('')
  expect(context.readVideoFrames).toBeUndefined()
})

it('导入笔记含本地图片时弹窗提示，点取消停留原页，点继续导入后开始处理', async () => {
  const { root, pick } = await mount()
  const body = '![图一](assets/a.png)\n\n![[assets/a.png]] ![[assets/b.svg|240]]'
  vi.mocked(prepareImportNote).mockResolvedValueOnce({
    body,
    source: '',
    author: '',
    facts: { title: '标题', tags: [], keywords: [] },
  })
  pick('含图笔记.md', Promise.resolve(bytes('---\ncover: "![[封面.png]]"\n---\n# 标题\n\n' + body)))
  await flush()
  const importBtn = [...root.querySelectorAll<HTMLButtonElement>('.mode')].find(
    (b) => b.textContent?.trim() === '导入笔记',
  )!
  importBtn.click()
  await flush()

  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  const dialog = root.querySelector<HTMLElement>('[role="alertdialog"]')
  if (!dialog) throw new Error('缺少本地图片提示弹窗')
  expect(dialog.textContent).toContain('本地图片无法导入')
  expect(dialog.textContent).toContain(
    'Markdown 文件仅包含图片链接，未附带图片文件，其中的 2 张本地图片导入后将无法显示。',
  )
  expect([...dialog.querySelectorAll<HTMLButtonElement>('button')].map((b) => b.textContent?.trim())).toEqual([
    '取消',
    '继续导入',
  ])

  // 点「取消」只关弹窗，不开始处理
  ;[...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '取消')!.click()
  await flush()
  expect(root.querySelector('[role="alertdialog"]')).toBeNull()
  expect(runJob).not.toHaveBeenCalled()

  // 再点「开始处理」→「继续导入」→ 开始处理
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    expect(job.mode).toBe('导入笔记')
    throw new Error('测试结束')
  })
  ;[...root.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
    .find((b) => b.textContent?.trim() === '继续导入')!
    .click()
  await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(1))
  expect(prepareImportNote).toHaveBeenCalledTimes(1)
})

function clickButton(root: HTMLElement, label: string) {
  const btn = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!btn) throw Error('缺少按钮' + label)
  btn.click()
}
it('新增音频沿用所选文件回听，未勾选保留录音时保存要点只附原文且不再调转写', async () => {
  const { root, config, pickFiles } = await mount()
  config.services.asr.apiKey = 'test'
  const file = new File(['x'], '课堂.mp3', { type: 'audio/mpeg' })
  pickFiles([file])
  await flush()
  clickButton(root, '要点提炼')
  await flush()
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    job.transcript = '一段原话。'
    job.timing = [{ from: 0, to: 5, start: 1, end: 3 }]
    job.steps.forEach((s) => (s.status = 'done'))
    job.draft = {
      title: '课堂',
      summary: '',
      domainId: OTHER_DOMAIN_ID,
      tags: [],
      keywords: [],
      image_captions: [],
      body: job.transcript,
    }
  })
  startButton(root).click()
  await vi.waitFor(() => expect(root.querySelector('.confirm audio')).not.toBeNull())
  const audio = root.querySelector('audio')!
  const url = vi.mocked(URL.createObjectURL)
  const index = url.mock.results.findIndex((r) => r.value === audio.getAttribute('src'))
  expect(url.mock.calls[index]?.[0]).toBe(file)
  Object.defineProperty(audio, 'duration', { value: 5 })
  audio.dispatchEvent(new Event('loadedmetadata'))
  await flush()
  vi.spyOn(audio, 'play').mockResolvedValue()
  root.querySelector<HTMLButtonElement>('.cue-time')!.click()
  expect(audio.currentTime).toBeCloseTo(0.94)
  root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await flush()
  const dialog = root.querySelector<HTMLElement>('[role=alertdialog]')!
  expect(dialog.textContent).toContain('保留原音频')
  expect(dialog.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false)
  expect(writeNote).not.toHaveBeenCalled()
  expect(writeAttachment).not.toHaveBeenCalled()
  clickButton(dialog, '保存')
  await vi.waitFor(() => expect(writeNote).toHaveBeenCalledOnce())
  expect(writeAttachment).toHaveBeenCalledOnce()
  expect(vi.mocked(writeAttachment).mock.calls[0][2]).toMatch(/-原文\.txt$/)
  expect(runJob).toHaveBeenCalledOnce()
})

it('首次整理补上来源后可从草稿恢复，保存采用最后输入的链接且不重新整理', async () => {
  const job = newJob('摄影.mp3', '音频', '要点提炼')
  job.steps.forEach((step) => (step.status = 'done'))
  job.transcript = '原文'
  job.supplement = '补充说明'
  job.collection = collectionSnapshot(defaultConfig())
  job.draft = {
    title: '摄影',
    domainId: OTHER_DOMAIN_ID,
    tags: [],
    keywords: [],
    summary: '',
    body: '正文',
    image_captions: [],
  }
  async function resume(draft: Pipeline.Job) {
    vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(draft).data, files: {} })
    const { root } = await mount()
    clickButton(root, '继续')
    await flush()
    return root
  }
  async function change(root: HTMLElement, action: string, url: string) {
    clickButton(root, action)
    await flush()
    const input = root.querySelector<HTMLInputElement>('.link-text input')!
    input.value = url
    input.dispatchEvent(new Event('input'))
    await flush()
  }
  const first = await resume(job)
  await change(first, '添加来源链接', ' https://example.com/first  ')
  clickButton(first, '确定')
  await flush()
  const saved = vi.mocked(saveDraft).mock.lastCall![0]
  expect(saved.source).toBe('https://example.com/first')
  app?.unmount()
  const restored = await resume(saved)
  expect(restored.querySelector('audio')).toBeNull()
  expect(restored.querySelector('.facts')?.textContent).toContain('分析依据语音转写与补充文字')
  expect(restored.querySelector('.link-text a')?.getAttribute('href')).toBe('https://example.com/first')
  await change(restored, '编辑', 'https://example.com/final')
  restored.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await vi.waitFor(() => expect(writeNote).toHaveBeenCalledOnce())
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain('source: "https://example.com/final"')
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain('语音转写与补充文字')
  expect(runJob).not.toHaveBeenCalled()
})

it('旧草稿未确认放弃不能被新任务替换', async () => {
  const old = newTextJob('甲.txt', '原文', '原文精修')
  old.steps[0].status = 'done'
  old.draft = { title: '甲', body: '正文', domainId: 1, tags: [], keywords: [], image_captions: [], summary: '' }
  old.edits = { ...old.draft, body: '用户修改过的正文' }
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, pick } = await mount()
  expect(root.textContent).toContain('甲.txt')
  pick('乙.txt')
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(saveDraft).not.toHaveBeenCalled()
})
it('导入途中换文件不应送出先前文件', async () => {
  const wait = deferred<Awaited<ReturnType<typeof prepareImportNote>>>()
  vi.mocked(prepareImportNote).mockReturnValueOnce(wait.promise)
  const { root, pick } = await mount()
  pick('旧.md')
  await flush()
  clickButton(root, '导入笔记')
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  expect(prepareImportNote).toHaveBeenCalledTimes(1)
  pick('新.txt')
  await flush()
  expect(root.textContent).toContain('新.txt')
  wait.resolve({ body: '旧内容', source: '', author: '', facts: { title: '旧标题', tags: [], keywords: [] } })
  await flush()
  expect(runJob).not.toHaveBeenCalled()
})
it('无声视频草稿重新选择文件前不应删除手写内容', async () => {
  const old = newJob('画面.mp4', '视频', '视觉收藏')
  old.steps.forEach((s) => (s.status = 'done'))
  old.transcript = ''
  old.draft = { title: '甲', body: '', domainId: 1, tags: [], keywords: [], image_captions: [], summary: '' }
  old.edits = { ...old.draft, body: '用户手写的内容' }
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root } = await mount()
  clickButton(root, '继续')
  await flush()
  expect(root.textContent).toContain('请重新导入')
  expect(clearDraft).not.toHaveBeenCalled()
})

it('视频画面默认关闭，只在支持的方式下出现，换文件后重新选择', async () => {
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  config.services.asr.apiKey = 'test'
  config.services.text.apiKey = ''
  pick('演示.mp4')
  await flush()
  const toggle = () => root.querySelector<HTMLInputElement>('.frame-option input')
  expect(toggle()?.checked).toBe(false)
  toggle()!.click()
  await flush()
  expect(root.querySelector('.actions .primary')?.textContent).toContain('开始处理')
  config.services.asr.apiKey = ''
  await flush()
  expect(root.querySelector('.actions .primary')?.textContent).toContain('开始处理')
  config.services.asr.apiKey = 'test'
  expect([...root.querySelectorAll('.mode')].every((button) => button.hasAttribute('title'))).toBe(true)
  clickButton(root, '视觉收藏')
  await flush()
  expect(toggle()?.checked).toBe(false)
  expect(toggle()?.getAttribute('role')).toBe('switch')
  expect(toggle()?.closest('label')?.title).toContain('补充语音中没有提到的信息')
  toggle()!.click()
  await flush()
  expect(root.querySelector('.actions .primary')?.textContent).toContain('开始处理')
  clickButton(root, '原文精修')
  await flush()
  expect(toggle()).toBeNull()
  clickButton(root, '视觉收藏')
  await flush()
  expect(toggle()?.checked).toBe(false)
  toggle()!.click()
  root.querySelector<HTMLButtonElement>('[aria-label="移除文件"]')!.click()
  await flush()
  pick('新视频.mp4')
  await flush()
  expect(toggle()?.checked).toBe(false)
  clickButton(root, '视觉收藏')
  await flush()
  expect(toggle()?.checked).toBe(false)
})

it('视频缺转写时可以只选画面，选择和撤销都不启动处理，之后补配转写也不改变本次范围', async () => {
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  config.services.text.apiKey = ''
  pick('示范.mp4')
  await flush()
  const video = root.querySelector('video')!
  Object.defineProperty(video, 'duration', { value: 168 })
  video.dispatchEvent(new Event('loadedmetadata'))
  expect(root.querySelector('.service-hint')?.textContent).toContain('未配置语音转写，无法生成转写稿。')
  clickButton(root, '仅分析画面')
  await flush()
  expect(startButton(root).textContent).toContain('开始处理')
  expect(root.querySelector<HTMLInputElement>('.frame-option input')!.checked).toBe(true)
  clickButton(root, '撤销')
  await flush()
  expect(startButton(root).textContent).toContain('去配置服务')
  expect(root.querySelector<HTMLInputElement>('.frame-option input')!.checked).toBe(false)
  clickButton(root, '仅分析画面')
  config.services.asr.apiKey = 'test'
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  startButton(root).click()
  await flush()
  const [job, context] = vi.mocked(runJob).mock.calls[0]
  expect(job.steps.map((s) => s.id)).toEqual(['organize'])
  expect(job.duration).toBe(168)
  expect(context.readVideoFrames).toBeTypeOf('function')
})

it('仅按语音整理关闭画面，撤销还原开关，处理时不提供取帧入口', async () => {
  const { root, pick, config } = await mount()
  config.services.asr.apiKey = 'test'
  pick('访谈.mp4')
  await flush()
  const toggle = root.querySelector<HTMLInputElement>('.frame-option input')!
  toggle.click()
  await flush()
  clickButton(root, '仅按语音整理')
  await flush()
  expect(toggle.checked).toBe(false)
  clickButton(root, '撤销')
  await flush()
  expect(toggle.checked).toBe(true)
  clickButton(root, '仅按语音整理')
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  startButton(root).click()
  await flush()
  const [job, context] = vi.mocked(runJob).mock.calls[0]
  expect(job.steps.map((s) => s.id)).toEqual(['extract', 'transcribe', 'organize'])
  expect(context.readVideoFrames).toBeUndefined()
})

it('切换模式、换文件或关闭 AI 后不沿用本次仅画面选择，音频不提供画面入口', async () => {
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  pick('视频.mp4')
  await flush()
  clickButton(root, '仅分析画面')
  await flush()
  clickButton(root, '原文精修')
  await flush()
  expect(root.querySelector('.actions')?.textContent).not.toContain('仅分析画面')
  clickButton(root, '要点提炼')
  await flush()
  clickButton(root, '仅分析画面')
  await flush()
  aiSwitch(root).click()
  await flush()
  aiSwitch(root).click()
  await flush()
  expect(startButton(root).textContent).toContain('去配置服务')
  clickButton(root, '仅分析画面')
  await flush()
  root.querySelector<HTMLButtonElement>('[aria-label="移除文件"]')!.click()
  await flush()
  pick('录音.mp3')
  await flush()
  expect(root.querySelector('.actions')?.textContent).not.toContain('仅分析画面')
  expect(startButton(root).textContent).toContain('去配置服务')
})

it('仅分析画面的草稿重新导入后等待确认，重新开始也不处理声音', async () => {
  const old = newFrameJob('演示.mp4', '要点提炼')
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  config.services.asr.apiKey = 'test'
  clickButton(root, '继续')
  await flush()
  pick('演示.mp4')
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  expect(root.querySelector('.actions')?.textContent).toContain('不转写语音')
  startButton(root).click()
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0].steps.map((s) => s.id)).toEqual(['organize'])
})

it('恢复仅画面草稿时切换到原文精修，延迟返回的标签不能覆盖新选择或绕过缺转写检查', async () => {
  const old = newFrameJob('演示.mp4', '要点提炼')
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  const pending = deferred<string[]>()
  vi.mocked(listVaultTags).mockReturnValueOnce(pending.promise)
  clickButton(root, '继续')
  await flush()
  pick('演示.mp4')
  await flush()
  clickButton(root, '原文精修')
  pending.resolve([])
  await flush()
  expect(root.querySelector('.actions')?.textContent).toContain('未配置语音转写')
  startButton(root).click()
  await flush()
  expect(runJob).not.toHaveBeenCalled()
})

it('已部分转写的原视频续做时缺密钥先配置，不丢进度，也不允许改成仅画面', async () => {
  const old = newJob('分享.mp4', '视频', '要点提炼')
  old.transcribedChunks = ['第一段原文。']
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  clickButton(root, '继续')
  await flush()
  pick('分享.mp4')
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  expect(startButton(root).textContent).toContain('去配置服务')
  expect(root.querySelector('.actions')?.textContent).not.toContain('仅分析画面')
  config.services.asr.apiKey = 'test'
  await flush()
  startButton(root).click()
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0].transcribedChunks).toEqual(['第一段原文。'])
})

it('恢复视频后不自动发送画面，重新勾选可复用转写', async () => {
  const old = newJob('演示.mp4', '视频', '要点提炼')
  old.frameTimes = [1.11]
  old.transcript = '已经完成的转写'
  old.steps[0].status = old.steps[1].status = 'done'
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, pick, config } = await mount()
  config.services.vision.apiKey = 'test'
  clickButton(root, '继续')
  await flush()
  pick('演示.mp4')
  await flush()
  expect(runJob).not.toHaveBeenCalled()

  const input = root.querySelector<HTMLInputElement>('.frame-option input')!
  expect(input.checked).toBe(false)
  input.click()
  await flush()
  root.querySelector<HTMLButtonElement>('.actions .primary')!.click()
  await flush()
  const [job, context] = vi.mocked(runJob).mock.calls[0]
  expect(job.transcript).toBe(old.transcript)
  expect(context.readVideoFrames).toBeTypeOf('function')
})

it.each(['音频', '视频'] as const)(
  '无原文件的%s草稿续做时取消，保留转写和继续入口，不让新内容直接覆盖',
  async (type) => {
    const old = newJob(type === '音频' ? '采访.m4a' : '课程.mp4', type, '要点提炼')
    old.steps[0].status = old.steps[1].status = 'done'
    old.transcript = '已经转写的会议内容。'
    old.mediaRange = { start: 10, end: 42 }
    old.supplement = '待核对的细节'
    old.source = 'https://example.com/meeting'
    old.request = '整理成会议记录'
    vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
    const { root } = await mount()
    const { AppError } = await import('../core/errors')
    vi.mocked(runJob).mockImplementationOnce(async (job, ctx) => {
      await new Promise<void>((resolve) => ctx.cancel.addEventListener('abort', () => resolve(), { once: true }))
      job.costMissed = true
      job.steps[2].status = 'failed'
      throw new AppError('cancelled', '已取消')
    })
    clickButton(root, '继续')
    await flush()
    clickButton(root, '取消')
    await flush()
    expect(root.querySelector('.draft-line')?.textContent).toContain(old.fileName)
    expect(root.querySelector('.drop')).not.toBeNull()
    expect(root.querySelector<HTMLInputElement>('.link-input input')?.value).toBe('')
    expect(vi.mocked(saveDraft).mock.calls.at(-1)?.[0].transcript).toBe(old.transcript)
    clickButton(root, '放弃草稿')
    pasteText('新的内容')
    await flush()
    startButton(root).click()
    await flush()
    expect(runJob).toHaveBeenCalledOnce()
    expect(clearDraft).not.toHaveBeenCalled()
    expect(root.querySelector('.draft-line')?.textContent).toContain('确认放弃')
    clickButton(root, '继续')
    await flush()
    const resumed = vi.mocked(runJob).mock.calls[1][0]
    expect(resumed).toMatchObject({
      transcript: old.transcript,
      mediaRange: old.mediaRange,
      supplement: old.supplement,
      source: old.source,
      request: old.request,
      costMissed: true,
    })
    expect(resumed.steps.map((s) => s.status)).toEqual(['done', 'done', 'pending'])
  },
)

it.each(['要点提炼', '原文精修'])(
  '首段转写响应损坏后返回修改，原片重试保留漏计标记，更换文件时清除（%s）',
  async (mode) => {
    const { root, pick, config } = await mount()
    config.services.asr.apiKey = 'test'
    pick('会谈.m4a')
    await flush()
    vi.mocked(runJob).mockImplementationOnce(async (job) => {
      job.steps[0].status = 'done'
      job.steps[1].status = 'failed'
      job.wavChunks = [new Blob(['first'])]
      job.costMissed = job.costUnknown = true
      throw new Error('转写响应损坏')
    })
    startButton(root).click()
    await flush()
    clickButton(root, '返回修改')
    await flush()
    clickButton(root, mode)
    await flush()
    startButton(root).click()
    await flush()
    const retry = vi.mocked(runJob).mock.calls[1][0]
    expect(retry.mode).toBe(mode)
    expect(retry.costMissed).toBe(true)
    expect(retry.costUnknown).toBe(true)
    clickButton(root, '返回修改')
    await flush()
    root.querySelector<HTMLButtonElement>('[aria-label=移除文件]')!.click()
    await flush()
    pick('另一场.m4a')
    await flush()
    startButton(root).click()
    await flush()
    expect(vi.mocked(runJob).mock.calls[2][0].costMissed).toBeUndefined()
  },
)

it('分段转写中断后返回修改并切换模式，保留已付款的段', async () => {
  const { root, pick, config } = await mount()
  config.services.asr.apiKey = 'test'
  pick('教程.mp4')
  await flush()
  clickButton(root, '要点提炼')
  await flush()
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    job.steps[0].status = 'done'
    job.steps[1].status = 'failed'
    job.transcribedChunks = ['第一段']
    job.wavChunks = [new Blob(), new Blob(['second'])]
    throw new Error('第二段中断')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(root.textContent).toContain('返回修改'))
  clickButton(root, '返回修改')
  await flush()
  clickButton(root, '提取内容')
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  const [job] = vi.mocked(runJob).mock.calls[1]
  expect(job.mode).toBe('提取内容')
  expect(job.transcribedChunks).toEqual(['第一段'])
  expect(job.wavChunks?.[1].size).toBe(6)
})

it.each(['已经完成的教程转写，返回修改整理方式后也不应再次发送音频。', '简短口播'])(
  '视频整理失败返回修改，切换提取内容复用转写，换文件重新转写（%s）',
  async (transcript) => {
    const { root, pick, config } = await mount()
    config.services.asr.apiKey = 'test'
    config.services.vision.apiKey = 'test'
    pick('教程.mp4')
    await flush()
    clickButton(root, '视觉收藏')
    await flush()
    root.querySelector<HTMLInputElement>('.frame-option input')!.click()
    vi.mocked(runJob).mockImplementationOnce(async (job) => {
      job.steps[0].status = job.steps[1].status = 'done'
      job.steps[2].status = 'failed'
      job.transcript = transcript
      job.frameTimes = [1.11]
      throw new Error('整理中断')
    })
    root.querySelector<HTMLButtonElement>('.start')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain('返回修改'))
    clickButton(root, '返回修改')
    await flush()
    clickButton(root, '提取内容')
    config.services.asr.apiKey = ''
    await flush()
    expect(root.querySelector('.start')!.textContent).toContain('开始处理')
    root.querySelector<HTMLButtonElement>('.start')!.click()
    await flush()
    const [job, context] = vi.mocked(runJob).mock.calls[1]
    expect(job.mode).toBe('提取内容')
    expect(job.transcript).toBe(transcript)
    expect(job.steps.map((s) => s.status)).toEqual(['done', 'done', 'pending'])
    expect(job.frameTimes).toBeUndefined()
    expect(context.readVideoFrames).toBeUndefined()
    clickButton(root, '返回修改')
    await flush()
    pick('其他.mp4')
    await flush()
    expect(root.textContent).toContain('未配置语音转写，无法生成转写稿。')
  },
)

it.each([
  [true, 258, undefined],
  [true, 356, true],
  [false, 119, undefined],
  [false, 120, true],
] as const)('视频按平台和时长选择解码路径（Mac %s，%i 秒）', async (isMac, seconds, preferred) => {
  const platform = await import('../shell/platform')
  const mac = vi.spyOn(platform, 'isMac', 'get').mockReturnValue(isMac)
  const win = vi.spyOn(platform, 'isWindows', 'get').mockReturnValue(!isMac)
  vi.stubGlobal('isTauri', true)
  try {
    const { root, pick, config } = await mount()
    config.services.asr.apiKey = 'test'
    pick('演示.mp4')
    await flush()
    const video = root.querySelector('video')!
    Object.defineProperty(video, 'duration', { value: seconds })
    video.dispatchEvent(new Event('loadedmetadata'))
    await flush()
    root.querySelector<HTMLButtonElement>('.actions .primary')!.click()
    await flush()
    expect(vi.mocked(runJob).mock.calls[0][1].systemAudio?.preferred).toBe(preferred)
  } finally {
    win.mockRestore()
    mac.mockRestore()
  }
})

it.each([
  [true, '讲座.m4a', true, 3625],
  [true, '讲座.M4A', true, 3625],
  [true, '播客.mp3', true, undefined],
  [true, '长录音.WAV', true, undefined],
  [false, '讲座.m4a', undefined, 3625],
] as const)(
  '选好录音后显示时长；Mac 的长录音优先走系统转换（Mac %s，%s）',
  async (isMac, name, preferred, expected) => {
    const platform = await import('../shell/platform')
    const mac = vi.spyOn(platform, 'isMac', 'get').mockReturnValue(isMac)
    const win = vi.spyOn(platform, 'isWindows', 'get').mockReturnValue(!isMac)
    const length = vi.spyOn(await import('../core/m4aDuration'), 'm4aAudioSeconds').mockResolvedValue(3625)
    const create = vi.spyOn(document, 'createElement')
    vi.stubGlobal('isTauri', true)
    try {
      const { root, pick, config } = await mount()
      config.services.asr.apiKey = 'test'
      pick(name)
      const probe = create.mock.results.find((r) => r.value instanceof HTMLAudioElement)!.value as HTMLAudioElement
      Object.defineProperty(probe, 'duration', { value: 3625 })
      probe.dispatchEvent(new Event('loadedmetadata'))
      await flush()
      expect(root.querySelector('.item-info')?.textContent).toContain('60:25')
      root.querySelector<HTMLButtonElement>('.actions .primary')!.click()
      await flush()
      const context = vi.mocked(runJob).mock.calls[0][1]
      expect(context.systemAudio?.preferred).toBe(preferred)
      expect(await context.audioSeconds).toBe(expected)
    } finally {
      create.mockRestore()
      length.mockRestore()
      win.mockRestore()
      mac.mockRestore()
    }
  },
)

it('换了录音以后，前一段迟到的时长不会显示出来', async () => {
  const create = vi.spyOn(document, 'createElement')
  const { root, pick } = await mount()
  pick('旧.mp3')
  const old = create.mock.results.find((r) => r.value instanceof HTMLAudioElement)!.value as HTMLAudioElement
  create.mockRestore()
  root.querySelector<HTMLButtonElement>('.item button[aria-label^="移除"]')?.click()
  await flush()
  pick('新.mp3')
  await flush()
  Object.defineProperty(old, 'duration', { value: 3625 })
  old.dispatchEvent(new Event('loadedmetadata'))
  await flush()
  expect(root.querySelector('.item-name')?.textContent).toBe('新.mp3')
  expect(root.querySelector('.item-info')?.textContent).not.toContain('60:25')
})

it('打不开的 HEIC 照片说明要转成 JPG，一次放几张也逐张说明', async () => {
  vi.mocked(createImageBitmap).mockRejectedValue(new Error('unsupported'))
  const { root, pickFiles } = await mount()
  // 系统不认识这个格式时，文件类型是空的
  pickFiles([new File(['a'], 'IMG_1.HEIC'), new File(['b'], 'IMG_2.heic', { type: 'image/heic' })])
  await flush()
  expect(root.textContent).toContain('「IMG_1.HEIC」导入失败：无法读取 HEIC 照片，请转为 JPG 后导入。')
  expect(root.textContent).toContain('「IMG_2.heic」导入失败：无法读取 HEIC 照片，请转为 JPG 后导入。')
})

it('立即开始时等待同一视频的元数据，再选系统解码', async () => {
  const platform = await import('../shell/platform')
  const mac = vi.spyOn(platform, 'isMac', 'get').mockReturnValue(true)
  vi.stubGlobal('isTauri', true)
  const create = vi.spyOn(document, 'createElement')
  try {
    const { root, pick, config } = await mount()
    config.services.asr.apiKey = 'test'
    pick('立即开始.mp4')
    const probe = create.mock.results.find((r) => r.value instanceof HTMLVideoElement)!.value as HTMLVideoElement
    await flush()
    root.querySelector<HTMLButtonElement>('.actions .primary')!.click()
    await flush()
    expect(runJob).not.toHaveBeenCalled()
    Object.defineProperties(probe, { duration: { value: 356 }, videoWidth: { value: 640 } })
    probe.dispatchEvent(new Event('loadedmetadata'))
    await flush()
    expect(vi.mocked(runJob).mock.calls[0][1].systemAudio?.preferred).toBe(true)
  } finally {
    create.mockRestore()
    mac.mockRestore()
  }
})

it('短口播画面整理失败后重开，补回视频可换模式且保留已有转写', async () => {
  const old = newJob('短片.mp4', '视频', '要点提炼')
  old.steps[0].status = old.steps[1].status = 'done'
  old.steps[2].status = 'failed'
  old.transcript = '看这里'
  old.frameTimes = []
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(old).data, files: {} })
  const { root, pick } = await mount()
  clickButton(root, '继续')
  await flush()
  expect(root.textContent).toContain('请重新导入')
  pick('短片.mp4')
  await flush()
  expect(runJob).not.toHaveBeenCalled()
  clickButton(root, '视觉收藏')
  await flush()
  root.querySelector<HTMLButtonElement>('.actions .primary')!.click()
  await flush()
  expect(vi.mocked(runJob).mock.calls[0][0].transcript).toBe('看这里')
  expect(vi.mocked(runJob).mock.calls[0][0].steps[1].status).toBe('done')
})

it('视频检测到声音时按模式提前提示配置，换文件不沿用结果', async () => {
  const probe = vi.spyOn(audioProbe, 'probeVideoSound').mockResolvedValueOnce(true).mockResolvedValue(false)
  const { root, pick, config, goSettings } = await mount()
  config.services.vision.apiKey = 'test'
  config.services.text.apiKey = ''
  pick('演示.mp4')
  await flush()
  root.querySelector<HTMLInputElement>('.frame-option input')!.click()
  await flush()
  clickButton(root, '去配置服务')
  expect(goSettings).toHaveBeenLastCalledWith(['asr'])
  clickButton(root, '视觉收藏')
  await flush()
  clickButton(root, '去配置服务')
  expect(goSettings).toHaveBeenLastCalledWith(['asr', 'text'])
  root.querySelector<HTMLButtonElement>('[aria-label="移除文件"]')!.click()
  await flush()
  pick('静音.mp4')
  await flush()
  clickButton(root, '视觉收藏')
  await flush()
  expect(root.querySelector('.start')?.textContent).toContain('开始处理')
  probe.mockRestore()
})

it.each([
  ['提取内容失败：先用原文进入确认页', '提取内容', true],
  ['要点提炼失败：正文要靠 AI，没有这个按钮', '要点提炼', false],
] as const)('%s', async (_name, mode, offered) => {
  const { root, pick } = await mount()
  pick('会议记录.txt')
  await flush()
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    job.mode = mode
    job.steps[0].status = 'failed'
    job.costMissed = true
    const { AppError } = await import('../core/errors')
    throw new AppError('balance', '文字整理余额不足，请充值后重试。')
  })
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await vi.waitFor(() => expect(root.textContent).toContain('文字整理余额不足'))
  expect(root.textContent).toContain('已发出的请求可能产生费用，未计入估算。')
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === '先用原文')
  expect(!!button).toBe(offered)
  if (!button) return
  button.click()
  await flush()
  await vi.waitFor(() =>
    expect(root.querySelector<HTMLInputElement>('input[aria-label="标题"], .title-input, .title')).toBeTruthy(),
  )
  expect(root.textContent).not.toContain('文字整理余额不足')
  expect(vi.mocked(runJob)).toHaveBeenCalledOnce()
})

const finishedDraft = () => ({
  title: '测试笔记',
  domainId: OTHER_DOMAIN_ID,
  tags: [],
  keywords: [],
  summary: '',
  body: '正文',
  image_captions: [],
})
const primaryKey = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key }))

it('在别的页面时整理完成会提示并可跳回，在本页不多提示', async () => {
  const { pick, state } = await mount()
  const done = deferred<void>()
  vi.mocked(runJob).mockImplementationOnce(async (job) => {
    await done.promise
    job.draft = finishedDraft()
  })
  pick('测试.txt')
  await flush()
  primaryKey('Enter')
  await flush()
  state.active = false
  await flush()
  done.resolve()
  await vi.waitFor(() => expect(current.value?.text).toBe('整理完成。'))
  expect(current.value?.action?.label).toBe('查看')
  expect(requestAttention).toHaveBeenCalledOnce()
})

it('停在已保存页时直接拖入新文件就开始下一条', async () => {
  const { root, pick } = await mount()
  vi.mocked(runJob).mockImplementationOnce(async (job) => void (job.draft = finishedDraft()))
  pick('测试.txt')
  await flush()
  primaryKey('Enter')
  await flush()
  primaryKey('s')
  await vi.waitFor(() => expect(root.textContent).toContain('继续收藏'))
  const file = new File([], '下一条.txt')
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes('下一条正文') })
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } })
  root.querySelector('main')?.dispatchEvent(drop)
  await vi.waitFor(() => expect(root.textContent).toContain('下一条.txt'))
  expect(root.textContent).not.toContain('继续收藏')
  expect(root.textContent).toContain('预计约 10～30 秒')
})

it('两张以上图片说明会合并成一篇', async () => {
  const { root, pickFiles } = await mount()
  const picture = (name: string) => new File(['x'], name, { type: 'image/png' })
  pickFiles([picture('1.png')])
  await flush()
  expect(root.textContent).not.toContain('合并为一篇笔记')
  pickFiles([picture('2.png')])
  await vi.waitFor(() => expect(root.textContent).toContain('这些图片将合并为一篇笔记，不相关的内容请分开导入。'))
})

it('关闭软件时草稿一直存不下就不关，存好了才关', async () => {
  const { root, pick } = await mount()
  vi.mocked(runJob).mockImplementationOnce(() => new Promise(() => {}))
  pick('测试.txt')
  await flush()
  root.querySelector<HTMLButtonElement>('.start')!.click()
  await flush()
  const close = async () => {
    vi.mocked(guardClose).mock.lastCall![1]()
    await flush()
    root.querySelector<HTMLButtonElement>('[role=alertdialog] button.primary')!.click()
    await vi.waitFor(() => expect(root.querySelector('[role=alertdialog]')).toBeNull())
    for (let i = 0; i < 4; i++) await flush()
  }
  vi.mocked(saveDraft).mockRejectedValue(new Error('磁盘已满'))
  await close()
  expect(destroyWindow).not.toHaveBeenCalled()
  vi.mocked(saveDraft).mockResolvedValue(undefined)
  await close()
  expect(destroyWindow).toHaveBeenCalledOnce()
})

it('还有图片没补存时，拖入新文件不会换掉这一条', async () => {
  const job = newTextJob('甲.txt', '原文', '原文精修')
  const draft = finishedDraft()
  job.draft = draft
  job.partial = {
    root: notesRoot(defaultConfig()),
    path: '其他/测试笔记.md',
    expected: '',
    meta: {} as NonNullable<Pipeline.Job['partial']>['meta'],
    draft,
    slots: [{ index: 0, crop: null, caption: '' }],
  }
  vi.mocked(loadDraft).mockResolvedValueOnce({ data: toDraft(job).data, files: {} })
  const { root } = await mount()
  clickButton(root, '继续')
  await flush()
  expect(root.textContent).toContain('测试笔记')
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File([], '下一条.txt')] } })
  root.querySelector('main')?.dispatchEvent(drop)
  await flush()
  expect(current.value?.text).toBe('还有图片没有保存，请先补存。')
  expect(root.textContent).toContain('测试笔记')
  expect(root.textContent).not.toContain('下一条.txt')
  expect(clearDraft).not.toHaveBeenCalled()
})
