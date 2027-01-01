// @vitest-environment jsdom
import { encodeReplay } from '../core/replay'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, shallowRef, type App, type SetupContext } from 'vue'
import type { Job } from '../core/pipeline'
import type { EditInfo } from './ConfirmPage.vue'
import type { NoteRecovery, RecoveryMedia } from '../core/noteRecovery'
import NotePage from './NotePage.vue'
import { defaultConfig, notesRoot, type Config } from '../core/config'
import { current as currentToast, dismiss, TOAST_ACTION_MS } from '../components/useToast'
import { parseNoteFile } from '../core/note'
import {
  clearEditRecovery,
  listEditRecoveries,
  listVaultTags,
  locateAttachments,
  restoreAttachments,
  readNote,
  readCover,
  readReplay,
  readEditRecoveryMedia,
  destroyWindow,
  guardClose,
  findMovedNote,
  deleteNote,
  parseNoteSnapshot,
} from '../shell/tauri'

vi.mock('../shell/tauri', () => ({
  cleanReplacedAttachments: vi.fn(),
  listEditRecoveries: vi.fn().mockResolvedValue([]),
  clearEditRecovery: vi.fn().mockResolvedValue(undefined),
  readNote: vi.fn(),
  parseNoteSnapshot: vi.fn(),
  findMovedNote: vi.fn(),
  listVaultTags: vi.fn().mockResolvedValue([]),
  locateAttachments: vi.fn().mockResolvedValue({ kind: 'ok' }),
  restoreAttachments: vi.fn(),
  guardClose: vi.fn().mockResolvedValue((): void => {}),
  deleteNote: vi.fn(),
  destroyWindow: vi.fn(),
  readCover: vi.fn(),
  readReplay: vi.fn(),
  readEditRecoveryMedia: vi.fn(),
}))
const { overwriteFile, discardRecovery, saveSucceeds } = vi.hoisted(() => ({
  saveSucceeds: vi.fn(() => true),
  overwriteFile: vi.fn(),
  discardRecovery: vi.fn().mockResolvedValue(true),
}))
vi.mock('./ConfirmPage.vue', () => {
  const editor = {
    props: ['existingTags', 'config', 'job', 'edit', 'recovery', 'recoveryMedia', 'recoveryPaused'],
    emits: ['configChanged', 'back', 'dirty', 'remove', 'fileConflict', 'acceptVersion', 'restoreAttachments'],
    setup(
      props: {
        existingTags: string[]
        config: Config
        job: Job
        edit: EditInfo
        recovery?: NoteRecovery
        recoveryMedia?: RecoveryMedia
        recoveryPaused?: boolean
      },
      {
        emit,
        expose,
      }: SetupContext<{
        configChanged: [Config]
        back: []
        dirty: [boolean]
        remove: []
        fileConflict: []
        acceptVersion: []
        restoreAttachments: [string]
      }>,
    ) {
      const openedAttachment = props.recoveryMedia?.attachments[0]?.name
      expose({
        overwriteFile,
        discardRecovery,
        currentDraft: () => ({ ...props.job.draft, domain: '其他', source: '' }),
        saveChanges: () => {
          const saved = saveSucceeds()
          if (saved) emit('dirty', false)
          return Promise.resolve(saved)
        },
      })
      return () =>
        h('div', [
          h(
            'button',
            {
              'data-image-index': props.job.images?.[0]?.noteImageIndex,
              'data-media-source': props.edit.meta.mediaSource,
              'data-vision-model': props.config.services.vision.model,
              'data-image-width': props.job.images?.[0]?.width,
              'data-original-text': props.edit.originalText,
              'data-replay': props.job.timing?.[0]?.start,
              'data-raw-type': props.edit.meta.rawType,
              'data-raw-mode': props.edit.meta.rawMode,
              'data-recovered-body': props.recovery?.draft.body,
              'data-recovered-thought': props.recovery?.draft.collectionThought,
              'data-recovered-crop': JSON.stringify(props.recovery?.images[0]?.crop),
              'data-recovered-attachment': openedAttachment,
              'data-image-name': props.job.images?.[0]?.file.name,
              'data-image-count': props.job.images?.length,
              'data-home': props.edit.attachmentsHome?.kind,
              'data-image-texts': JSON.stringify(props.job.draft?.image_texts ?? null),
              'data-paused': String(!!props.recoveryPaused),
              'data-body': props.job.draft?.body,
              'data-tags': props.existingTags?.join(','),
              'data-title': props.job.draft?.title,
              'data-thought': props.job.draft?.collectionThought,
              'data-mode': props.job.mode,
              onClick: () =>
                emit('configChanged', {
                  ...props.config,
                  domains: [...props.config.domains, { id: 100, name: '新领域' }],
                }),
            },
            props.config.domains.map((d: Config['domains'][number]) => d.name).join(','),
          ),
          h('button', { class: 'test-accept', onClick: () => emit('acceptVersion') }, '接受版本'),
          h('button', { class: 'test-back', onClick: () => emit('back') }, '返回'),
          h('button', { class: 'test-edit', onClick: () => emit('dirty', true) }, '修改'),
          h('button', { class: 'test-remove', onClick: () => emit('remove') }, '删除入口'),
          h('button', { class: 'test-save', onClick: () => emit('fileConflict') }, '保存修改'),
          h('button', { class: 'test-restore', onClick: () => emit('restoreAttachments', '工作') }, '移回原处'),
        ])
    },
  }
  return { default: editor }
})
it('重开没有原视频或转写附件的笔记，仍沿用保存时的分析依据', async () => {
  const content = '> [!note] 分析依据：视频画面。 <!-- contenttomd-media -->\n\n正文'
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({
      originalText: content,
      content,
      title: '教程',
      stem: '教程',
      domain: '其他',
      kind: '视频',
      mode: '要点提炼',
    }),
  )
  const root = await mountNote('其他/教程.md')
  expect(root.querySelector('button')?.getAttribute('data-media-source')).toBe('视频画面')
})
it('跳过缺失图片时，保留后续加载图片在笔记中的原始索引', async () => {
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({
      originalText: '打开时完整文件',
      title: '测试',
      stem: '测试',
      domain: '为人处世',
      content: '![缺失](../附件/缺失.png)\n\n![正常|330](../附件/正常.png)\n\n正文',
    }),
  )
  vi.mocked(readCover)
    .mockRejectedValueOnce(new Error('缺失'))
    .mockResolvedValue(new Blob(['image'], { type: 'image/png' }))
  const root = await mountNote('为人处世/测试.md')
  expect(root.querySelector('button')?.getAttribute('data-image-index')).toBe('1')
  expect(root.querySelector('button')?.getAttribute('data-image-width')).toBe('330')
  expect(root.querySelector('button')?.getAttribute('data-original-text')).toBe('打开时完整文件')
})
let app: App | undefined
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(listEditRecoveries).mockResolvedValue([])
})
afterEach(() => {
  app?.unmount()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})
