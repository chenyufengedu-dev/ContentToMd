// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App, type SetupContext } from 'vue'
import type { Job } from '../core/pipeline'
import type { EditInfo } from './ConfirmPage.vue'
import type { NoteRecovery, RecoveryMedia } from '../core/noteRecovery'
import NotePage from './NotePage.vue'
import { defaultConfig, notesRoot, type Config } from '../core/config'
import { parseNoteFile } from '../core/note'
import {
  clearEditRecovery,
  listEditRecoveries,
  readNote,
  readCover,
  readEditRecoveryMedia,
  guardClose,
  findMovedNote,
  deleteNote,
  parseNoteSnapshot,
} from '../shell/tauri'

vi.mock('../shell/tauri', () => ({
  listEditRecoveries: vi.fn().mockResolvedValue([]),
  clearEditRecovery: vi.fn().mockResolvedValue(undefined),
  readNote: vi.fn(),
  parseNoteSnapshot: vi.fn(),
  findMovedNote: vi.fn(),
  listVaultTags: vi.fn().mockResolvedValue([]),
  guardClose: vi.fn().mockResolvedValue((): void => {}),
  deleteNote: vi.fn(),
  destroyWindow: vi.fn(),
  readCover: vi.fn(),
  readEditRecoveryMedia: vi.fn(),
}))
vi.mock('./ConfirmPage.vue', () => {
  const editor = {
    props: ['config', 'job', 'edit', 'recovery', 'recoveryMedia'],
    emits: ['configChanged', 'back', 'dirty', 'remove', 'fileConflict'],
    setup(
      props: { config: Config; job: Job; edit: EditInfo; recovery?: NoteRecovery; recoveryMedia?: RecoveryMedia },
      {
        emit,
        expose,
      }: SetupContext<{
        configChanged: [Config]
        back: []
        dirty: [boolean]
        remove: []
        fileConflict: []
      }>,
    ) {
      const openedAttachment = props.recoveryMedia?.attachments[0]?.name
      expose({ discardRecovery: () => Promise.resolve(true) })
      return () =>
        h('div', [
          h(
            'button',
            {
              'data-image-index': props.job.images?.[0]?.noteImageIndex,
              'data-image-width': props.job.images?.[0]?.width,
              'data-original-text': props.edit.originalText,
              'data-recovered-body': props.recovery?.draft.body,
              'data-recovered-crop': JSON.stringify(props.recovery?.images[0]?.crop),
              'data-recovered-attachment': openedAttachment,
              'data-image-name': props.job.images?.[0]?.file.name,
              'data-image-count': props.job.images?.length,
              'data-image-texts': JSON.stringify(props.job.draft?.image_texts ?? null),
              'data-body': props.job.draft?.body,
              'data-mode': props.job.mode,
              onClick: () =>
                emit('configChanged', {
                  ...props.config,
                  domains: [...props.config.domains, { id: 100, name: '新领域' }],
                }),
            },
            props.config.domains.map((d: Config['domains'][number]) => d.name).join(','),
          ),
          h('button', { class: 'test-back', onClick: () => emit('back') }, '返回'),
          h('button', { class: 'test-edit', onClick: () => emit('dirty', true) }, '修改'),
          h('button', { class: 'test-remove', onClick: () => emit('remove') }, '删除入口'),
          h('button', { class: 'test-save', onClick: () => emit('fileConflict') }, '保存修改'),
        ])
    },
  }
  return { default: editor }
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
  document.body.replaceChildren()
})
async function mountNote(path: string, onConfigChanged: (c: Config) => void = vi.fn(), onBack = vi.fn()) {
  const root = document.createElement('div')
  document.body.append(root)
  app = createApp(NotePage, { config: defaultConfig(), path, onConfigChanged, onBack })
  app.mount(root)
  for (let i = 0; i < 8; i++) await nextTick()
  return root
}

const version = (content: string, fileId?: string) =>
  parseNoteFile({ originalText: content, content, title: '笔记', stem: '笔记', domain: '其他', fileId })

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
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog]')?.textContent).toContain('另存我的修改'))
  const dialog = root.querySelector('[role=alertdialog]')!
  expect(dialog.textContent).toContain('你还没保存的修改仍在。')
  expect(dialog.textContent).toContain('另存我的修改')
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
  await vi.waitFor(() => expect(root.textContent).toContain('查看文件里的版本'))
})