async function mountNote(
  path: string,
  onConfigChanged: (c: Config) => void = vi.fn(),
  onBack = vi.fn(),
  onDeleted = vi.fn(),
  initialTags?: string[],
  beforeClose?: () => Promise<boolean>,
) {
  const root = document.createElement('div')
  document.body.append(root)
  app = createApp(NotePage, {
    initialTags,
    config: defaultConfig(),
    path,
    beforeClose,
    onConfigChanged,
    onBack,
    onDeleted,
  })
  app.mount(root)
  for (let i = 0; i < 8; i++) await nextTick()
  return root
}

const version = (content: string, fileId?: string) =>
  parseNoteFile({ originalText: content, content, title: '笔记', stem: '笔记', domain: '其他', fileId })

it.each(['原稿', '更改', '缺失', '提取内容'])('重开选段按保存内容核对回听时间，%s', async (kind) => {
  vi.stubGlobal('crypto', (await vi.importActual<{ webcrypto: Crypto }>('node:crypto')).webcrypto)
  const media = '../附件/会议.wav'
  const text = '下午开会。'
  const range = { start: 18, end: 70 }
  const data = await encodeReplay({ text, media, size: 100, range }, [{ from: 0, to: 5, start: 49, end: 51 }])
  const bodyOnly = kind === '提取内容'
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({
      ...version(bodyOnly ? text + '\n\n### 补充文字\n\n手写内容' : '我的笔记'),
      kind: '音频',
      mode: bodyOnly ? kind : '要点提炼',
      originalText: '---\nschema: 1\n---\n正文',
      mediaRange: [18, 70],
      mediaSize: 100,
      audio: media,
      transcript: bodyOnly ? '' : '../附件/原稿.txt',
      timingPath: '../附件/回听-0123456789abcdef0123456789abcdef.json',
    }),
  )
  if (!bodyOnly) vi.mocked(readCover).mockResolvedValueOnce(new Blob([kind === '更改' ? '上午开会。' : text]))
  if (kind === '缺失') vi.mocked(readReplay).mockRejectedValueOnce(new Error('缺失'))
  else vi.mocked(readReplay).mockResolvedValueOnce(data!)
  const root = await mountNote('其他/笔记.md')
  await vi.waitFor(() => expect(root.querySelector('[data-body]')).toBeTruthy())
  expect(readReplay).toHaveBeenCalledWith('', '附件/回听-0123456789abcdef0123456789abcdef.json')
  expect(root.querySelector('[data-body]')?.getAttribute('data-replay')).toBe(
    kind === '更改' || kind === '缺失' ? null : '49',
  )
})

it('读取原图期间保存新配置，编辑器使用新模型并保留笔记的临时领域', async () => {
  const config = shallowRef(defaultConfig())
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({
      originalText: '原笔记',
      content: '![](../附件/图.png)\n\n正文',
      title: '图',
      stem: '图',
      domain: '临时领域',
      kind: '图片',
    }),
  )
  let finish!: (blob: Blob) => void
  vi.mocked(readCover).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const root = document.createElement('div')
  document.body.append(root)
  app = createApp(() => h(NotePage, { path: '临时领域/图.md', config: config.value }))
  app.mount(root)
  await vi.waitFor(() => expect(finish).toBeDefined())
  const updated = defaultConfig()
  updated.services.vision.model = 'new-model'
  config.value = updated
  await nextTick()
  finish(new Blob(['图'], { type: 'image/png' }))
  await vi.waitFor(() => expect(root.querySelector('[data-vision-model]')).toBeTruthy())
  expect(root.querySelector('button')?.getAttribute('data-vision-model')).toBe('new-model')
  expect(root.textContent).toContain('临时领域')
})
it('从收藏库打开复用全部已有标签，不重复扫描', async () => {
  vi.mocked(readNote).mockResolvedValueOnce(version('正文'))
  const root = await mountNote('其他/笔记.md', undefined, undefined, undefined, ['其他领域标签'])
  expect(listVaultTags).not.toHaveBeenCalled()
  expect(root.querySelector('[data-tags]')?.getAttribute('data-tags')).toBe('其他领域标签')
})

it('别的程序写的类型和整理方式原样交给保存，不换成软件猜的', async () => {
  const content = '---\n{"title":"笔记","type":"book","mode":"精读"}\n---\n\n正文'
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({
      originalText: content,
      content: '正文',
      title: '笔记',
      stem: '笔记',
      domain: '其他',
      kind: 'book',
      mode: '精读',
    }),
  )
  const root = await mountNote('其他/笔记.md')
  expect(root.querySelector('[data-raw-type]')?.getAttribute('data-raw-type')).toBe('book')
  expect(root.querySelector('[data-raw-mode]')?.getAttribute('data-raw-mode')).toBe('精读')
})

async function returnFromAnotherApp() {
  window.dispatchEvent(new Event('focus'))
  for (let i = 0; i < 8; i++) await nextTick()
}

it('切回窗口时只在没有本地编辑时自动载入外部版本', async () => {
  vi.mocked(readNote).mockResolvedValueOnce(version('刚打开的内容')).mockResolvedValueOnce(version('外部更新'))
  const root = await mountNote('其他/笔记.md')
  await returnFromAnotherApp()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('外部更新')
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  vi.mocked(readNote).mockResolvedValueOnce(version('又在其他软件修改了'))
  await returnFromAnotherApp()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('外部更新')
  expect(root.querySelector('[role=alertdialog]')).toBeNull()
  vi.mocked(readNote).mockResolvedValueOnce(version('又在其他软件修改了'))
  root.querySelector<HTMLButtonElement>('.test-save')!.click()
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog]')?.textContent).toContain('另存为副本'))
  const dialog = root.querySelector('[role=alertdialog]')!
  expect(dialog.textContent).toContain('怎么保存你的修改？')
  expect(dialog.textContent).toContain('另存为副本')
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await nextTick()
  expect(root.querySelector('[role=alertdialog]')).toBeNull()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('外部更新')
})

it('自动检查在读盘时发生的本地编辑，避免迟到的结果替换编辑器', async () => {
  let resolve!: (note: ReturnType<typeof parseNoteFile>) => void
  vi.mocked(readNote)
    .mockResolvedValueOnce(version('旧内容'))
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
  const root = await mountNote('其他/笔记.md')
  window.dispatchEvent(new Event('focus'))
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  resolve(version('新内容'))
  for (let i = 0; i < 8; i++) await nextTick()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('旧内容')
  expect(root.querySelector('[role=alertdialog]')).toBeNull()
  vi.mocked(readNote).mockResolvedValueOnce(version('外部更新'))
  root.querySelector<HTMLButtonElement>('.test-save')!.click()
  await vi.waitFor(() => expect(root.textContent).toContain('查看外部修改版本'))
})

it('保存时发现外部改动，打开冲突弹窗并保留当前编辑器', async () => {
  const original = '### 原标题\n\n这段完全相同。\n\n**尾段甲1丙**'
  const latest = version('### 新标题\n\n这段完全相同。\n\n**尾段乙1丁**')
  vi.mocked(readNote).mockResolvedValueOnce(version(original)).mockResolvedValue(latest)
  const root = await mountNote('其他/笔记.md')
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  await nextTick()
  root.querySelector<HTMLButtonElement>('.test-save')!.click()
  await vi.waitFor(() =>
    expect(root.querySelector('[role=alertdialog]')?.textContent).toContain('这篇笔记已被外部修改。'),
  )
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe(original)
  const click = (label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')]
      .find((button) => button.textContent?.trim() === label)!
      .click()
  click('查看外部修改版本')
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog] .diff-before')?.textContent).toBe('原'))
  expect(root.querySelector('[role=alertdialog] h3 .diff-after')?.textContent).toBe('新')
  expect([...root.querySelectorAll('.diff-block')].map((block) => block.textContent)).toEqual([
    '原标题',
    '尾段甲1丙',
    '新标题',
    '尾段乙1丁',
  ])
  expect([...root.querySelectorAll('.diff-after')].map((span) => span.textContent)).toEqual(['新', '乙1丁'])
  expect([...root.querySelectorAll('.diff-before')].map((span) => span.textContent)).toEqual(['原', '甲1丙'])
  const preview = root.querySelector('[role=alertdialog]')
  expect(preview?.textContent).toContain('上次编辑（未保存）')
  expect(preview?.textContent).toContain('外部修改版本')
  expect(preview?.querySelector('details')).toBeNull()
  expect(root.querySelector('[role=alertdialog]')?.textContent).not.toContain('###')
  expect(root.querySelector('[role=alertdialog] strong')?.textContent).toBe('尾段甲1丙')
  expect(getDialogButton(root, '打开选中版本').disabled).toBe(false)
  await selectVersion(root, '上次编辑（未保存）')
  click('打开选中版本')
  await nextTick()
  expect(root.querySelector('[role=alertdialog]')).toBeNull()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe(original)
  root.querySelector<HTMLButtonElement>('.test-save')!.click()
  await vi.waitFor(() => expect(root.textContent).toContain('查看外部修改版本'))
  click('查看外部修改版本')
  await vi.waitFor(() => expect(root.querySelectorAll('input[type=radio]')).toHaveLength(2))
  await selectVersion(root, '外部修改版本')
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe(original)
  click('打开选中版本')
  await nextTick()
  expect(root.querySelector('[role=alertdialog]')?.textContent).toContain('使用此版本会放弃你未保存的修改。')
  click('放弃修改')
  await vi.waitFor(() => expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe(latest.content))
})

it('外部改名时通过文件标识跟到同一文件，删除使用新的路径和版本', async () => {
  const original = { ...version('原内容', 'disk-id'), title: '笔记', stem: '笔记' }
  const latest = parseNoteFile({
    ...original,
    originalText: '---\ntitle: 笔记\nschema: 1\n---\n移动后的内容',
    content: '移动后的内容',
    stem: '新名字',
  })
  vi.mocked(readNote)
    .mockResolvedValueOnce(original)
    .mockRejectedValueOnce(new Error('找不到这条笔记了'))
    .mockResolvedValueOnce(latest)
  vi.mocked(findMovedNote).mockResolvedValueOnce('新领域/新名字.md')
  vi.mocked(deleteNote).mockResolvedValueOnce({ images: [], recycleIds: ['deleted-id'] })
  const deleted = vi.fn()
  discardRecovery.mockResolvedValueOnce(false)
  const root = await mountNote('其他/笔记.md', undefined, undefined, deleted)
  await returnFromAnotherApp()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('移动后的内容')
  expect(root.querySelector('[data-title]')?.getAttribute('data-title')).toBe('新名字')
  root.querySelector<HTMLButtonElement>('.test-remove')!.click()
  await nextTick()
  const confirm = [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === '删除')!
  confirm.click()
  expect(deleteNote).toHaveBeenCalledWith('', '新领域/新名字.md', latest.originalText, 'disk-id')
  await nextTick()
  await nextTick()
  expect(deleted).toHaveBeenCalledWith(expect.objectContaining({ recoveryFailed: true, recycleIds: ['deleted-id'] }))
})
it('重开提取内容笔记：左侧正文保持原样，两张原图仍可查看，不再恢复识别初稿', async () => {
  vi.mocked(readCover).mockResolvedValue(new Blob(['image'], { type: 'image/png' }))
  const mountWith = async (content: string) => {
    vi.mocked(readNote).mockResolvedValue(
      parseNoteFile({
        originalText: '打开时完整文件',
        title: '提取',
        stem: '提取',
        domain: '其他',
        kind: '图片',
        mode: '提取内容',
        content,
        extra: '',
      }),
    )
    const root = await mountNote('其他/提取.md')
    const button = root.querySelector('button')
    return {
      body: button?.getAttribute('data-body'),
      count: button?.getAttribute('data-image-count'),
      texts: button?.getAttribute('data-image-texts'),
      mode: button?.getAttribute('data-mode'),
    }
  }
  const head = '![聊天](../附件/聊天.png)\n\n![白板](../附件/白板.png)\n\n'
  expect(await mountWith(`${head}改好的第一段\n\n改好的第二段`)).toEqual({
    body: '改好的第一段\n\n改好的第二段',
    count: '2',
    texts: 'null',
    mode: '提取内容',
  })
  app?.unmount()
  app = undefined
  expect(await mountWith(`${head}### 第 1 张\n\n旧笔记的正文`)).toEqual({
    body: '### 第 1 张\n\n旧笔记的正文',
    count: '2',
    texts: 'null',
    mode: '提取内容',
  })
})