it('保存时发现外部改动，打开冲突弹窗并保留当前编辑器', async () => {
  const latest = version('### 刚写入的外部版本\n\n**外部正文**')
  vi.mocked(readNote).mockResolvedValueOnce(version('旧内容')).mockResolvedValue(latest)
  const root = await mountNote('其他/笔记.md')
  root.querySelector<HTMLButtonElement>('.test-edit')!.click()
  await nextTick()
  root.querySelector<HTMLButtonElement>('.test-save')!.click()
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog]')?.textContent).toContain('其他软件中修改'))
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('旧内容')
  const click = (label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')]
      .find((button) => button.textContent?.trim() === label)!
      .click()
  click('查看文件里的版本')
  await vi.waitFor(() => expect(root.querySelector('[role=alertdialog] h3')?.textContent).toBe('刚写入的外部版本'))
  expect(root.querySelector('[role=alertdialog] strong')?.textContent).toBe('外部正文')
  click('使用此版本')
  await nextTick()
  expect(root.querySelector('[role=alertdialog]')?.textContent).toContain('使用此版本会放弃你未保存的修改。')
  click('放弃修改')
  await vi.waitFor(() => expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe(latest.content))
})

it('外部改名时通过文件标识跟到同一文件，删除使用新的路径和版本', async () => {
  vi.mocked(readNote)
    .mockResolvedValueOnce(version('原内容', 'disk-id'))
    .mockRejectedValueOnce(new Error('找不到这条笔记了'))
    .mockResolvedValueOnce(version('移动后的内容', 'disk-id'))
  vi.mocked(findMovedNote).mockResolvedValueOnce('新领域/新名字.md')
  vi.mocked(deleteNote).mockResolvedValueOnce({ images: [], recycleIds: ['deleted-id'] })
  const root = await mountNote('其他/笔记.md')
  await returnFromAnotherApp()
  expect(root.querySelector('[data-body]')?.getAttribute('data-body')).toBe('移动后的内容')
  root.querySelector<HTMLButtonElement>('.test-remove')!.click()
  await nextTick()
  const confirm = [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === '删除')!
  confirm.click()
  expect(deleteNote).toHaveBeenCalledWith('', '新领域/新名字.md', '移动后的内容', 'disk-id')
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
  const cancel = root.querySelector<HTMLButtonElement>('[role="alertdialog"] button.soft')
  if (!cancel) throw new Error('缺少继续编辑按钮')
  cancel.click()
  await nextTick()
  expect(root.querySelector('[role="alertdialog"]')).toBeNull()
  expect(back).not.toHaveBeenCalled()
  requestBack.click()
  await nextTick()
  const leave = root.querySelector<HTMLButtonElement>('[role="alertdialog"] button.primary')
  if (!leave) throw new Error('缺少不保存离开按钮')
  expect(leave.textContent).toBe('不保存，离开')
  leave.click()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(back).toHaveBeenCalledExactlyOnceWith(false)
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

it('重开有恢复副本的笔记先询问，恢复只打开编辑器不保存文件', async () => {
  vi.mocked(listEditRecoveries).mockResolvedValueOnce([recoveryRecord()])
  vi.mocked(readNote).mockResolvedValue(
    parseNoteFile({ originalText: '现在的文件', title: '测试', stem: '测试', domain: '其他', content: '原正文' }),
  )
  vi.mocked(parseNoteSnapshot).mockResolvedValueOnce(version('上次打开时完整文件'))
  const root = await mountNote('其他/测试.md')
  expect(root.textContent).toContain('恢复未保存的修改？')
  expect(root.textContent).toContain('恢复后，请保存笔记。')
  expect(root.textContent).toContain('文件已在其他软件中修改')
  const restore = [...root.querySelectorAll('button')].find((b) => b.textContent === '恢复修改')
  if (!restore) throw new Error('缺少恢复入口')
  restore.click()
  for (let i = 0; i < 8; i++) await nextTick()
  expect(root.querySelector('[data-recovered-body]')?.getAttribute('data-recovered-body')).toBe('恢复正文')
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