it('笔记编辑页更新领域时同时更新当前编辑器并通知应用层', async () => {
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({
      originalText: '打开时完整文件',
      title: '测试笔记',
      stem: '测试笔记',
      domain: '为人处世',
      content: '测试正文',
    }),
  )
  const changed = vi.fn()
  const root = await mountNote('为人处世/测试笔记.md', changed)
  const add = root.querySelector('button')
  if (!add) throw new Error('编辑器未加载')
  add.click()
  await nextTick()
  expect(root.textContent).toContain('新领域')
  expect(changed).toHaveBeenCalledTimes(1)
  expect(changed.mock.calls[0][0].domains).toContainEqual({ id: 100, name: '新领域' })
})

it('读取笔记期间离开，不再加载图片或注册关闭监听', async () => {
  let finish: ((value: ReturnType<typeof parseNoteFile>) => void) | undefined
  vi.mocked(readNote).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  await mountNote('其他/测试.md')
  app?.unmount()
  app = undefined
  if (!finish) throw new Error('未开始读取笔记')
  finish(
    parseNoteFile({
      originalText: '打开时完整文件',
      title: '测试',
      stem: '测试',
      domain: '其他',
      content: '![](../附件/图.png)',
    }),
  )
  for (let i = 0; i < 8; i++) await nextTick()
  expect(readCover).not.toHaveBeenCalled()
  expect(guardClose).not.toHaveBeenCalled()
})
it('离开后关闭监听才注册完成，立即解除监听', async () => {
  const release = vi.fn()
  let finish: ((value: Awaited<ReturnType<typeof guardClose>>) => void) | undefined
  vi.mocked(guardClose).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({ originalText: '打开时完整文件', title: '测试', stem: '测试', domain: '其他', content: '正文' }),
  )
  await mountNote('其他/测试.md')
  expect(guardClose).toHaveBeenCalledTimes(1)
  app?.unmount()
  app = undefined
  if (!finish) throw new Error('未开始注册监听')
  finish(release)
  await nextTick()
  expect(release).toHaveBeenCalledTimes(1)
})

it('编辑器返回请求复用未保存确认，取消留在页面，确认后才离开', async () => {
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({ originalText: '打开时完整文件', title: '测试', stem: '测试', domain: '其他', content: '正文' }),
  )
  const back = vi.fn()
  const root = await mountNote('其他/测试.md', vi.fn(), back)
  const edit = root.querySelector<HTMLButtonElement>('.test-edit')
  const requestBack = root.querySelector<HTMLButtonElement>('.test-back')
  if (!edit || !requestBack) throw new Error('缺少编辑器测试入口')
  requestBack.click()
  expect(back).toHaveBeenCalledExactlyOnceWith(false)
  back.mockClear()
  edit.click()
  requestBack.click()
  await nextTick()
  expect(back).not.toHaveBeenCalled()
  expect(root.textContent).toContain('修改尚未保存')
  const cancel = root.querySelector<HTMLButtonElement>('[role="alertdialog"] button.neutral')
  if (!cancel) throw new Error('缺少继续编辑按钮')
  cancel.click()
  await nextTick()
  expect(root.querySelector('[role="alertdialog"]')).toBeNull()
  expect(back).not.toHaveBeenCalled()
  requestBack.click()
  await nextTick()
  const leave = root.querySelector<HTMLButtonElement>('[role="alertdialog"] button.soft')
  if (!leave) throw new Error('缺少不保存离开按钮')
  expect(root.querySelector('[role=alertdialog] button.primary')?.textContent).toBe('保存并返回')
  expect(leave.textContent).toBe('放弃修改')
  leave.click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(back).toHaveBeenCalledExactlyOnceWith(false)
})

it('保存并返回在编辑器确认保存之后才离开笔记', async () => {
  vi.mocked(readNote).mockResolvedValue(version('正文'))
  const back = vi.fn()
  const root = await mountNote('其他/笔记.md', vi.fn(), back)
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  root.querySelector<HTMLButtonElement>('.test-back')!.click()
  await nextTick()
  const saveAndBack = root.querySelector<HTMLButtonElement>('[role=alertdialog] button.primary')!
  expect(saveAndBack.textContent).toBe('保存并返回')
  saveAndBack.click()
  await vi.waitFor(() => expect(back).toHaveBeenCalledExactlyOnceWith(true))
})
it('没保存就关闭软件：三个按钮，保存成功后才关闭', async () => {
  vi.mocked(readNote).mockResolvedValue(version('正文'))
  vi.mocked(guardClose).mockClear()
  const root = await mountNote('其他/笔记.md')
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  await vi.waitFor(() => expect(guardClose).toHaveBeenCalled())
  vi.mocked(guardClose).mock.lastCall![1]()
  await nextTick()
  const labels = [...root.querySelectorAll('[role=alertdialog] button')].map((b) => b.textContent?.trim())
  expect(labels).toEqual(['继续编辑', '放弃修改', '保存并关闭'])
  root.querySelector<HTMLButtonElement>('[role=alertdialog] button.primary')!.click()
  await vi.waitFor(() => expect(destroyWindow).toHaveBeenCalledOnce())
})
it.each([
  ['笔记没存成', false, true],
  ['新增页的草稿没存成', true, false],
])('%s时不关闭软件，收起询问留在原页', async (_name, noteSaved, draftSaved) => {
  vi.mocked(readNote).mockResolvedValue(version('正文'))
  const beforeClose = vi.fn().mockResolvedValue(draftSaved)
  const root = await mountNote('其他/笔记.md', undefined, undefined, undefined, undefined, beforeClose)
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  await vi.waitFor(() => expect(guardClose).toHaveBeenCalled())
  vi.mocked(guardClose).mock.lastCall![1]()
  await nextTick()
  saveSucceeds.mockReturnValueOnce(noteSaved)
  root.querySelector<HTMLButtonElement>('[role=alertdialog] button.primary')!.click()
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog]')).toBeNull())
  expect(saveSucceeds).toHaveBeenCalledOnce()
  expect(beforeClose).toHaveBeenCalledTimes(noteSaved ? 1 : 0)
  expect(destroyWindow).not.toHaveBeenCalled()
})
function recoveryRecord(): NoteRecovery {
  return {
    version: 1,
    root: notesRoot(defaultConfig()),
    path: '其他/测试.md',
    savedAt: 1,
    originalText: '上次打开时完整文件',
    images: [],
    draft: {
      title: '恢复标题',
      domainId: 99,
      tags: [],
      keywords: [],
      summary: '',
      body: '恢复正文',
      image_captions: [],
    },
  }
}
it('笔记关窗后在外部移动，重开可以在新路径恢复编辑', async () => {
  const record = { ...recoveryRecord(), fileId: 'moved-id' }
  const moved = '其他/笔记.md'
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote)
    .mockRejectedValueOnce(new Error('找不到这条笔记'))
    .mockResolvedValue(version(record.originalText, record.fileId))
  vi.mocked(findMovedNote).mockResolvedValue(moved)
  const root = await mountNote(record.path)
  const restore = [...root.querySelectorAll('button')].find((item) => item.textContent === '恢复修改')
  expect(restore).toBeDefined()
  restore?.click()
  for (let i = 0; i < 8; i++) await nextTick()
  expect(readNote).toHaveBeenLastCalledWith(record.root, moved)
  expect(root.querySelector('[data-recovered-body]')?.getAttribute('data-recovered-body')).toBe('恢复正文')
})

it('无法判断附件位置时不触发移回或批量删除提示', async () => {
  vi.mocked(locateAttachments).mockResolvedValueOnce({ kind: 'uncertain' })
  vi.mocked(readNote).mockResolvedValueOnce(version('正文里的附件/图.png'))
  const root = await mountNote('其他/笔记.md')
  expect(locateAttachments).toHaveBeenCalledOnce()
  expect(root.querySelector('[data-home]')).toBeNull()
  root.querySelector<HTMLButtonElement>('.test-restore')!.click()
  expect(restoreAttachments).not.toHaveBeenCalled()
})

it('移回时核对最初找到的附件目录，被替换后提示重开并保留编辑', async () => {
  const home = { kind: 'moved', folder: '工作', identity: 'original' } as const
  vi.mocked(locateAttachments).mockResolvedValueOnce(home)
  vi.mocked(readNote).mockResolvedValueOnce(version('正文里的附件/图.png'))
  vi.mocked(restoreAttachments).mockRejectedValueOnce('附件文件夹已变化，请重新打开笔记后再试。')
  const root = await mountNote('其他/笔记.md')
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  root.querySelector<HTMLButtonElement>('.test-restore')!.click()
  await nextTick()
  expect(restoreAttachments).toHaveBeenCalledWith(notesRoot(defaultConfig()), home)
  expect(currentToast.value?.text).toBe('没能移回：附件文件夹已变化，请重新打开笔记后再试。')
  expect(readNote).toHaveBeenCalledOnce()
  dismiss(currentToast.value!.id)
})

it('移回附件后等待重新读取时输入的修改不会被覆盖', async () => {
  vi.mocked(locateAttachments).mockResolvedValueOnce({ kind: 'moved', folder: '工作', identity: 'original' })
  vi.mocked(restoreAttachments).mockResolvedValueOnce()
  let finish!: (note: ReturnType<typeof parseNoteFile>) => void
  vi.mocked(readNote)
    .mockResolvedValueOnce(version('正文里的附件/图.png'))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  const root = await mountNote('其他/笔记.md')
  root.querySelector<HTMLButtonElement>('.test-restore')!.click()
  await vi.waitFor(() => expect(readNote).toHaveBeenCalledTimes(2))
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  finish(version('迟到的内容'))
  await nextTick()
  await nextTick()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('正文里的附件/图.png')
  expect(currentToast.value?.text).toBe('附件文件夹已移回。保存后重新打开这篇笔记，图片就会显示。')
  dismiss(currentToast.value!.id)
})

it('想法里举例的附件路径不会触发寻找附件文件夹', async () => {
  vi.mocked(locateAttachments).mockClear()
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({
      originalText: '---\ncollection_thought: 附件/范例.png\n---\n正文',
      title: '测试',
      domain: '其他',
      stem: '测试',
      collectionThought: '附件/范例.png',
      content: '正文',
    }),
  )
  await mountNote('其他/测试.md')
  expect(locateAttachments).not.toHaveBeenCalled()
})

it('重开有恢复副本的笔记先询问，恢复只打开编辑器不保存文件', async () => {
  vi.mocked(listEditRecoveries).mockResolvedValueOnce([recoveryRecord()])
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({
      originalText: '现在的文件',
      title: '测试',
      stem: '测试',
      domain: '其他',
      content: '原正文',
      collectionThought: '后来添加的想法',
    }),
  )
  vi.mocked(parseNoteSnapshot).mockResolvedValueOnce(version('上次打开时完整文件'))
  const root = await mountNote('其他/测试.md')
  expect(root.textContent).toContain('打开哪个版本？')
  const paragraphs = [...root.querySelectorAll('[role=alertdialog] p')].map((p) => p.textContent?.trim())
  expect(paragraphs).toContain('《测试》有未保存的修改，文件也已被外部修改。')
  expect(root.textContent).not.toContain('打开后，你没保存的修改会丢弃')
  const compare = [...root.querySelectorAll('button')].find((b) => b.textContent === '对比两个版本')
  compare?.click()
  await nextTick()
  await vi.waitFor(() => expect(root.textContent).toContain('恢复正文'))
  const close = [...root.querySelectorAll('button')].find((b) => b.textContent === '返回版本选择')
  close?.click()
  await nextTick()
  expect(root.textContent).toContain('打开哪个版本？')
  expect(getDialogButton(root, '打开选中版本').disabled).toBe(false)
  await selectVersion(root, '上次编辑（未保存）')
  expect(parseNoteSnapshot).not.toHaveBeenCalled()
  expect(root.querySelector('[data-recovered-body]')).toBeNull()
  getDialogButton(root, '打开选中版本').click()
  await vi.waitFor(() =>
    expect(root.querySelector('[data-recovered-body]')?.getAttribute('data-recovered-body')).toBe('恢复正文'),
  )
  expect(root.querySelector('[data-recovered-thought]')?.getAttribute('data-recovered-thought')).toBe('后来添加的想法')
  expect(clearEditRecovery).not.toHaveBeenCalled()
})
it('恢复附件和帧后才打开编辑器，首次挂载就拿到媒体', async () => {
  const record = recoveryRecord()
  record.pendingAttachments = [{ path: '附件/编辑/样本', name: '附件.txt', type: 'text/plain' }]
  vi.mocked(listEditRecoveries).mockResolvedValueOnce([record])
  vi.mocked(readNote).mockResolvedValueOnce(version(record.originalText))
  vi.mocked(readEditRecoveryMedia).mockResolvedValueOnce({
    attachments: [new File(['内容'], '附件.txt')],
    frames: [],
  })
  const root = await mountNote('其他/测试.md')
  const restore = [...root.querySelectorAll('button')].find((button) => button.textContent === '恢复修改')
  if (!restore) throw new Error('缺少恢复入口')
  restore.click()
  await vi.waitFor(() =>
    expect(root.querySelector('[data-recovered-attachment]')?.getAttribute('data-recovered-attachment')).toBe(
      '附件.txt',
    ),
  )
  expect(clearEditRecovery).not.toHaveBeenCalled()
})
it.each(['Escape', 'mask'])('恢复只有两个按钮，%s关闭不清除副本，明确放弃才清除', async (dismissBy) => {
  vi.mocked(listEditRecoveries).mockResolvedValueOnce([recoveryRecord()])
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({
      originalText: '上次打开时完整文件',
      title: '测试',
      stem: '测试',
      domain: '其他',
      content: '原正文',
    }),
  )
  const back = vi.fn()
  const root = await mountNote('其他/测试.md', vi.fn(), back)
  const dialog = root.querySelector<HTMLElement>('[role="alertdialog"]')
  const mask = root.querySelector<HTMLElement>('.mask')
  if (!dialog || !mask) throw new Error('缺少恢复弹窗')
  expect([...dialog.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['放弃修改', '恢复修改'])
  if (dismissBy === 'Escape')
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  else mask.click()
  expect(back).toHaveBeenCalledExactlyOnceWith(false)
  expect(clearEditRecovery).not.toHaveBeenCalled()
  const discard = [...root.querySelectorAll('button')].find((b) => b.textContent === '放弃修改')
  if (!discard) throw new Error('缺少放弃恢复入口')
  discard.click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(clearEditRecovery).toHaveBeenCalledExactlyOnceWith(notesRoot(defaultConfig()), '其他/测试.md')
  expect(root.querySelector('[data-recovered-body]')?.getAttribute('data-recovered-body')).toBeUndefined()
})
it.each([true, false])('恢复裁剪匹配正确源图，裁剪已保存=%s', async (alreadySaved) => {
  const rect = { x: 10, y: 10, w: 80, h: 60 }
  const record = recoveryRecord()
  record.images = [{ index: 0, source: '../附件/原图.png', savedCrop: rect, crop: alreadySaved ? rect : null }]
  vi.mocked(listEditRecoveries).mockResolvedValueOnce([record])
  vi.mocked(readCover).mockResolvedValue(new Blob(['isolated-image']))
  vi.mocked(readNote).mockResolvedValueOnce(
    parseNoteFile({
      originalText: record.originalText,
      title: '测试',
      stem: '测试',
      domain: '其他',
      content: '![图](../附件/已裁剪.png)\n\n正文',
    }),
  )
  const root = await mountNote('其他/测试.md')
  const restore = [...root.querySelectorAll('button')].find((b) => b.textContent === '恢复修改')
  if (!restore) throw new Error('缺少恢复入口')
  restore.click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(root.querySelector('[data-image-name]')?.getAttribute('data-image-name')).toBe(
    alreadySaved ? '已裁剪.png' : '原图.png',
  )
  expect(root.querySelector('[data-recovered-crop]')?.getAttribute('data-recovered-crop')).toBe('null')
  expect(readCover).toHaveBeenCalledTimes(alreadySaved ? 1 : 2)
})

it('文件版本可以撤销，继续编辑期间旧副本保留到撤销期结束', async () => {
  vi.useFakeTimers()
  try {
    const record = recoveryRecord()
    vi.mocked(listEditRecoveries).mockResolvedValue([record])
    vi.mocked(readNote).mockResolvedValue(version('外部改动'))
    const root = await mountNote(record.path)
    const openFile = async () => {
      await selectVersion(root, '外部修改版本')
      expect(currentToast.value).toBeNull()
      getDialogButton(root, '打开选中版本').click()
      await nextTick()
      expect(root.textContent).toContain('打开后，你没保存的修改会丢弃。')
      expect(clearEditRecovery).not.toHaveBeenCalled()
      getDialogButton(root, '打开外部修改版本').click()
    }
    await openFile()
    await vi.advanceTimersByTimeAsync(0)
    expect(currentToast.value?.text).toBe('已打开外部修改版本。')
    expect(clearEditRecovery).not.toHaveBeenCalled()
    currentToast.value?.action?.run()
    await nextTick()
    expect(root.textContent).toContain('打开哪个版本？')
    await openFile()
    await vi.advanceTimersByTimeAsync(0)
    root.querySelector<HTMLButtonElement>('.test-edit')?.click()
    await vi.advanceTimersByTimeAsync(TOAST_ACTION_MS - 1)
    expect(clearEditRecovery).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(clearEditRecovery).toHaveBeenCalledWith(record.root, record.path)
  } finally {
    dismiss()
    vi.useRealTimers()
  }
})

it.each(['只改了想法', ''])('恢复副本只改动收藏时的想法也要保留，内容为「%s」', async (collectionThought) => {
  const record = recoveryRecord()
  record.domainName = '其他'
  record.draft.collectionThought = collectionThought
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({
      originalText: record.originalText,
      title: record.draft.title,
      stem: '测试',
      domain: '其他',
      content: record.draft.body,
      collectionThought: '磁盘上的内容',
    }),
  )
  const root = await mountNote(record.path)
  expect(root.textContent).toContain('恢复修改')
  expect(clearEditRecovery).not.toHaveBeenCalled()
})

it('恢复版本和文件内容相同，直接打开并清理副本', async () => {
  const record = recoveryRecord()
  record.domainName = '其他'
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({
      originalText: '外部已存完整文件',
      collectionThought: '旧草稿没有的想法',
      title: record.draft.title,
      stem: '测试',
      domain: '其他',
      content: record.draft.body,
    }),
  )
  const root = await mountNote(record.path)
  expect(root.textContent).not.toContain('打开哪个版本？')
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe(record.draft.body)
  expect(root.querySelector('[data-thought]')?.getAttribute('data-thought')).toBe('旧草稿没有的想法')
  expect(clearEditRecovery).toHaveBeenCalledWith(record.root, record.path)
})

it('覆盖前发现文件再次变化，重新确认才允许覆盖新版本', async () => {
  const record = recoveryRecord()
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote).mockResolvedValue(version('第一次外部修改', '文件标识'))
  vi.mocked(parseNoteSnapshot).mockResolvedValue(version(record.originalText))
  const root = await mountNote(record.path)
  const button = (label: string) =>
    [...root.querySelectorAll('button')].find((item) => item.textContent?.includes(label))
  await selectVersion(root, '上次编辑（未保存）')
  getDialogButton(root, '打开选中版本').click()
  await vi.waitFor(() => expect(root.querySelector('.test-save')).not.toBeNull())
  root.querySelector<HTMLButtonElement>('.test-edit')?.click()
  root.querySelector<HTMLButtonElement>('.test-save')?.click()
  await vi.waitFor(() => expect(button('覆盖文件')?.disabled).toBe(false))
  vi.mocked(readNote).mockResolvedValue(version('第二次外部修改', '文件标识'))
  button('覆盖文件')?.click()
  await nextTick()
  getDialogButton(root, '确认覆盖').click()
  await vi.waitFor(() => expect(currentToast.value?.text).toContain('重新确认'))
  expect(overwriteFile).not.toHaveBeenCalled()
  button('覆盖文件')?.click()
  await nextTick()
  getDialogButton(root, '确认覆盖').click()
  await vi.waitFor(() => expect(overwriteFile).toHaveBeenCalledWith('第二次外部修改', '文件标识'))
  dismiss()
})

async function openFileVersion(root: HTMLElement) {
  await selectVersion(root, '外部修改版本')
  getDialogButton(root, '打开选中版本').click()
  await nextTick()
  getDialogButton(root, '打开外部修改版本').click()
  await vi.waitFor(() => expect(currentToast.value?.text).toContain('已打开外部修改版本'))
}

it('撤销期内保存就结束撤销期；旧副本清理失败只提示，不挡住后面的保存', async () => {
  const record = recoveryRecord()
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote).mockResolvedValue(version('外部改动'))
  vi.mocked(clearEditRecovery).mockRejectedValueOnce(new Error('拒绝访问'))
  const root = await mountNote(record.path)
  await openFileVersion(root)
  expect(root.querySelector('[data-paused]')?.getAttribute('data-paused')).toBe('true')
  root.querySelector<HTMLButtonElement>('.test-accept')?.click()
  await vi.waitFor(() => expect(root.querySelector('[data-paused]')?.getAttribute('data-paused')).toBe('false'))
  expect(clearEditRecovery).toHaveBeenCalledOnce()
  expect(currentToast.value?.kind).toBe('error')
  dismiss()
})

it('离开笔记时收起撤销提示条', async () => {
  const record = recoveryRecord()
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote).mockResolvedValue(version('外部改动'))
  const root = await mountNote(record.path)
  await openFileVersion(root)
  app?.unmount()
  app = undefined
  expect(currentToast.value).toBeNull()
})

it('正文相同时，对比里列出不同的属性', async () => {
  const record = recoveryRecord()
  record.draft.tags = ['读书']
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({
      originalText: '外部改了标签',
      title: record.draft.title,
      stem: '测试',
      domain: '其他',
      tags: ['写作', '方法'],
      content: record.draft.body,
    }),
  )
  const root = await mountNote(record.path)
  getDialogButton(root, '对比两个版本').click()
  await vi.waitFor(() => expect(root.querySelectorAll('.version-fields')).toHaveLength(2))
  const fields = [...root.querySelectorAll('.version-fields')].map((item) => item.textContent)
  expect(fields[0]).toContain('标签：读书')
  expect(fields[1]).toContain('标签：写作、方法')
  expect(fields[0]).not.toContain('标题')
})

it('笔记开着时遇到外部修改，保存也可以覆盖文件', async () => {
  vi.mocked(readNote).mockResolvedValueOnce(version('原文')).mockResolvedValue(version('外部改动', '文件标识'))
  const root = await mountNote('其他/笔记.md')
  root.querySelector<HTMLButtonElement>('.test-edit')?.click()
  root.querySelector<HTMLButtonElement>('.test-save')?.click()
  await vi.waitFor(() => expect(getDialogButton(root, '覆盖文件').disabled).toBe(false))
  expect(root.querySelector('[role=alertdialog]')?.textContent).not.toContain('覆盖后')
  getDialogButton(root, '覆盖文件').click()
  await nextTick()
  expect(overwriteFile).not.toHaveBeenCalled()
  expect(root.querySelector('[role=alertdialog]')?.textContent).toContain('外部保存的修改会被替换')
  getDialogButton(root, '确认覆盖').click()
  await vi.waitFor(() => expect(overwriteFile).toHaveBeenCalledWith('外部改动', '文件标识'))
})

function getDialogButton(root: HTMLElement, label: string) {
  const button = [...root.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')].find(
    (item) => item.textContent?.trim() === label,
  )
  if (!button) throw new Error(`缺少按钮：${label}`)
  return button
}
async function selectVersion(root: HTMLElement, label: string) {
  const option = [...root.querySelectorAll('[role=alertdialog] label')].find((item) =>
    item.textContent?.includes(label),
  )
  const radio = option?.querySelector<HTMLInputElement>('input[type=radio]')
  if (!radio) throw new Error(`缺少版本选项：${label}`)
  radio.click()
  await nextTick()
}

it('概括放进两侧版本框，并标出改动的文字', async () => {
  const record = recoveryRecord()
  record.draft.summary = '左上是3个便签。'
  vi.mocked(listEditRecoveries).mockResolvedValue([record])
  vi.mocked(readNote).mockResolvedValue({
    ...version('外部版'),
    content: '> [!summary] 这条讲什么\n> 左上是4个便签。\n\n' + record.draft.body,
  })
  const root = await mountNote(record.path)
  getDialogButton(root, '对比两个版本').click()
  await vi.waitFor(() => expect(root.querySelectorAll('.external-preview .version-summary')).toHaveLength(2))
  expect(root.querySelector('.version-summary .diff-before')?.textContent).toBe('3')
  expect(root.querySelector('.version-summary .diff-after')?.textContent).toBe('4')
  expect(root.querySelector('.version-fields')?.textContent).not.toContain('概括')
})

it('同一段落里换行后继续发生变化，两行都有差异竖线', async () => {
  vi.mocked(readNote)
    .mockResolvedValueOnce(version('段落中间保持原样。'))
    .mockResolvedValue(version('11段落中间保持原样。33'))
  const rects = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const top = this.textContent === '33' ? 56 : 12
    const rect = new DOMRect(0, top, 12, 16)
    return Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) })
  })
  try {
    const root = await mountNote('其他/笔记.md')
    root.querySelector<HTMLButtonElement>('.test-edit')?.click()
    root.querySelector<HTMLButtonElement>('.test-save')?.click()
    await vi.waitFor(() => expect(getDialogButton(root, '查看外部修改版本')).toBeDefined())
    getDialogButton(root, '查看外部修改版本').click()
    await vi.waitFor(() => expect(root.querySelectorAll('.diff-after')).toHaveLength(2))
    const panel = root.querySelectorAll<HTMLElement>('.external-preview')[1]
    expect(panel.style.getPropertyValue('--diff-line-positions')).toContain('20px')
    expect(panel.style.getPropertyValue('--diff-line-positions')).toContain('64px')
  } finally {
    rects.mockRestore()
  }
})

it('长文对比的差异圆点可以跳到正文位置', async () => {
  vi.mocked(readNote)
    .mockResolvedValueOnce(version('段落中间保持原样。'))
    .mockResolvedValue(version('11段落中间保持原样。33'))
  const height = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
  const viewport = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200)
  const rects = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const rect = new DOMRect(0, this.textContent === '33' ? 600 : 80, 12, 16)
    return Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) })
  })
  try {
    const root = await mountNote('其他/笔记.md')
    root.querySelector<HTMLButtonElement>('.test-edit')?.click()
    root.querySelector<HTMLButtonElement>('.test-save')?.click()
    await vi.waitFor(() => expect(getDialogButton(root, '查看外部修改版本')).toBeDefined())
    getDialogButton(root, '查看外部修改版本').click()
    const scroll = root.querySelector<HTMLElement>('.external-versions')
    await vi.waitFor(() => expect(root.querySelectorAll('.difference-navigation button')).toHaveLength(2))
    const markers = root.querySelectorAll<HTMLButtonElement>('.difference-navigation button')
    markers[1].dispatchEvent(new MouseEvent('mouseenter'))
    await nextTick()
    const preview = root.querySelector('[role=tooltip]')
    expect(preview?.textContent).toContain('上次编辑（未保存）')
    expect(preview?.textContent).toContain('外部修改版本')
    expect(preview?.querySelectorAll('p')[0]?.textContent).not.toContain('33')
    expect(preview?.querySelectorAll('p')[1]?.textContent).toContain('33')
    expect(preview?.querySelectorAll('mark')).toHaveLength(1)
    expect(preview?.querySelector('mark')?.textContent).toBe('33')
    expect(markers[1].hasAttribute('title')).toBe(false)
    markers[1].click()
    const panel = scroll ?? root.querySelector<HTMLElement>('.external-versions')
    expect(panel?.scrollTop).toBeGreaterThan(500)
    const slider = root.querySelector<HTMLInputElement>('.difference-navigation input[type=range]')!
    slider.value = '240'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    expect(panel?.scrollTop).toBe(240)
  } finally {
    rects.mockRestore()
    viewport.mockRestore()
    height.mockRestore()
  }
})
