// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, watch, type App } from 'vue'
import type { Editor } from '@tiptap/core'
import type * as TiptapVue from '@tiptap/vue-3'
import ConfirmPage, { type EditInfo } from './ConfirmPage.vue'
import { defaultConfig } from '../core/config'
import * as pipeline from '../core/pipeline'
import * as organize from '../core/organize'
import type { Job, JobImage } from '../core/pipeline'
import { parseNoteBody, type NoteImage } from '../core/note'
import { fromDraft, toDraft } from '../core/draft'
import type * as ImageTools from '../core/image'
import { cropForSave } from '../core/image'
import {
  openLink,
  readCover,
  openNote,
  readVideoAttachment,
  revealNoteFile,
  saveEditRecovery,
  clearEditRecovery,
  saveNote,
  cleanReplacedAttachments,
  writeNote,
  noteDestination,
  writeAttachment,
  removeAttachment,
  saveConfig,
} from '../shell/tauri'
import { NoteRecoverySchema, type NoteRecovery, type RecoveryMedia } from '../core/noteRecovery'
import type { SearchTarget } from '../core/library'
import { noteMatches, targetIndex } from '../components/noteMatches'
import { current, dismiss } from '../components/useToast'
import ToastHost from '../components/ToastHost.vue'
import { editedImageAttrs } from '../editor/inlineImage'

vi.mock('../core/image', async (original) => ({
  ...(await original<typeof ImageTools>()),
  cropForSave: vi.fn(),
}))

let editor: Editor | undefined
// 只捕获真实 useEditor 返回的实例，编辑/序列化/组件 DOM 均使用项目实际实现。
vi.mock('@tiptap/vue-3', async (importOriginal) => {
  const actual = await importOriginal<typeof TiptapVue>()
  return {
    ...actual,
    useEditor: (options: Parameters<typeof actual.useEditor>[0]) => {
      const instance = actual.useEditor(options)
      watch(instance, (value) => (editor = value))
      return instance
    },
  }
})
vi.mock('../shell/tauri', () => ({
  httpFetch: vi.fn(),
  appendUsage: vi.fn(),
  ensureSubfolder: vi.fn().mockResolvedValue(undefined),
  openLink: vi.fn(),
  readCover: vi.fn(),
  openNote: vi.fn(),
  readVideoAttachment: vi.fn(),
  revealNoteFile: vi.fn(),
  saveEditRecovery: vi.fn().mockResolvedValue(undefined),
  clearEditRecovery: vi.fn().mockResolvedValue(undefined),
  saveNote: vi.fn(),
  cleanReplacedAttachments: vi.fn(),
  writeNote: vi.fn(),
  noteDestination: vi.fn(async (_root: string, domain: string, staysAtRoot = false) =>
    staysAtRoot && domain === '其他' ? '' : domain,
  ),
  writeAttachment: vi.fn(),
  removeAttachment: vi.fn(),
  saveConfig: vi.fn(),
}))
let app: App
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(saveEditRecovery).mockResolvedValue(undefined)
  vi.mocked(clearEditRecovery).mockResolvedValue(undefined)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:isolated')
      static revokeObjectURL = vi.fn()
    },
  )
  vi.mocked(cropForSave).mockResolvedValue(new Blob(['cropped'], { type: 'image/png' }))
  vi.mocked(writeAttachment).mockResolvedValue('附件/2026-10/新裁剪.png')
  vi.mocked(removeAttachment).mockResolvedValue(undefined)
})
afterEach(() => {
  app?.unmount()
  localStorage.clear()
  dismiss()
  vi.restoreAllMocks()
  document.body.replaceChildren()
  editor = undefined
  vi.unstubAllGlobals()
})
let editStem = '旧标题'
/** 个别用例要给打开的笔记补充字段（如附件文件夹状态） */
let editExtra: Partial<EditInfo> = {}
async function mount(
  body = '原始正文',
  editMode = true,
  pictures?: { files: JobImage[]; saved: NoteImage[] },
  recovery?: NoteRecovery,
  suggestion?: string,
  source = '',
  mode: Job['mode'] = '原文精修',
  type: Job['type'] = '文字',
  transcript?: string,
  imageTexts?: string[],
  videoFile?: File,
  videoPath?: string,
  recoveryMedia?: RecoveryMedia,
  frameTimes?: number[],
  searchTarget?: SearchTarget,
  media?: Pick<Job, 'timing' | 'waveform' | 'frameLinks' | 'draftMedia' | 'edits' | 'mediaRange'>,
) {
  const config = reactive(defaultConfig())
  config.domains.unshift({ id: 1, name: '为人处世' })
  const job: Job = {
    ...media,
    frameTimes,
    fileName: '旧标题.md',
    type,
    mode,
    transcript,
    steps: [],
    images: pictures?.files,
    draft: {
      title: '旧标题',
      domainId: suggestion ? 99 : 1,
      suggestedDomain: suggestion,
      tags: [],
      keywords: [],
      summary: '',
      body,
      image_captions: [],
      image_texts: imageTexts,
    },
  }
  const edit: EditInfo = reactive({
    originalText: '打开时完整文件',
    path: '为人处世/旧标题.md',
    stem: editStem,
    meta: {
      domain: '为人处世',
      type: '文字',
      mode: '原文精修',
      source,
      platform: '',
      author: '',
      created: '2026-10-23',
      cover: pictures?.saved[0]?.path ?? '',
      video: type === '视频' ? videoPath : undefined,
      audio: type === '音频' ? videoPath : undefined,
    },
    images: pictures?.saved ?? [],
    missing: 0,
    ...editExtra,
  })
  const dirty = vi.fn()
  const saved = vi.fn()
  const back = vi.fn()
  const edited = vi.fn()
  const fileConflict = vi.fn()
  const acceptVersion = vi.fn()
  const remove = vi.fn()
  const fileState = reactive({ blocked: false, recoveryPaused: false, active: true })
  const goSettings = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  const componentProps = {
    config,
    searchTarget,
    job,
    videoFile: type === '视频' ? videoFile : undefined,
    audioFile: type === '音频' ? videoFile : undefined,
    existingTags: [],
    edit: editMode ? edit : undefined,
    recovery,
    recoveryMedia,
    onDirty: dirty,
    onSaved: saved,
    onBack: back,
    onEdited: edited,
    onFileConflict: fileConflict,
    onAcceptVersion: acceptVersion,
    onRemove: remove,
    onGoSettings: goSettings,
    // 和笔记页一样：保存后笔记的位置跟着变
    onUpdated: (path: string, originalText: string) =>
      Object.assign(edit, { path, originalText, stem: path.split('/').pop()!.replace(/\.md$/i, '') }),
    onConfigChanged: (next: typeof config) => Object.assign(config, next),
  }
  let controller: InstanceType<typeof ConfirmPage> | null = null
  app = createApp({
    render: () => [
      h(ConfirmPage, {
        ...componentProps,
        fileBlocked: fileState.blocked,
        active: fileState.active,
        recoveryPaused: fileState.recoveryPaused,
        ref: (instance) => {
          controller = instance as InstanceType<typeof ConfirmPage> | null
        },
      }),
      h(ToastHost),
    ],
  })
  // Vue 的实例通过 defineExpose 暴露恢复副本的明确放弃入口。
  app.mount(root)
  await nextTick()
  const titleField = root.querySelector<HTMLTextAreaElement>('textarea.title')
  const save = root.querySelector<HTMLButtonElement>('.action-row .btn-primary')
  if (!titleField || !save || !editor) throw new Error('确认页未就绪')
  const title = titleField
  const currentEditor = editor
  // jsdom没有选区布局，焦点/滚动的可视结果用浏览器验证。
  currentEditor.setOptions({ editorProps: { handleScrollToSelection: () => true } })
  async function setTitle(value: string) {
    title.value = value
    title.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }
  async function flush() {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
  }
  return {
    root,
    dirty,
    saved,
    back,
    edited,
    fileConflict,
    acceptVersion,
    remove,
    fileState,
    goSettings,
    save,
    setTitle,
    flush,
    editor: currentEditor,
    job,
    config,
    draftMedia: () => controller?.draftMedia(),
    overwriteFile: (text: string, id: string) => controller?.overwriteFile(text, id),
    saveCopy: () => controller?.saveCopy(),
    discardRecovery: () => {
      if (!controller) throw new Error('确认页已卸载')
      return controller.discardRecovery()
    },
  }
}

it.each([false, true])('收藏时的想法默认显示两行，支持清空和单独保存，重开=%s', async (editing) => {
  const view = await mount('原始正文', editing)
  const input = view.root.querySelector<HTMLTextAreaElement>('[data-note-field="收藏时的想法"]')!
  expect(input?.rows).toBe(2)
  expect(input.placeholder).toBe('哪一点让你想把它存下来？')
  const clear = () => view.root.querySelector<HTMLButtonElement>('[aria-label="清空想法"]')
  expect(clear()).toBeNull()
  const text = '看到这里想起\n上次的设计评审\n下周再试试'
  const type = async () => {
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  }
  await type()
  expect(view.save.disabled).toBe(false)
  clear()!.click()
  await nextTick()
  expect(input.value).toBe('')
  expect(clear()).toBeNull()
  expect(document.activeElement).toBe(input)
  if (editing) expect(view.save.disabled).toBe(true)
  await type()
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const md = editing ? vi.mocked(saveNote).mock.calls[0][4] : vi.mocked(writeNote).mock.calls[0][3]
  expect(md).toContain('collection_thought: ' + JSON.stringify(text))
  if (editing) {
    expect(view.save.disabled).toBe(true)
    clear()!.click()
    await nextTick()
    view.save.click()
    await view.flush()
    expect(vi.mocked(saveNote).mock.calls[1][4]).not.toContain('collection_thought')
  }
})

it('从笔记属性定位 Markdown，并用系统默认播放器打开已保留的原视频', async () => {
  const view = await mount(
    undefined,
    true,
    undefined,
    undefined,
    undefined,
    '',
    '视觉收藏',
    '视频',
    undefined,
    undefined,
    undefined,
    '../附件/2026-12/网页动效.mp4',
  )
  const reveal = view.root.querySelector<HTMLButtonElement>('.reveal-note')!
  view.config.domains[0].name = '新领域'
  await nextTick()
  expect(reveal.querySelector('.save-domain')?.textContent).toContain('新领域')
  expect(reveal.querySelector('.reveal-domain')?.textContent).toContain('为人处世')
  expect(reveal.textContent).toContain('定位')
  reveal.click()
  expect(revealNoteFile).toHaveBeenCalledWith('', '为人处世/旧标题.md')
  const attachment = view.root.querySelector<HTMLButtonElement>('.note-attachments .attachment-open')!
  expect(attachment.textContent?.trim()).toBe('网页动效.mp4')
  attachment.click()
  await view.flush()
  expect(openNote).toHaveBeenCalledWith('', '附件/2026-12/网页动效.mp4', false)
  expect(readVideoAttachment).not.toHaveBeenCalled()
})

it('Windows 打开前移入播放器，关闭时无需等延迟的 close 事件', async () => {
  const platform = await import('../shell/platform')
  vi.spyOn(platform, 'isWindows', 'get').mockReturnValue(true)
  const file = new File(['video'], '教程.mp4', { type: 'video/mp4' })
  const view = await mount(
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    '',
    '视觉收藏',
    '视频',
    '',
    undefined,
    file,
  )
  const player = view.root.querySelector('video')!
  const dialog = view.root.querySelector('dialog')!
  const show = vi.fn(() => {
    dialog.open = true
    return dialog.contains(player)
  })
  dialog.showModal = show
  dialog.close = () => {
    dialog.open = false
  }
  view.root.querySelector<HTMLButtonElement>('[aria-label="放大视频"]')!.click()
  await view.flush()
  expect(show).toHaveReturnedWith(true)
  dialog.querySelector<HTMLButtonElement>('[aria-label="关闭放大视频"]')!.click()
  await view.flush()
  expect(dialog.open).toBe(false)
  expect(view.root.querySelector('.video-panel > .video-unit video')).toBe(player)
  const load = vi.spyOn(player, 'load').mockImplementation(() => {})
  expect(player.hasAttribute('src')).toBe(true)
  app.unmount()
  expect(player.hasAttribute('src')).toBe(false)
  expect(load).toHaveBeenCalledOnce()
})

it('在放大页内反馈截帧成功，关闭后普通视图保留相同的截图总数', async () => {
  const file = new File(['video'], '网页动效.mp4', { type: 'video/mp4' })
  const view = await mount(
    undefined,
    false,
    undefined,
    undefined,
    undefined,
    '',
    '视觉收藏',
    '视频',
    '',
    undefined,
    file,
  )
  const player = view.root.querySelector('video')!
  Object.defineProperties(player, { videoWidth: { value: 640 }, videoHeight: { value: 360 }, readyState: { value: 2 } })
  vi.spyOn(player, 'pause').mockImplementation(() => {})
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    getImageData: () => ({ data: [0, 0, 0, 255] }),
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(new Blob(['frame'])))
  const dialog = view.root.querySelector('dialog')!
  dialog.showModal = () => {
    dialog.open = true
  }
  dialog.close = () => {
    dialog.open = false
    dialog.dispatchEvent(new Event('close'))
  }
  view.root.querySelector<HTMLButtonElement>('[aria-label="放大视频"]')!.click()
  await nextTick()
  dialog.querySelector<HTMLButtonElement>('.video-capture-button')!.click()
  await view.flush()
  expect(drawImage).toHaveBeenCalledWith(player, 0, 0)
  expect(view.root.querySelector('[popover="manual"] [role="status"]')?.textContent).toContain('截取成功')
  expect(dialog.querySelector('.frame-count')?.textContent).toContain('已截取 1 张')
  dialog.querySelector<HTMLButtonElement>('[aria-label="关闭放大视频"]')!.click()
  await view.flush()
  expect(view.root.querySelector('.video-heading-row .frame-count')?.textContent?.trim()).toBe('1 张')
})

it('右键和图片操作按钮都能复制当前裁剪范围', async () => {
  const file = new File(['image'], '网页动效.png', { type: 'image/png' })
  const crop = { x: 8, y: 10, w: 120, h: 90 }
  const write = vi.fn().mockResolvedValue(undefined)
  const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
  vi.stubGlobal(
    'ClipboardItem',
    class {
      constructor(readonly data: Record<string, Promise<Blob>>) {}
    },
  )
  const view = await mount(undefined, false, { files: [{ file, crop }], saved: [] })
  const picture = view.root.querySelector<HTMLButtonElement>('.pic-crop')!
  const copy = () =>
    [...view.root.querySelectorAll<HTMLButtonElement>('.pic-tools button')].find(
      (button) => button.textContent === '复制',
    )!
  picture.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await nextTick()
  expect(copy()).toBeDefined()
  copy().click()
  await view.flush()
  if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  expect(cropForSave).toHaveBeenCalledWith(file, crop, 'image/png')
  expect(write).toHaveBeenCalledOnce()
  await expect(write.mock.calls[0][0][0].data['image/png']).resolves.toBeInstanceOf(Blob)
  expect(current.value?.text).toBe('图片已复制。')
  view.root.querySelector<HTMLButtonElement>('.pic-menu')!.click()
  await nextTick()
  expect(copy()).toBeDefined()
})

it('大图预览可以用滚轮缩放和恢复，并从标题右侧关闭', async () => {
  const file = new File(['image'], '网页动效.png', { type: 'image/png' })
  const view = await mount(undefined, false, { files: [{ file, crop: null }], saved: [] })
  view.root.querySelector<HTMLButtonElement>('.pic-crop')!.click()
  await nextTick()
  const viewport = document.querySelector<HTMLElement>('.image-preview-viewport')!
  const image = viewport.querySelector('img')!
  viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }))
  await nextTick()
  expect(image.style.transform).toContain('scale(1.25)')
  document.querySelector<HTMLButtonElement>('[aria-label="适应窗口"]')!.click()
  await nextTick()
  expect(image.style.transform).toContain('scale(1)')
  document.querySelector<HTMLButtonElement>('[role="alertdialog"] header [aria-label="关闭"]')!.click()
  await nextTick()
  expect(document.querySelector('.image-preview')).toBeNull()
})

it('附件为空显示无，Obsidian 收藏库也只提供定位源文件', async () => {
  const view = await mount()
  view.config.vault.kind = 'obsidian'
  await nextTick()
  expect(view.root.querySelector('.attachment-empty')?.textContent?.trim()).toBe('无')
  expect(view.root.querySelector('.actions .reveal-note')?.getAttribute('title')).toContain('在资源管理器中显示')
  expect(view.root.textContent).not.toContain('在 Obsidian 中打开')
})

it('文件有改动没处理时，点删除说明原因，不直接删除', async () => {
  const view = await mount()
  view.fileState.blocked = true
  await nextTick()
  const button = view.root.querySelector<HTMLButtonElement>('.btn-delete')
  expect(button?.disabled).toBe(false)
  button?.click()
  expect(current.value?.text).toContain('暂时不能删除')
  expect(view.remove).not.toHaveBeenCalled()
  view.fileState.blocked = false
  await nextTick()
  button?.click()
  expect(view.remove).toHaveBeenCalledOnce()
  dismiss()
})

it('选中文字可以加高亮，保存为 Markdown 后重开还能取消', async () => {
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const view = await mount('这段值得回顾。')
  editor!.commands.setTextSelection({ from: 3, to: 7 })
  await nextTick()
  const highlight = view.root.querySelector<HTMLButtonElement>('[aria-label="标注"]')!
  expect(highlight.disabled).toBe(false)
  expect(highlight.title).toBe('标注（Ctrl+H）')
  editor!.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', ctrlKey: true, bubbles: true }))
  await nextTick()
  expect(view.root.querySelector('mark')?.textContent).toBe('值得回顾')
  view.save.click()
  await view.flush()
  const body = parseNoteBody(vi.mocked(saveNote).mock.calls[0][4].replace(/^---[\s\S]*?\n---\n/, '')).body
  expect(body).toBe('这段==值得回顾==。')
  app.unmount()
  const reopened = await mount(body)
  expect(reopened.root.querySelector('mark')?.textContent).toBe('值得回顾')
  editor!.commands.setTextSelection({ from: 3, to: 7 })
  await nextTick()
  reopened.root.querySelector<HTMLButtonElement>('[aria-label="标注"]')!.click()
  await nextTick()
  expect(reopened.root.querySelector('mark')).toBeNull()
})

it('把文件拖到正文开头，保存后图片仍属于正文', async () => {
  const file = new File(['image'], '插图.png', { type: 'image/png' })
  vi.mocked(writeAttachment).mockImplementation(async (_root, _month, name) => `附件/2026-10/${name}`)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const view = await mount('原始正文')
  const drop = new MouseEvent('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [file], types: ['Files'], getData: () => '' } })
  vi.spyOn(editor!.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 })
  editor!.view.dom.dispatchEvent(drop)
  await nextTick()
  expect(view.root.querySelector('.body-pic')).not.toBeNull()
  expect(writeAttachment).not.toHaveBeenCalled()
  view.save.click()
  await view.flush()
  const markdown = vi.mocked(saveNote).mock.calls[0][4].replace(/^---[\s\S]*?\n---\n/, '')
  const note = parseNoteBody(markdown)
  expect(note.images).toEqual([])
  expect(note.attachments).toEqual([])
  expect(note.body).toMatch(/^!\[插图\]\(.*附件\/.*\.png\)\n\n原始正文$/)
})

it('在正文里粘贴截图，图片插在光标处，保存后仍属于正文', async () => {
  const file = new File(['image'], 'image.png', { type: 'image/png' })
  vi.mocked(writeAttachment).mockImplementation(async (_root, _month, name) => `附件/2026-10/${name}`)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const view = await mount('原始正文')
  view.editor.commands.setTextSelection(1)
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [file], getData: () => '' } })
  editor!.view.dom.dispatchEvent(paste)
  await nextTick()
  expect(view.root.querySelector('.body-pic')).not.toBeNull()
  view.save.click()
  await view.flush()
  const markdown = vi.mocked(saveNote).mock.calls[0][4].replace(/^---[\s\S]*?\n---\n/, '')
  expect(parseNoteBody(markdown).body).toMatch(/^!\[image\]\(.*附件\/.*\.png\)\n\n原始正文$/)
})

it('新笔记在正文里粘贴截图，保存时写进附件，链接指向附件', async () => {
  const file = new File(['image'], 'image.png', { type: 'image/png' })
  vi.mocked(writeAttachment).mockImplementation(async (_root, _month, name) => `附件/2026-10/${name}`)
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  const view = await mount('原始正文', false)
  view.editor.commands.setTextSelection(1)
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [file], getData: () => '' } })
  editor!.view.dom.dispatchEvent(paste)
  await nextTick()
  expect(view.root.querySelector('.body-pic')).not.toBeNull()
  view.save.click()
  await view.flush()
  expect(writeAttachment).toHaveBeenCalledOnce()
  const markdown = vi.mocked(writeNote).mock.calls[0][3].replace(/^---[\s\S]*?\n---\n/, '')
  expect(parseNoteBody(markdown).body).toMatch(/^!\[image\]\(\.\.\/附件\/2026-10\/.*\.png\)\n\n原始正文$/)
})

it('新插入的正文图片调整大小后写成 <img width>，保存时图片文件照样写入附件', async () => {
  const file = new File(['image'], 'image.png', { type: 'image/png' })
  vi.mocked(writeAttachment).mockImplementation(async (_root, _month, name) => `附件/2026-10/${name}`)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const view = await mount('原始正文')
  view.editor.commands.setTextSelection(1)
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', { value: { files: [file], getData: () => '' } })
  editor!.view.dom.dispatchEvent(paste)
  await nextTick()
  let pos = -1
  editor!.state.doc.descendants((node, p) => {
    if (node.type.name === 'image') pos = p
  })
  editor!.commands.command(({ tr }) => {
    tr.setNodeMarkup(pos, undefined, editedImageAttrs(tr.doc.nodeAt(pos)!.attrs, { width: 180 }))
    return true
  })
  view.save.click()
  await view.flush()
  expect(writeAttachment).toHaveBeenCalledOnce()
  const markdown = vi.mocked(saveNote).mock.calls[0][4]
  expect(markdown).toMatch(/<img src="[^"]*2026-10[^"]*" alt="image" width="180" \/>/)
})

it('从工具栏插图，失败时保留可恢复的图片，重试只留下成功写入的图片', async () => {
  const file = new File(['image'], '插图.png', { type: 'image/png' })
  vi.mocked(writeAttachment).mockImplementation(async (_root, _month, name) => `附件/2026-10/${name}`)
  vi.mocked(saveNote).mockRejectedValueOnce(new Error('磁盘不可写')).mockResolvedValue('为人处世/旧标题.md')
  const view = await mount()
  const picker = view.root.querySelector<HTMLInputElement>('input[accept="image/*"]')!
  const choose = vi.spyOn(picker, 'click')
  view.root.querySelector<HTMLButtonElement>('[aria-label="插入图片"]')!.click()
  expect(choose).toHaveBeenCalledOnce()
  Object.defineProperty(picker, 'files', { value: [file] })
  view.editor.commands.setTextSelection(1)
  picker.dispatchEvent(new Event('change'))
  await nextTick()
  view.save.click()
  await view.flush()
  const failedPath = await vi.mocked(writeAttachment).mock.results[0].value
  expect(removeAttachment).toHaveBeenCalledWith(expect.any(String), failedPath)
  const [recovery, media] = vi.mocked(saveEditRecovery).mock.calls.at(-1)!
  expect(recovery.draft.body).toContain('![插图]')
  expect(media?.inlineImages?.[0].file).toBe(file)
  app.unmount()

  const reopened = await mount(
    '原始正文',
    true,
    undefined,
    recovery,
    undefined,
    '',
    '原文精修',
    '文字',
    undefined,
    undefined,
    undefined,
    undefined,
    media,
  )
  await reopened.flush()
  expect(reopened.root.querySelector<HTMLImageElement>('.body-pic img')?.src).toContain('blob:')
  reopened.save.click()
  await reopened.flush()
  expect(saveNote).toHaveBeenCalledTimes(2)
  expect(clearEditRecovery).toHaveBeenCalledWith(expect.any(String), recovery.path)
  expect(reopened.save.disabled).toBe(true)
})
it('建议新领域复用新增入口，确认后更新领域列表和本笔记选择', async () => {
  const view = await mount('正文', false, undefined, undefined, '摄影技巧')
  const row = view.root.querySelector('.domain-suggestion')
  expect(row?.textContent).toContain('建议新建：摄影技巧')
  const create = row?.querySelector('button')
  if (!create) throw new Error('缺少新建入口')
  expect(view.job.draft?.domainId).toBe(99)
  create.click()
  await view.flush()
  const name = view.root.querySelector<HTMLInputElement>('[aria-label="新领域的名字"]')
  expect(name?.value).toBe('摄影技巧')
  const confirm = [...view.root.querySelectorAll<HTMLButtonElement>('.dialog button')].find(
    (b) => b.textContent === '新增并选择',
  )
  if (!confirm) throw new Error('缺少创建确认按钮')
  vi.mocked(saveConfig).mockResolvedValue(undefined)
  confirm.click()
  await view.flush()
  expect(saveConfig).toHaveBeenCalledTimes(1)
  expect(view.config.domains.map((d) => d.name)).toEqual(['为人处世', '摄影技巧', '其他'])
  expect(view.root.querySelector('[aria-label="领域"]')?.textContent).toContain('摄影技巧')
  expect(view.root.querySelector('.domain-suggestion')).toBeNull()
})
it.each(['其他', '为人处世', '设计/UI', '字'])('确认页不显示不合规或重名建议：%s', async (suggestion) => {
  const view = await mount('正文', false, undefined, undefined, suggestion)
  expect(view.root.querySelector('.domain-suggestion')).toBeNull()
})
it('已有笔记页不显示领域建议', async () => {
  const view = await mount('正文', true, undefined, undefined, '摄影技巧')
  expect(view.root.querySelector('.domain-suggestion')).toBeNull()
})
it('已有笔记停顿后仅保存恢复副本，重开恢复后仍须主动保存', async () => {
  const first = await mount()
  await first.setTitle('恢复标题')
  const thought = first.root.querySelector<HTMLTextAreaElement>('.thought')!
  thought.value = '多行\n想法'.repeat(200)
  thought.dispatchEvent(new Event('input', { bubbles: true }))
  first.editor.commands.insertContent('未保存正文')
  await new Promise((resolve) => setTimeout(resolve, 850))
  const record = vi.mocked(saveEditRecovery).mock.calls.at(-1)?.[0]
  if (!record) throw new Error('未保存恢复副本')
  expect(record.originalText).toBe('打开时完整文件')
  expect(record.draft.title).toBe('恢复标题')
  expect(record.draft.body).toContain('未保存正文')
  expect(saveNote).not.toHaveBeenCalled()
  app.unmount()
  const restored = await mount('原始正文', true, undefined, NoteRecoverySchema.parse(record))
  await restored.flush()
  expect(restored.root.querySelector<HTMLTextAreaElement>('.thought')?.value).toBe(thought.value)
  expect(restored.editor.getText()).toContain('未保存正文')
  expect(restored.save.disabled).toBe(false)
  expect(saveNote).not.toHaveBeenCalled()
  vi.mocked(saveNote).mockResolvedValue('为人处世/恢复标题.md')
  restored.save.click()
  await restored.flush()
  expect(vi.mocked(saveNote).mock.calls[0][4]).toContain('未保存正文')
  expect(clearEditRecovery).toHaveBeenCalledWith(expect.any(String), record.path)
})
it('恢复正文仍使用旧读取基线，外部改动冲突不清除恢复内容', async () => {
  const record: NoteRecovery = {
    version: 1,
    root: '',
    path: '为人处世/旧标题.md',
    savedAt: 1,
    originalText: '更早的文件',
    draft: {
      title: '旧标题',
      domainId: 1,
      tags: ['恢复标签'],
      keywords: [],
      summary: '',
      body: '恢复的修改',
      image_captions: [],
    },
    images: [],
  }
  const view = await mount('别处修改的新正文', true, undefined, record)
  await view.flush()
  vi.mocked(saveNote).mockRejectedValueOnce(new Error('笔记已在别处修改，请重新打开'))
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[0][5]).toBe('更早的文件')
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  expect(view.editor.getText()).toBe('恢复的修改')
})
it('恢复副本写入失败会提示，正式笔记不被自动修改', async () => {
  vi.mocked(saveEditRecovery).mockRejectedValueOnce(new Error('隔离磁盘满'))
  const view = await mount()
  await view.setTitle('等待恢复')
  await new Promise((resolve) => setTimeout(resolve, 850))
  await nextTick()
  expect(view.root.textContent).toContain('本地恢复副本未能更新')
  expect(view.save.disabled).toBe(false)
  expect(saveNote).not.toHaveBeenCalled()
})
it('明确放弃会取消尚未落盘的定时写入，之后不复活恢复副本', async () => {
  const view = await mount()
  await view.setTitle('即将放弃')
  expect(await view.discardRecovery()).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 850))
  expect(clearEditRecovery).toHaveBeenCalled()
  expect(saveEditRecovery).not.toHaveBeenCalled()
  expect(saveNote).not.toHaveBeenCalled()
})
it('持续输入也定期保留检查点，不会一直等待停止输入', async () => {
  vi.useFakeTimers()
  try {
    const view = await mount()
    for (let i = 0; i < 6; i++) {
      await view.setTitle(`连续修改${i}`)
      await vi.advanceTimersByTimeAsync(150)
    }
    expect(saveEditRecovery).toHaveBeenCalledWith(
      expect.objectContaining({ draft: expect.objectContaining({ title: '连续修改5' }) }),
      { attachments: [], frames: [] },
    )
    expect(saveNote).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
it('恢复上次已保存裁剪后的“恢复原图”操作仍是待保存，并从源图保存', async () => {
  const images = picture()
  const record: NoteRecovery = {
    version: 1,
    root: '',
    path: '为人处世/旧标题.md',
    savedAt: 1,
    originalText: '打开时完整文件',
    draft: { title: '旧标题', domainId: 1, tags: [], keywords: [], summary: '', body: '正文', image_captions: [] },
    images: [{ index: 0, source: images.saved[0].path, savedCrop: { x: 10, y: 10, w: 80, h: 60 }, crop: null }],
  }
  const view = await mount(
    '正文',
    true,
    { files: images.files, saved: [{ ...images.saved[0], path: '../附件/已保存裁剪.png' }] },
    record,
  )
  expect(view.save.disabled).toBe(false)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  expect(cropForSave).toHaveBeenCalledWith(images.files[0].file, null)
  expect(vi.mocked(saveNote).mock.calls[0][4]).toContain('新裁剪.png')
})
async function cropFirst(root: HTMLElement) {
  root.querySelector<HTMLButtonElement>('.pic-menu')?.click()
  await nextTick()
  const button = root.querySelector<HTMLButtonElement>('.pic-tools button[aria-label="调整裁剪"]')
  if (!button) throw new Error('编辑页没有裁剪入口')
  button.click()
  await nextTick()
  const img = document.querySelector<HTMLImageElement>('.dialog .frame img')
  const stage = document.querySelector<HTMLElement>('.dialog .stage')
  if (!img || !stage) throw new Error('裁剪弹窗没有打开')
  Object.defineProperties(stage, { clientWidth: { value: 600 }, clientHeight: { value: 500 } })
  Object.defineProperties(img, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } })
  img.dispatchEvent(new Event('load'))
  await nextTick()
  const left = document.querySelector<HTMLButtonElement>('.dialog .handle.w')
  const done = document.querySelector<HTMLButtonElement>('.dialog .buttons button.primary')
  if (!left || !done) throw new Error('缺少裁剪控件')
  left.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }))
  done.click()
  await nextTick()
}
function picture() {
  return {
    files: [{ file: new File(['original'], '原图.png', { type: 'image/png' }), noteImageIndex: 0 }],
    saved: [{ path: '../附件/原图.png', caption: '原始说明' }],
  }
}

it('提取内容的图片显示原图对照：完整原图、选区、按序文字和没有文字的那张；不显示摘要', async () => {
  const pictures = {
    files: [
      {
        file: new File(['chat'], '聊天.png', { type: 'image/png' }),
        noteImageIndex: 0,
        region: { x: 10, y: 20, w: 50, h: 40 },
      },
      { file: new File(['board'], '白板.png', { type: 'image/png' }), noteImageIndex: 1 },
    ],
    saved: [
      { path: '../附件/聊天.png', caption: '聊天截图' },
      { path: '../附件/白板.png', caption: '白板' },
    ],
  }
  const view = await mount(
    '### 第 1 张\n\n第一条消息\n第二条消息\n\n### 第 2 张',
    false,
    pictures,
    undefined,
    undefined,
    '',
    '提取内容',
    '图片',
    undefined,
    ['第一条消息\n第二条消息', ''],
  )
  expect(view.root.querySelector('label.summary')).toBeNull()
  const tab = [...view.root.querySelectorAll<HTMLButtonElement>('.tab')].find(
    (button) => button.textContent?.trim() === '原图对照',
  )
  if (!tab) throw new Error('缺少原图对照标签')
  tab.click()
  await view.flush()
  const panel = view.root.querySelector<HTMLElement>('[aria-label="原图对照"]')
  if (!panel) throw new Error('缺少原图对照面板')
  expect(panel.textContent).toContain('第 1 张 / 共 2 张')
  expect(panel.textContent).toContain('识别文字')
  expect(panel.textContent).toContain('第一条消息')
  const images = panel.querySelectorAll('img')
  expect(images).toHaveLength(1)
  Object.defineProperties(images[0], { naturalWidth: { value: 200 }, naturalHeight: { value: 100 } })
  images[0].dispatchEvent(new Event('load'))
  await nextTick()
  expect(panel.querySelector('.region')).not.toBeNull()
  const next = [...panel.querySelectorAll('button')].find((button) => button.textContent?.trim() === '下一张')
  expect(next).toBeDefined()
  next?.click()
  await nextTick()
  expect(panel.textContent).toContain('第 2 张 / 共 2 张')
  expect(panel.textContent).toContain('这张图没有识别到文字。')
  expect(panel.textContent).not.toContain('第一条消息')
  const remove = async (index: number) => {
    view.root.querySelectorAll<HTMLButtonElement>('.frame-remove')[index].click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('.dialog button.danger')!.click()
    await view.flush()
  }
  await remove(1)
  expect(panel.querySelector('img')?.alt).toBe('聊天.png')
  expect(panel.textContent).not.toContain('下一张')
  expect(view.root.querySelector('.body-notice')).toBeNull()
  await remove(0)
  await vi.waitFor(() => expect(view.root.querySelector('[aria-label="原图对照"]')).toBeNull())
  expect(view.root.querySelector('.tiptap')?.textContent).toContain('第一条消息')
})

/** 在属性栏里选一个领域；测试环境没有 scrollIntoView，临时补上 */
async function chooseDomain(root: HTMLElement, name: string) {
  const previous = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  try {
    root.querySelector<HTMLButtonElement>('[aria-label="领域"]')!.click()
    await nextTick()
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (o) => o.textContent?.trim() === name,
    )
    if (!option) throw new Error(`缺少领域选项：${name}`)
    option.click()
    await nextTick()
  } finally {
    if (previous) Object.defineProperty(Element.prototype, 'scrollIntoView', previous)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  }
}

it('提取内容多图正文可自由编辑，保存只写确认过的正文和两张原图', async () => {
  const pictures = {
    files: [
      { file: new File(['chat'], '聊天.png', { type: 'image/png' }), noteImageIndex: 0 },
      { file: new File(['board'], '白板.png', { type: 'image/png' }), noteImageIndex: 1 },
    ],
    saved: [
      { path: '../附件/聊天.png', caption: '聊天截图' },
      { path: '../附件/白板.png', caption: '白板' },
    ],
  }
  const texts = ['第一条消息\n第二条消息', '白板上的三条结论']
  const view = await mount(
    '第一条消息\n\n第二条消息\n\n白板上的三条结论',
    false,
    pictures,
    undefined,
    undefined,
    '',
    '提取内容',
    '图片',
    undefined,
    texts,
  )
  view.editor.commands.insertContent('编辑补充')
  await nextTick()
  vi.mocked(writeAttachment).mockImplementation(async (_root, _month, name) => `附件/2026-10/${name}`)
  vi.mocked(writeNote).mockResolvedValue('其他/提取.md')
  view.save.click()
  await view.flush()
  const md = vi.mocked(writeNote).mock.calls[0][3]
  expect(md).not.toContain('extract_texts')
  expect(md).not.toContain('第 1 张')
  expect(md).not.toContain('第 2 张')
  expect(md).toContain('编辑补充')
  expect(writeAttachment).toHaveBeenCalledTimes(2)
  const parsed = parseNoteBody(md.slice(md.indexOf('\n---\n') + 5))
  expect(parsed.images).toHaveLength(2)
  expect(parsed.body).toContain('编辑补充')
  expect(parsed.body).not.toContain('第 1 张')
})

it('重开提取内容笔记时右侧仍显示两张原图，没有识别初稿也不误报缺字', async () => {
  const pictures = {
    files: [
      { file: new File(['chat'], '聊天.png', { type: 'image/png' }), noteImageIndex: 0 },
      { file: new File(['board'], '白板.png', { type: 'image/png' }), noteImageIndex: 1 },
    ],
    saved: [
      { path: '../附件/聊天.png', caption: '聊天截图' },
      { path: '../附件/白板.png', caption: '白板' },
    ],
  }
  const view = await mount('改好的第一段\n\n改好的第二段', true, pictures, undefined, undefined, '', '提取内容', '图片')
  expect(view.root.textContent).toContain('改好的第一段')
  const tab = [...view.root.querySelectorAll<HTMLButtonElement>('.tab')].find(
    (button) => button.textContent?.trim() === '原图对照',
  )
  if (!tab) throw new Error('缺少原图对照标签')
  tab.click()
  await view.flush()
  const panel = view.root.querySelector<HTMLElement>('[aria-label="原图对照"]')
  if (!panel) throw new Error('缺少原图对照面板')
  expect(panel.querySelectorAll('img')).toHaveLength(1)
  expect(panel.textContent).toContain('识别文字以左侧正文为准')
  expect(panel.textContent).not.toContain('没有识别到文字')
})

it('没有时间戳时仍能手动回听，播放失败后只提示可阅读', async () => {
  const view = await mount(
    '节选',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '音频',
    '录音原话。',
    undefined,
    new File(['x'], '例子.mp3'),
  )
  const player = view.root.querySelector('audio')!
  Object.defineProperty(player, 'duration', { value: 30 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await view.flush()
  expect(view.root.querySelector('.transcript-head')?.textContent).toContain(
    '本次转写没有可用时间戳，可拖动进度条回听。',
  )
  expect(view.root.querySelector('[aria-label="音频进度"]')).not.toBeNull()
  expect(view.root.querySelector('.follow')).toBeNull()
  player.dispatchEvent(new Event('error'))
  await view.flush()
  expect(view.root.querySelector('.transcript-head')?.textContent).toContain('无法播放原文件，仍可阅读转写稿。')
  expect(view.root.querySelector('.transcript-scroll')?.textContent).toContain('录音原话。')
})

it.each([true, false])('有转写但没有原媒体时说明不能回听，保留对照内容（重开 %s）', async (editing) => {
  const { root } = await mount('节选', editing, undefined, undefined, undefined, '', '要点提炼', '音频', '录音原话。')
  expect(root.querySelector('.panel .hint')?.textContent).toContain('没有原文件，无法回听。')
  expect(root.querySelector('.panel .text')?.textContent).toContain('录音原话。')
})

it('重开笔记保留了原视频时，不误报原文件缺失', async () => {
  const { root } = await mount(
    '节选',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '视频',
    '录像原话。',
    undefined,
    undefined,
    '附件/原视频.mp4',
  )
  expect(root.querySelector('.panel .hint')?.textContent).not.toContain('没有原文件')
})

it('仅有视频画面时说明未生成转写稿，不显示回听按钮', async () => {
  const { root } = await mount(
    '介绍界面',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '视频',
    '',
    undefined,
    new File(['x'], '演示.mp4'),
    undefined,
    undefined,
    [2],
  )
  expect(root.querySelector('.video-status')?.textContent).toContain('本次仅分析视频画面，未生成转写稿。')
  expect(root.querySelector('.follow')).toBeNull()
})

it.each(['视频', '音频'] as const)('%s确认页按句跟随，点击词回放，属性暂停而切换画面不断播', async (type) => {
  const file = new File(['x'], '样例', { type: type === '视频' ? 'video/mp4' : 'audio/mpeg' })
  const view = await mount(
    '今天去公园看花。',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    type,
    '出发。去公园。',
    undefined,
    file,
    undefined,
    undefined,
    type === '视频' ? [1, 3] : undefined,
    undefined,
    {
      timing: [
        { from: 0, to: 3, start: 1, end: 2 },
        {
          from: 3,
          to: 7,
          start: 3,
          end: 6,
          words: [
            { from: 3, to: 4, start: 3, end: 3.5 },
            { from: 4, to: 6, start: 4, end: 5 },
          ],
        },
      ],
      waveform: [0.5, 1, 0.3],
    },
  )
  const root = view.root
  const tab = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('.tab')].find((b) => b.textContent?.trim() === name)!
  expect(tab('转写稿').getAttribute('aria-selected')).toBe('true')
  expect(root.querySelector('.transcript-head')?.textContent).not.toContain('没有可用时间戳')
  const player = root.querySelector<HTMLMediaElement>(type === '视频' ? 'video' : 'audio')!
  const play = vi.spyOn(player, 'play').mockResolvedValue()
  const pause = vi.spyOn(player, 'pause').mockImplementation(() => {})
  Object.defineProperty(player, 'paused', { get: () => play.mock.calls.length === 0 })
  Object.defineProperty(player, 'duration', { value: 8 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await view.flush()
  const words = root.querySelectorAll<HTMLElement>('.cue-word')
  words[1].click()
  await view.flush()
  expect(player.currentTime).toBeCloseTo(3.94)
  expect(play).toHaveBeenCalledOnce()
  expect(root.querySelector('.cue[aria-current=true]')?.textContent).toContain('去公园')
  root.querySelector('.transcript-scroll')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 20 }))
  await view.flush()
  expect(root.textContent).toContain('回到当前句')
  if (type === '视频') {
    expect(root.querySelector('.waveform')).toBeNull()
    tab('视频画面').click()
    await view.flush()
    expect(root.querySelector('video')).toBe(player)
    tab('转写稿').click()
    await view.flush()
    expect(root.querySelector('video')).toBe(player)
  } else {
    expect(tab('视频画面')).toBeUndefined()
    expect(root.querySelectorAll('[aria-label="音频进度"]')).toHaveLength(1)
    expect(root.querySelector('.waveform svg polygon')).not.toBeNull()
    expect(root.querySelector('.waveform span')).toBeNull()
  }
  expect(pause).not.toHaveBeenCalled()
  root.querySelector<HTMLButtonElement>('.cue-time')!.click()
  expect(player.currentTime).toBeCloseTo(0.94)
  tab('属性信息').click()
  await view.flush()
  expect(pause).toHaveBeenCalledOnce()
  tab('转写稿').click()
  await view.flush()
  expect(player.currentTime).toBeCloseTo(0.94)
  expect(play).toHaveBeenCalledTimes(2)
})

it('转写稿的连续波形能拖动回听，播放只更新进度颜色，草稿恢复后保留轮廓', async () => {
  const file = new File(['x'], '声音.wav', { type: 'audio/wav' })
  const waveform = { envelope: [0.5, 1, 0.25, 0, 0, 0, 1, 0.25, 0.2] }
  const job = { ...pipeline.newJob(file.name, '音频', '要点提炼'), waveform }
  const restored = fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {}).job
  const page = await mount(
    '内容',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '音频',
    '原话',
    undefined,
    file,
    undefined,
    undefined,
    undefined,
    undefined,
    { waveform: restored.waveform },
  )
  const player = page.root.querySelector<HTMLAudioElement>('audio')!
  Object.defineProperty(player, 'duration', { value: 12 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await page.flush()
  const wave = page.root.querySelector('.waveform')!
  const peaks = wave.querySelector('polygon')
  expect(peaks?.getAttribute('points')).toBe('0,-500 1,0 2,-1000 2,250 1,0 0,1000')
  expect(wave.querySelectorAll('polygon')).toHaveLength(2)
  expect(page.root.querySelectorAll('[aria-label="音频进度"]')).toHaveLength(1)
  const slider = wave.querySelector('input')!
  slider.value = '3'
  slider.dispatchEvent(new Event('input'))
  await nextTick()
  expect(player.currentTime).toBe(3)
  expect(wave.querySelector('stop')?.getAttribute('offset')).toBe('25%')
  player.currentTime = 9
  player.dispatchEvent(new Event('timeupdate'))
  await nextTick()
  expect(slider.value).toBe('9')
  expect(wave.querySelector('stop')?.getAttribute('offset')).toBe('75%')
  expect(wave.querySelector('polygon')).toBe(peaks)
})

it('只为匹配到原稿的正文小节显示回听入口，时间码不写进笔记', async () => {
  const body = '### 拍摄时机\n\n等整条船进入亮处。\n\n### 新增\n\n无关的内容。'
  const transcript = '等整条船进入亮处。'
  const view = await mount(
    body,
    false,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '音频',
    transcript,
    undefined,
    new File(['x'], 'test.m4a'),
    undefined,
    undefined,
    undefined,
    undefined,
    { timing: [{ from: 0, to: transcript.length, start: 12, end: 16 }] },
  )
  const player = view.root.querySelector('audio')!
  vi.spyOn(player, 'play').mockResolvedValue()
  Object.defineProperty(player, 'duration', { value: 20 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await view.flush()
  const buttons = view.root.querySelectorAll<HTMLButtonElement>('.heading-replay')
  expect(buttons).toHaveLength(1)
  buttons[0].click()
  expect(player.currentTime).toBeCloseTo(11.94)
  expect(view.editor.getMarkdown()).not.toContain('00:12')
  view.editor.commands.setContent('<h3>新增</h3><p>无关的内容。</p>')
  await view.flush()
  expect(view.root.querySelector('.heading-replay')).toBeNull()
})

it('相同开场白不能区分小节时，用后文定位，缺乏后文就不标时间', async () => {
  const intro = '各位请仔细看屏幕。'
  const parts = [intro, '先准备锅碗瓢盆。', intro, '然后加热至沸腾。']
  const body = ['### 备料', intro, parts[1], '### 加热', intro, parts[3], '### 回顾', intro].join('\n\n')
  const timing = parts.map((text, i) => {
    const from = parts.slice(0, i).join('').length
    return { from, to: from + text.length, start: i * 10, end: i * 10 + 4 }
  })
  const view = await mount(
    body,
    false,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '音频',
    parts.join(''),
    undefined,
    new File(['x'], 'test.m4a'),
    undefined,
    undefined,
    undefined,
    undefined,
    { timing },
  )
  const player = view.root.querySelector('audio')!
  Object.defineProperty(player, 'duration', { value: 40 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await view.flush()
  expect([...view.root.querySelectorAll('.heading-replay')].map((b) => b.textContent)).toEqual(['00:10', '00:30'])
})

it.each(['视频', '音频'] as const)('提取内容的%s能回听，但不会把从正文删掉的原话写进附件', async (type) => {
  const view = await mount(
    '留在笔记里的正文。',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    type,
    '已经删除的原话。留在笔记里的正文。',
    undefined,
    new File(['x'], type === '视频' ? 'test.mp4' : 'test.mp3'),
  )
  expect(view.root.querySelector('.transcript-scroll')?.textContent).toContain('已经删除的原话')
  vi.mocked(writeNote).mockResolvedValueOnce('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const dialog = document.querySelector('[role=alertdialog]')!
  expect(dialog.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false)
  ;[...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === '保存')!.click()
  await view.flush()
  expect(writeAttachment).not.toHaveBeenCalled()
  const markdown = vi.mocked(writeNote).mock.calls[0][3]
  expect(markdown).not.toMatch(type === '音频' ? /^contenttomd_audio:/m : /^video:/m)
  expect(markdown).toContain('留在笔记里的正文')
  expect(markdown).not.toContain('已经删除的原话')
})

it('只有原文时仍可看稿和手动播放，没有定位和跟随按钮', async () => {
  const view = await mount(
    '稿件',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    '音频',
    '保留原话。',
    undefined,
    new File(['x'], 'test.m4a'),
  )
  expect(view.root.querySelector('audio')).not.toBeNull()
  expect(view.root.querySelector('.transcript-scroll')?.textContent).toContain('保留原话。')
  expect(view.root.querySelector('.cue-time')).toBeNull()
  expect(view.root.textContent).not.toContain('自动跟随')
})

it('提取内容的视频确认页只显示口播稿和属性信息，不再显示原文对照', async () => {
  const view = await mount(
    '大家好，今天讲三个重点。',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    '视频',
    '大家好，今天讲三个重点。',
  )
  expect(view.root.querySelector('label.summary')).toBeNull()
  const tabs = [...view.root.querySelectorAll<HTMLButtonElement>('.tab')].map((button) => button.textContent?.trim())
  expect(tabs).toEqual(['属性信息'])
  expect(view.root.textContent).not.toContain('原文对照')
  expect(view.root.textContent).not.toContain('原图对照')
  expect(view.editor.getText()).toContain('大家好，今天讲三个重点。')
})
it('首次裁剪本地收藏图片后原图仍可用', async () => {
  const view = await mount('正文', true, picture(), undefined, undefined, '', '本地收藏', '图片')
  await cropFirst(view.root)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  expect(decodeURIComponent(vi.mocked(saveNote).mock.calls[0][4])).toContain('../附件/原图.png')
})
it('编辑页仅裁剪图片也触发待保存，另存附件并同步正文与封面，旧附件由保存入口清理', async () => {
  const pictures = picture()
  const view = await mount('正文不变', true, pictures)
  await cropFirst(view.root)
  expect(view.save.disabled).toBe(false)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  expect(cropForSave).toHaveBeenCalledWith(pictures.files[0].file, { x: 10, y: 0, w: 390, h: 300 })
  const content = vi.mocked(saveNote).mock.calls[0][4]
  expect(content).toContain('cover: "../附件/2026-10/新裁剪.png"')
  expect(decodeURIComponent(content)).toContain('<img src="../附件/2026-10/新裁剪.png" alt="原始说明" width="234"')
  expect(content).toContain('正文不变')
  expect(pictures.saved[0].path).toBe('../附件/原图.png')
  expect(removeAttachment).not.toHaveBeenCalled()
  expect(view.save.disabled).toBe(true)
})
it('编辑页裁剪后笔记保存失败，清理新副本并保留原引用和待保存状态', async () => {
  const pictures = picture()
  const view = await mount('正文', true, pictures)
  await cropFirst(view.root)
  vi.mocked(saveNote).mockRejectedValue(new Error('模拟保存失败'))
  view.save.click()
  await view.flush()
  expect(removeAttachment).toHaveBeenCalledWith('', '附件/2026-10/新裁剪.png')
  expect(removeAttachment).toHaveBeenCalledTimes(1)
  expect(pictures.saved[0].path).toBe('../附件/原图.png')
  expect(view.dirty).toHaveBeenLastCalledWith(true)
})
it('前面的图片缺失时，裁剪后面的图片不替换错引用或说明', async () => {
  const pictures = picture()
  pictures.saved.unshift({ path: '../附件/缺失.png', caption: '缺失说明' })
  pictures.files[0].noteImageIndex = 1
  const view = await mount('正文', true, pictures)
  await cropFirst(view.root)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const content = vi.mocked(saveNote).mock.calls[0][4]
  expect(content).toContain('![缺失说明](../附件/缺失.png)')
  expect(decodeURIComponent(content)).toContain('<img src="../附件/2026-10/新裁剪.png" alt="原始说明" width="234"')
})
it('裁剪保存期间的新正文继续待保存，后续只改文字不重复写图片', async () => {
  const view = await mount('原始正文', true, picture())
  await cropFirst(view.root)
  let finish: (path: string) => void = () => {}
  vi.mocked(saveNote).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  view.save.click()
  await view.flush()
  view.editor.commands.insertContent('保存期间新正文')
  await nextTick()
  finish('为人处世/旧标题.md')
  await view.flush()
  expect(view.save.disabled).toBe(false)
  expect(vi.mocked(saveNote).mock.calls[0][4]).not.toContain('保存期间新正文')
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  expect(writeAttachment).toHaveBeenCalledTimes(1)
  expect(decodeURIComponent(vi.mocked(saveNote).mock.calls[1][4])).toContain(
    '<img src="../附件/2026-10/新裁剪.png" alt="原始说明" width="234"',
  )
  expect(vi.mocked(saveNote).mock.calls[1][4]).toContain('保存期间新正文')
  expect(view.save.disabled).toBe(true)
})
it('本次编辑中裁剪保存后恢复原图，再保存使用原始文件而不是重复裁剪', async () => {
  const pictures = picture()
  const view = await mount('正文', true, pictures)
  await cropFirst(view.root)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const restore = view.root.querySelector<HTMLButtonElement>('.pic-tools button[title="恢复原图"]')
  if (!restore) throw new Error('缺少恢复原图按钮')
  restore.click()
  await nextTick()
  expect(view.save.disabled).toBe(false)
  view.save.click()
  await view.flush()
  expect(cropForSave).toHaveBeenLastCalledWith(pictures.files[0].file, null)
  expect(writeAttachment).toHaveBeenCalledTimes(2)
  expect(view.save.disabled).toBe(true)
})
it('笔记保存只确认已提交的标题和正文，新编辑可继续保存', async () => {
  const view = await mount()
  await view.setTitle('提交标题')
  let finish: (path: string) => void = () => {}
  vi.mocked(saveNote).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  view.save.click()
  await view.setTitle('后续标题')
  view.editor.commands.insertContent('后续正文')
  await nextTick()
  finish('为人处世/提交标题.md')
  await view.flush()
  expect(saveNote).toHaveBeenCalledTimes(1)
  expect(vi.mocked(saveNote).mock.calls[0][4]).not.toContain('后续正文')
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  expect(view.save.disabled).toBe(false)
  vi.mocked(saveNote).mockResolvedValue('为人处世/后续标题.md')
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[1][3]).toBe('后续标题')
  expect(vi.mocked(saveNote).mock.calls[1][4]).toContain('后续正文')
  expect(view.dirty).toHaveBeenLastCalledWith(false)
})
it.each([
  '```js\nconst answer = 42\n```\n\n[链接](https://example.invalid)',
  '| 名称 | 数值 |\n| --- | --- |\n| 测试 | 42 |\n\n正文中的 ![图](../附件/原图.png)',
  '第一段\n\n\n第二段  \n第三行',
])('只改属性时保留原始正文：%s', async (body) => {
  const view = await mount(body)
  vi.mocked(saveNote).mockResolvedValue('为人处世/新标题.md')
  await view.setTitle('新标题')
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[0][4]).toContain(body)
})
it.each(['> 引用结尾', '第一段\n\n---', '- 列表结尾', '| 名称 |\n| --- |\n| 数据 |'])(
  '仅移动光标或聚焦不产生待保存，随后只改属性仍保留原正文：%s',
  async (body) => {
    const view = await mount(body)
    // jsdom 不提供选区布局；滚动交由真实浏览器验收。
    view.editor.setOptions({ editorProps: { handleScrollToSelection: () => true } })
    expect(view.save.disabled).toBe(true)
    view.editor.commands.setTextSelection(2)
    view.editor.commands.focus(undefined, { scrollIntoView: false })
    await view.flush()
    expect(view.save.disabled).toBe(true)
    expect(view.dirty).not.toHaveBeenCalledWith(true)
    expect(view.editor.can().undo()).toBe(false)
    view.editor.commands.insertContent('真实修改')
    await nextTick()
    expect(view.save.disabled).toBe(false)
    view.editor.commands.undo()
    await nextTick()
    expect(view.save.disabled).toBe(true)
    await view.setTitle('仅改标题')
    vi.mocked(saveNote).mockResolvedValue('为人处世/仅改标题.md')
    view.save.click()
    await view.flush()
    expect(vi.mocked(saveNote).mock.calls[0][4]).toContain(body)
  },
)
it('粘贴多段、表格和代码后可撤销重做，保存内容保留数字与例外', async () => {
  const view = await mount('原始正文')
  const original = view.editor.getMarkdown()
  view.editor.commands.selectAll()
  const paste = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(paste, 'clipboardData', {
    value: {
      types: ['text/html', 'text/plain'],
      files: [],
      getData: (type: string) =>
        type === 'text/html'
          ? '<p>中文第一段，报销上限 1200 元。</p><p>例外：实习生不适用。</p><table><tr><th>项目</th><th>金额</th></tr><tr><td>交通</td><td>80.50</td></tr></table><blockquote><p>先审批，再出发。</p></blockquote><pre><code class="language-js">const limit = 1200</code></pre>'
          : type === 'text/plain'
            ? '中文第一段，报销上限 1200 元。\n例外：实习生不适用。'
            : '',
    },
  })
  view.editor.view.dom.dispatchEvent(paste)
  await nextTick()
  expect(paste.defaultPrevented).toBe(true)
  const pasted = view.editor.getMarkdown()
  for (const value of ['1200', '80.50', '实习生不适用', '先审批，再出发', 'const limit = 1200'])
    expect(pasted).toContain(value)
  expect(view.editor.getHTML()).toContain('<table')
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  view.editor.commands.undo()
  await nextTick()
  expect(view.editor.getMarkdown()).toBe(original)
  expect(view.dirty).toHaveBeenLastCalledWith(false)
  view.editor.commands.redo()
  await nextTick()
  expect(view.editor.getMarkdown()).toBe(pasted)
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  vi.mocked(saveNote).mockResolvedValueOnce('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const submitted = vi.mocked(saveNote).mock.calls[0]
  expect(submitted[4]).toContain('80.50')
  expect(submitted[4]).toContain('实习生不适用')
  expect(view.dirty).toHaveBeenLastCalledWith(false)
})

it('正文实际编辑后保存编辑结果', async () => {
  const body = '正文  \n第二行'
  const view = await mount(body)
  view.editor.commands.insertContent('新增')
  await nextTick()
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const first = vi.mocked(saveNote).mock.calls[0][4]
  expect(first).toContain('新增')
  expect(view.dirty).toHaveBeenLastCalledWith(false)
})
it('首次保存时暂时暂停表单且只发布提交快照', async () => {
  const view = await mount('原始正文', false)
  let finish: (path: string) => void = () => {}
  vi.mocked(writeNote).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  view.save.click()
  await nextTick()
  expect(view.root.querySelector('main')?.hasAttribute('inert')).toBe(true)
  await vi.waitFor(() => expect(writeNote).toHaveBeenCalledOnce())
  finish('为人处世/旧标题.md')
  await view.flush()
  expect(view.saved).toHaveBeenCalledWith(expect.objectContaining({ title: '旧标题', text: '原始正文' }))
})

it('其他文件夹缺失时，首次在收藏库根目录保存，图片链接从根目录读取', async () => {
  const file = new File(['image'], '截图.png', { type: 'image/png' })
  vi.mocked(noteDestination).mockResolvedValueOnce('')
  vi.mocked(writeNote).mockResolvedValueOnce('旧标题.md')
  const view = await mount('正文', false, { files: [{ file, crop: null }], saved: [] })
  view.save.click()
  await view.flush()
  const [, destination, , md] = vi.mocked(writeNote).mock.calls[0]
  expect(destination).toBe('')
  expect(md).toContain('附件/2026-10/新裁剪.png')
  expect(md).not.toContain('../附件/')
  expect(view.saved).toHaveBeenCalledWith(expect.objectContaining({ path: '旧标题.md' }))
})
it('最外层的笔记移进领域时保留 Typora 图片的显示样式，正文中的附件仍可用', async () => {
  const markup = '<img alt="截图" src="附件/封面.png" style="zoom:25%;" />'
  const body = '正文 ![截图](附件/a.png)。\n\n<img src="附件/b.png" alt="界面" width="220" />\n\n`![示例](附件/c.png)`'
  vi.mocked(saveNote).mockResolvedValueOnce('为人处世/新标题.md')
  editExtra = { path: '旧标题.md' }
  const view = await mount(body, true, {
    files: [],
    saved: [{ path: '附件/封面.png', caption: '截图', markup, zoom: 25 }],
  }).finally(() => (editExtra = {}))
  await view.setTitle('新标题')
  view.save.click()
  await view.flush()
  const md = vi
    .mocked(saveNote)
    .mock.calls[0][4].replace(/(?:%[\da-f]{2})+/gi, (encoded) => decodeURIComponent(encoded))
  expect(md).toContain(markup.replace('附件/', '../附件/'))
  expect(md).toContain(body.replace('附件/a.png', '../附件/a.png').replace('附件/b.png', '../附件/b.png'))
})
it.each(['<table><tr><td>内容</td></tr></table>'])('暂不支持格式进入可编辑源码，保存保留完整格式：%s', async (body) => {
  const view = await mount(body)
  expect(view.editor.isEditable).toBe(false)
  const source = view.root.querySelector<HTMLTextAreaElement>('textarea.body-raw')
  if (!source) throw new Error('缺少源码编辑框')
  expect(source.value).toBe(body)
  source.value = `${body}\n\n新增正文`
  source.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  expect(view.save.disabled).toBe(false)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[0][4]).toContain(`${body}\n\n新增正文`)
  expect(view.dirty).toHaveBeenLastCalledWith(false)
})

it('正文内的 Markdown 和带宽度的图片正常展示，编辑其他段落后保留图片源', async () => {
  vi.mocked(readCover).mockResolvedValue(new Blob(['image'], { type: 'image/png' }))
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const body = '第一段 ![截图](../附件/a.png)。\n\n<img src="../附件/b.png" alt="界面" width="220" />\n\n最后一段'
  const view = await mount(body)
  await view.flush()
  expect(view.root.querySelector('.body textarea')).toBeNull()
  const images = [...view.root.querySelectorAll<HTMLImageElement>('.tiptap .body-pic img')]
  expect(images.map((image) => image.alt)).toEqual(['截图', '界面'])
  expect(images[1].closest<HTMLElement>('.body-pic')!.style.width).toContain('220px')
  expect(readCover).toHaveBeenCalledWith('', '附件/a.png')
  expect(readCover).toHaveBeenCalledWith('', '附件/b.png')
  editor!.commands.insertContentAt(editor!.state.doc.content.size - 1, '已修改')
  await nextTick()
  expect(view.save.disabled).toBe(false)
  view.save.click()
  await view.flush()
  const written = vi.mocked(saveNote).mock.calls[0][4]
  expect(written).toContain('![截图](../附件/a.png)')
  expect(written).toContain('width="220"')
  expect(written).toContain('最后一段已修改')
})

it('保存图片宽度供其他 Markdown 编辑器读取，重开后照原宽度显示', async () => {
  const file = new File(['image'], '界面截图.png', { type: 'image/png' })
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  const view = await mount('正文', false, { files: [{ file, crop: null }], saved: [] })
  const image = view.root.querySelector<HTMLImageElement>('.pic img')!
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 800 } })
  image.dispatchEvent(new Event('load'))
  await nextTick()
  view.save.click()
  await view.flush()
  const written = vi.mocked(writeNote).mock.calls[0][3]
  expect(written).toContain('width="90"')
  const saved = parseNoteBody(written.replace(/^---[\s\S]*?\n---\n/, '')).images[0]
  expect(saved.width).toBe(90)
  expect(written).not.toContain('contenttomd-default-width')
  expect(saved.path).toBe('../附件/2026-10/新裁剪.png')
})
it.each([true, false])('表格与任务可直接编辑并保存，已有笔记=%s', async (edit) => {
  const body = '| 名称 | 数值 |\n| --- | --- |\n| 测试 | 42 |\n\n- [x] 已完成'
  const view = await mount(body, edit)
  expect(view.editor.isEditable).toBe(true)
  expect(view.root.querySelector('.body-raw')).toBeNull()
  expect(view.root.querySelector('.body table')).not.toBeNull()
  view.editor.commands.insertContent('新增正文')
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  await nextTick()
  view.save.click()
  await view.flush()
  const md = edit ? vi.mocked(saveNote).mock.calls[0][4] : vi.mocked(writeNote).mock.calls[0][3]
  expect(md).toContain('新增正文')
  expect(md).toContain('42')
  expect(md).toContain('- [x] 已完成')
})
it('只写想法也能恢复新笔记草稿，保留原文和换行', async () => {
  const view = await mount('正文', false)
  const input = view.root.querySelector<HTMLTextAreaElement>('.thought')!
  const collectionThought = '第一行\n' + '很长的想法。'.repeat(300) + '\n最后一行'
  vi.useFakeTimers()
  try {
    input.value = collectionThought
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(900)
    const edits = view.edited.mock.calls.at(-1)?.[0]
    const draft = toDraft({ ...view.job, edits })
    const restored = fromDraft(JSON.parse(JSON.stringify(draft.data)), {})
    expect(restored.job.edits).toMatchObject({ body: '正文', collectionThought })
  } finally {
    vi.useRealTimers()
  }
})

it('连续输入没有停顿时也把最新正文写入草稿', async () => {
  const view = await mount('正文 <div>保留 HTML</div>', false)
  const source = view.root.querySelector<HTMLTextAreaElement>('textarea.body-raw')
  if (!source) throw new Error('缺少源码编辑框')
  vi.useFakeTimers()
  try {
    for (const value of ['正文一', '正文一二']) {
      source.value = value
      source.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(450)
    }
    expect(view.edited).toHaveBeenCalledWith(expect.objectContaining({ body: '正文一二' }))
  } finally {
    vi.useRealTimers()
  }
})

it('导入结果的源码修改进入草稿并用于首次保存及成功页内容', async () => {
  const body = '正文 ![图](附件/a.png)\n\n<div>保留 HTML</div>'
  const view = await mount(body, false)
  const source = view.root.querySelector<HTMLTextAreaElement>('textarea.body-raw')
  if (!source) throw new Error('缺少源码编辑框')
  const changed = `${body}\n\n源码修改`
  source.value = changed
  source.dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 850))
  expect(view.edited).toHaveBeenCalledWith(expect.objectContaining({ body: changed }))
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain(changed)
  expect(view.saved).toHaveBeenCalledWith(expect.objectContaining({ text: changed }))
})
it('表格工具只在单元格中出现，可增删行列且修改单元格后保存内容完整', async () => {
  const view = await mount('| 名称 | 数值 |\n| --- | --- |\n| 测试 | 42 |')
  let cell = -1
  view.editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === '测试') cell = pos
  })
  expect(cell).toBeGreaterThan(0)
  view.editor.commands.setTextSelection({ from: cell, to: cell + 2 })
  view.editor.commands.insertContent('改过')
  await nextTick()
  const group = view.root.querySelector('[aria-label="表格操作"]')
  if (!group) throw new Error('缺少表格操作')
  for (const label of ['插入行', '删除行', '插入列', '删除列']) {
    if (label === '删除行' || label === '删除列') {
      let empty = -1
      const type = label === '删除行' ? 'tableRow' : 'tableHeader'
      view.editor.state.doc.descendants((node, pos) => {
        if (node.type.name === type && node.textContent === '') empty = pos
      })
      expect(empty).toBeGreaterThan(0)
      view.editor.commands.setTextSelection(empty + (label === '删除行' ? 3 : 2))
    }
    const button = [...group.querySelectorAll('button')].find((b) => b.textContent === label)
    if (!button) throw new Error(`缺少${label}`)
    button.click()
    await nextTick()
  }
  expect(view.editor.getMarkdown()).toContain('42')
  expect(view.editor.getMarkdown()).toContain('改过')
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  await nextTick()
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[0][4]).toContain('改过')
})
it('撤销正文到初始状态后，属性保存仍使用原文', async () => {
  const body = '第一段\n\n\n第二段'
  const view = await mount(body)
  view.editor.commands.insertContent('新增')
  view.editor.commands.undo()
  await view.setTitle('只改标题')
  vi.mocked(saveNote).mockResolvedValue('为人处世/只改标题.md')
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[0][4]).toContain(body)
})
it('保存失败后保留修改并可重新保存', async () => {
  const view = await mount()
  await view.setTitle('未保存标题')
  vi.mocked(saveNote).mockRejectedValueOnce(new Error('测试写入失败'))
  view.save.click()
  await view.flush()
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  expect(view.root.textContent).toContain('保存失败')
  const retry = [...view.root.querySelectorAll('button')].find((button) => button.textContent?.trim() === '重新保存')
  if (!retry) throw new Error('缺少重新保存入口')
  expect(document.activeElement).toBe(retry)
  vi.mocked(saveNote).mockResolvedValue('为人处世/未保存标题.md')
  retry.click()
  await view.flush()
  expect(saveNote).toHaveBeenCalledTimes(2)
  expect(view.dirty).toHaveBeenLastCalledWith(false)
})

it('收藏库丢失时保存失败提示只显示一次设置入口，继续编辑不丢失修改', async () => {
  const view = await mount()
  await view.setTitle('未保存标题')
  vi.mocked(saveNote).mockRejectedValueOnce(new Error('收藏库文件夹“D:\\临时测试库”找不到了，请重新选择'))
  view.save.click()
  await view.flush()
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')
  if (!dialog) throw new Error('缺少保存失败提示')
  expect([...dialog.querySelectorAll('p')].map((p) => p.textContent?.trim())).toContain(
    '请到设置重新选择，再尝试保存。当前修改仍保留。',
  )
  expect(dialog.querySelectorAll('button.link')).toHaveLength(1)
  const keep = [...dialog.querySelectorAll('button')].find((b) => b.textContent === '继续编辑')
  if (!keep) throw new Error('缺少继续编辑入口')
  keep.click()
  await nextTick()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  expect(saveNote).toHaveBeenCalledTimes(1)
})

it('原文件没能放回原处时，保存失败弹窗说明备份在哪', async () => {
  const view = await mount()
  await view.setTitle('未保存标题')
  vi.mocked(saveNote).mockRejectedValueOnce('无法写入“甲.md”：没有权限。原文件备份在「库/.note-backup-1/原笔记.md」')
  view.save.click()
  await view.flush()
  const lines = [...document.querySelectorAll('[role="alertdialog"] p')].map((p) => p.textContent?.trim())
  expect(lines).toContain('没有权限写入收藏库。')
  expect(lines).toContain('原文件备份在「库/.note-backup-1/原笔记.md」。')
})

it('笔记编辑页 Esc 与返回按钮发出同一个返回事件', async () => {
  const view = await mount()
  await view.setTitle('没保存的标题')
  view.editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  expect(view.back).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(view.back).toHaveBeenCalledTimes(2)
  const backButton = view.root.querySelector<HTMLButtonElement>('button.back')
  if (!backButton) throw new Error('缺少返回按钮')
  backButton.click()
  expect(view.back).toHaveBeenCalledTimes(3)
})
it('新增确认页 Esc 不触发笔记返回', async () => {
  const view = await mount('原始正文', false)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(view.back).not.toHaveBeenCalled()
})
it('编辑页提示框打开时 Esc 只关闭提示，再按才返回', async () => {
  const view = await mount()
  await view.setTitle('未保存')
  vi.mocked(saveNote).mockRejectedValueOnce(new Error('测试失败'))
  view.save.click()
  await view.flush()
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')
  if (!dialog) throw new Error('缺少保存失败提示')
  dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await nextTick()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(view.back).not.toHaveBeenCalled()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(view.back).toHaveBeenCalledTimes(1)
})

it('编辑保存携带打开时的完整文件，成功后下一次使用已提交内容作为基线', async () => {
  const view = await mount()
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  await view.setTitle('第一次')
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[0][5]).toBe('打开时完整文件')
  const first = vi.mocked(saveNote).mock.calls[0][4]
  await view.setTitle('第二次')
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[1][5]).toBe(first)
})
it('外部修改冲突不清除本地待保存状态，也不更新文件基线', async () => {
  const view = await mount()
  await view.setTitle('本地修改')
  vi.mocked(saveNote).mockRejectedValue(new Error('这条笔记已被其他程序修改，未覆盖文件'))
  view.save.click()
  await view.flush()
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  expect(view.fileConflict).toHaveBeenCalledOnce()
  expect(view.root.querySelector('[role=alertdialog]')).toBeNull()
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[1][5]).toBe('打开时完整文件')
})

it('已发现外部改动时仍可点击保存，需先处理冲突且不写入原文件', async () => {
  const view = await mount()
  await view.setTitle('本地修改')
  view.fileState.blocked = true
  await nextTick()
  expect(view.save.disabled).toBe(false)
  view.save.click()
  await view.flush()
  expect(view.fileConflict).toHaveBeenCalledOnce()
  expect(saveNote).not.toHaveBeenCalled()
  expect(view.dirty).toHaveBeenLastCalledWith(true)
})

it('显示宽度调整、保存和恢复默认不重写附件或改变封面', async () => {
  const view = await mount('正文', true, picture())
  const image = view.root.querySelector<HTMLImageElement>('.pic-crop img')!
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } })
  image.dispatchEvent(new Event('load'))
  await nextTick()
  const figure = view.root.querySelector<HTMLElement>('.pic')!
  const host = view.root.querySelector<HTMLElement>('.pics')!
  vi.spyOn(figure, 'getBoundingClientRect').mockReturnValue({ width: 320 } as DOMRect)
  Object.defineProperty(host, 'clientWidth', { value: 600 })
  const handle = view.root.querySelector<HTMLButtonElement>('[aria-label="调整图片大小"]')
  expect(handle).not.toBeNull()
  handle!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await nextTick()
  expect(figure.style.width).toBe('min(100%, 330px)')
  expect(view.save.disabled).toBe(false)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const content = vi.mocked(saveNote).mock.calls[0][4]
  expect(decodeURIComponent(content)).toContain('<img src="../附件/原图.png" alt="原始说明" width="330"')
  expect(content).toContain('cover: "../附件/原图.png"')
  expect(writeAttachment).not.toHaveBeenCalled()
  expect(cropForSave).not.toHaveBeenCalled()
  expect(view.save.disabled).toBe(true)
  const reset = [...view.root.querySelectorAll<HTMLButtonElement>('.pic-tools button')].find(
    (button) => button.textContent?.trim() === '恢复',
  )!
  reset.click()
  await nextTick()
  view.save.click()
  await view.flush()
  expect(decodeURIComponent(vi.mocked(saveNote).mock.calls[1][4])).toContain(
    '<img src="../附件/原图.png" alt="原始说明" width="240" />',
  )
  expect(writeAttachment).not.toHaveBeenCalled()
})

it('新笔记拖动限制在正文宽度内，取消拖动还原，保存带上显示宽度', async () => {
  const pictures = picture()
  const view = await mount('正文', false, pictures)
  const image = view.root.querySelector<HTMLImageElement>('.pic-crop img')!
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } })
  image.dispatchEvent(new Event('load'))
  await nextTick()
  const figure = view.root.querySelector<HTMLElement>('.pic')!
  const host = view.root.querySelector<HTMLElement>('.pics')!
  Object.defineProperty(host, 'clientWidth', { value: 600 })
  vi.spyOn(figure, 'getBoundingClientRect').mockReturnValue({ width: 320 } as DOMRect)
  const handle = view.root.querySelector<HTMLButtonElement>('[aria-label="调整图片大小"]')!
  handle.setPointerCapture = vi.fn()
  function pointer(type: string, clientX: number, clientY = 0) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      button: { value: 0 },
      clientX: { value: clientX },
      clientY: { value: clientY },
    })
    handle.dispatchEvent(event)
  }
  pointer('pointerdown', 320)
  pointer('pointermove', 1000)
  await nextTick()
  expect(figure.style.width).toBe('min(100%, 600px)')
  expect(figure.querySelector<HTMLElement>('.pic-crop')!.style.aspectRatio).toBe('400 / 300')
  pointer('pointermove', -1000)
  await nextTick()
  expect(figure.style.width).toBe('min(100%, 96px)')
  pointer('pointercancel', -1000)
  await nextTick()
  expect(view.job.images![0].width).toBeUndefined()
  pointer('pointerdown', 320)
  pointer('pointermove', 320, 60)
  pointer('pointerup', 320, 60)
  await nextTick()
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  expect(decodeURIComponent(vi.mocked(writeNote).mock.calls[0][3])).toContain(
    '<img src="../附件/2026-10/新裁剪.png" alt="" width="400"',
  )
  expect(cropForSave).toHaveBeenCalledWith(pictures.files[0].file, null)
  expect(writeAttachment).toHaveBeenCalledTimes(1)
})

it('裁剪与尺寸都修改后只显示一个恢复入口，一次恢复两项', async () => {
  const pictures = picture()
  const view = await mount('正文', true, { ...pictures, files: [{ ...pictures.files[0], width: 160 }] })
  await cropFirst(view.root)
  const buttons = [...view.root.querySelectorAll<HTMLButtonElement>('.pic-tools button')]
  expect(buttons.map((button) => button.textContent?.trim())).toEqual(['复制', '裁剪', '恢复'])
  expect(buttons[2].title).toBe('恢复原图和默认尺寸')
  buttons[2].click()
  await nextTick()
  expect(view.job.images![0].crop).toBeNull()
  expect(view.job.images![0].width).toBeUndefined()
})

it('导入页调整尺寸后草稿恢复、笔记保存并重新打开均保留宽度和封面引用', async () => {
  const pictures = picture()
  const view = await mount('正文保留', false, pictures)
  const image = view.root.querySelector<HTMLImageElement>('.pic-crop img')!
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } })
  image.dispatchEvent(new Event('load'))
  await nextTick()
  const figure = view.root.querySelector<HTMLElement>('.pic')!
  Object.defineProperty(figure.parentElement, 'clientWidth', { value: 600 })
  vi.spyOn(figure, 'getBoundingClientRect').mockReturnValue({ width: 320 } as DOMRect)
  view.root
    .querySelector<HTMLButtonElement>('[aria-label="调整图片大小"]')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await nextTick()
  const draft = toDraft(view.job)
  const restored = fromDraft(JSON.parse(JSON.stringify(draft.data)), { 'image-0': pictures.files[0].file })
  expect(restored.job.images![0].width).toBe(330)
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const markdown = vi.mocked(writeNote).mock.calls[0][3]
  expect(markdown).toContain('cover: "../附件/2026-10/新裁剪.png"')
  const parsed = parseNoteBody(markdown.split('\n---\n')[1])
  expect(parsed.images).toEqual([{ path: '../附件/2026-10/新裁剪.png', caption: '', width: 330 }])
  app.unmount()
  const reopened = await mount(parsed.body, true, {
    files: [{ file: pictures.files[0].file, noteImageIndex: 0, width: parsed.images[0].width }],
    saved: parsed.images,
  })
  const reopenedImage = reopened.root.querySelector<HTMLImageElement>('.pic-crop img')!
  Object.defineProperties(reopenedImage, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } })
  reopenedImage.dispatchEvent(new Event('load'))
  await nextTick()
  expect(reopened.root.querySelector<HTMLElement>('.pic')!.style.width).toBe('min(100%, 330px)')
  expect(reopened.save.disabled).toBe(true)
  await reopened.setTitle('只改标题')
  vi.mocked(saveNote).mockResolvedValue('为人处世/只改标题.md')
  reopened.save.click()
  await reopened.flush()
  expect(decodeURIComponent(vi.mocked(saveNote).mock.calls[0][4])).toContain(
    '<img src="../附件/2026-10/新裁剪.png" alt="" width="330"',
  )
  expect(vi.mocked(saveNote).mock.calls[0][4]).toContain('cover: "../附件/2026-10/新裁剪.png"')
  expect(writeAttachment).toHaveBeenCalledTimes(1)
})

it('只输入来源链接还未点确定，也要保护去配置前的修改', async () => {
  const view = await mount()
  view.root.querySelector<HTMLButtonElement>('.link-text button')!.click()
  await nextTick()
  const input = view.root.querySelector<HTMLInputElement>('input[aria-label=来源链接]')!
  input.value = 'https://example.com/notes'
  input.dispatchEvent(new Event('input'))
  await nextTick()
  expect(view.dirty).toHaveBeenLastCalledWith(true)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await nextTick()
  expect(view.dirty).toHaveBeenLastCalledWith(false)
})
it('本地收藏音频保存前可试听和拖动，离开暂停，保存不再询问', async () => {
  const file = new File(['sound'], '访谈.wav', { type: 'audio/wav' })
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  const page = await mount(
    '',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '本地收藏',
    '音频',
    undefined,
    undefined,
    file,
  )
  const audio = page.root.querySelector<HTMLAudioElement>('.media-summary audio')!
  expect(audio.src).toBe('blob:isolated')
  expect(play).not.toHaveBeenCalled()
  Object.defineProperty(audio, 'duration', { value: 50 })
  audio.dispatchEvent(new Event('loadedmetadata'))
  await page.flush()
  page.root.querySelector<HTMLButtonElement>('.media-summary [aria-label="播放"]')!.click()
  await page.flush()
  expect(play).toHaveBeenCalledOnce()
  const bar = page.root.querySelector<HTMLInputElement>('[aria-label="音频进度"]')!
  bar.value = '19'
  bar.dispatchEvent(new Event('input'))
  expect(audio.currentTime).toBe(19)
  expect(readVideoAttachment).not.toHaveBeenCalled()
  Object.defineProperty(audio, 'paused', { value: false })
  const pause = vi.spyOn(audio, 'pause').mockImplementation(() => {})
  page.fileState.active = false
  await page.flush()
  expect(pause).toHaveBeenCalled()
  page.fileState.active = true
  await page.flush()
  vi.mocked(writeNote).mockResolvedValueOnce('为人处世/旧标题.md')
  page.save.click()
  await page.flush()
  expect(document.querySelector('[role=alertdialog]')).toBeNull()
  expect(writeAttachment).toHaveBeenCalledWith('', expect.any(String), expect.stringMatching(/-原音频\.wav$/), file)
})
it('重开本地音频能从附件打开，点击播放才加载录音，拖动进度不修改笔记', async () => {
  editExtra = { mediaSize: 12 * 1024 ** 2, appNote: true }
  const page = await mount(
    '访谈提纲',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '本地收藏',
    '音频',
    undefined,
    undefined,
    undefined,
    '../附件/访谈.m4a',
  ).finally(() => (editExtra = {}))
  const assignSource = vi.spyOn(HTMLMediaElement.prototype, 'src', 'set')
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  expect(readVideoAttachment).not.toHaveBeenCalled()
  const button = page.root.querySelector<HTMLButtonElement>('.note-attachments .attachment-open')
  expect(button?.textContent?.trim()).toBe('访谈.m4a')
  button!.click()
  await page.flush()
  expect(openNote).toHaveBeenCalledWith('', '附件/访谈.m4a', false)
  vi.mocked(readVideoAttachment).mockResolvedValueOnce(new Blob(['audio']))
  page.root.querySelector<HTMLButtonElement>('.media-summary [aria-label="播放"]')!.click()
  await page.flush()
  expect(play).toHaveBeenCalledOnce()
  expect(assignSource).toHaveBeenCalledOnce()
  const audio = page.root.querySelector<HTMLAudioElement>('.media-summary audio')!
  Object.defineProperty(audio, 'duration', { value: 60 })
  audio.dispatchEvent(new Event('loadedmetadata'))
  await nextTick()
  const bar = page.root.querySelector<HTMLInputElement>('[aria-label="音频进度"]')!
  bar.value = '23'
  bar.dispatchEvent(new Event('input'))
  expect(audio.currentTime).toBe(23)
  Object.defineProperty(audio, 'paused', { value: false })
  const pause = vi.spyOn(audio, 'pause').mockImplementation(() => {})
  page.fileState.active = false
  await page.flush()
  expect(pause).toHaveBeenCalledOnce()
  expect(page.dirty).not.toHaveBeenCalledWith(true)
})
it('原录音尚未读完就离开，再返回时不会自己播放', async () => {
  const page = await mount(
    '',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '本地收藏',
    '音频',
    undefined,
    undefined,
    undefined,
    '../附件/访谈.m4a',
  )
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  let finish!: (b: Blob) => void
  vi.mocked(readVideoAttachment).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  page.root.querySelector<HTMLButtonElement>('.media-summary [aria-label="播放"]')!.click()
  page.fileState.active = false
  await page.flush()
  page.fileState.active = true
  finish(new Blob(['audio']))
  await page.flush()
  expect(play).not.toHaveBeenCalled()
})

it('重开笔记粘贴分享文字后，链接、作者、平台只在保存时写入', async () => {
  const page = await mount()
  page.root.querySelector<HTMLButtonElement>('.link-text button')!.click()
  await nextTick()
  const input = page.root.querySelector<HTMLInputElement>('input[aria-label=来源链接]')!
  const url = 'https://v.douyin.com/demo/'
  const paste = new Event('paste', { cancelable: true })
  Object.defineProperty(paste, 'clipboardData', {
    value: { getData: () => '复制打开抖音，看看【山川的作品】路上\n' + url },
  })
  input.dispatchEvent(paste)
  await nextTick()
  expect(input.value).toBe(url)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  await nextTick()
  expect(page.root.querySelector('[data-note-field="作者"]')?.textContent).toBe('山川')
  expect(saveNote).not.toHaveBeenCalled()
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  page.save.click()
  await page.flush()
  const md = vi.mocked(saveNote).mock.calls[0][4]
  expect(md).toContain('source: "' + url + '"')
  expect(md).toContain('platform: "抖音"')
  expect(md).toContain('author: "山川"')
  expect(md).not.toContain('复制打开')
})

it('右键插入整段分享文字后直接保存，识别平台和作者', async () => {
  const page = await mount()
  page.root.querySelector<HTMLButtonElement>('.link-text button')!.click()
  await nextTick()
  const field = page.root.querySelector<HTMLInputElement>('input[aria-label=来源链接]')!
  field.value = '【春天 - 松果 | 小红书】 https://xhslink.com/abc'
  field.dispatchEvent(new Event('input'))
  await nextTick()
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  page.save.click()
  await page.flush()
  const md = vi.mocked(saveNote).mock.calls[0][4]
  expect(md).toContain('source: "https://xhslink.com/abc"')
  expect(md).toContain('platform: "小红书"')
  expect(md).toContain('author: "松果"')
})

it('已保存笔记的来源链接用完整地址打开', async () => {
  const url = 'https://example.com/source?chapter=12&view=full'
  const view = await mount(undefined, true, undefined, undefined, undefined, url)
  const link = view.root.querySelector<HTMLAnchorElement>('a[href]')
  expect(link?.getAttribute('href')).toBe(url)
  expect(link?.textContent?.trim()).toBe(url)
  link?.click()
  expect(openLink).toHaveBeenCalledExactlyOnceWith(url)
})
it('保存已有笔记前等待已经发出的恢复写入', async () => {
  let finish!: () => void
  vi.mocked(saveEditRecovery).mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
  const view = await mount()
  await view.setTitle('新标题')
  await vi.waitFor(() => expect(saveEditRecovery).toHaveBeenCalled(), { timeout: 1200 })
  vi.mocked(saveNote).mockResolvedValue('为人处世/新标题.md')
  view.save.click()
  await view.flush()
  const early = vi.mocked(saveNote).mock.calls.length
  finish()
  await view.flush()
  expect(early).toBe(0)
  expect(saveNote).toHaveBeenCalledTimes(1)
  expect(clearEditRecovery).toHaveBeenCalled()
})

it.each(['音频', '视频'] as const)('重开保留的%s，选段 18 秒，第二句仍从原片 49 秒回听', async (type) => {
  const path = type === '音频' ? '../附件/会议.wav' : '../附件/会议.mp4'
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['测试']))
  editExtra = { appNote: true, mediaSize: 40 * 1024 ** 2 }
  const view = await mount(
    '正文',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    type,
    '开始。继续。',
    undefined,
    undefined,
    path,
    undefined,
    undefined,
    undefined,
    {
      mediaRange: { start: 18, end: 70 },
      timing: [
        { from: 0, to: 3, start: 18, end: 21 },
        { from: 3, to: 6, start: 49, end: 54 },
      ],
    },
  ).finally(() => (editExtra = {}))
  expect(readVideoAttachment).not.toHaveBeenCalled()
  await organizeClick(view, '转写稿')
  const player = view.root.querySelector<HTMLMediaElement>('.video-panel video,.video-panel audio')!
  expect(player).toBeTruthy()
  const play = vi.spyOn(player, 'play').mockResolvedValue()
  Object.defineProperty(player, 'duration', { value: 80 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await view.flush()
  expect(player.currentTime).toBe(18)
  view.root.querySelectorAll<HTMLElement>('.cue-text')[1].click()
  expect(player.currentTime).toBeCloseTo(48.94)
  expect(play).toHaveBeenCalledOnce()
  await organizeClick(view, '属性信息')
  await organizeClick(view, '转写稿')
  expect(view.root.querySelector('.video-panel video,.video-panel audio')).toBe(player)
  expect(player.currentTime).toBeCloseTo(48.94)
  expect(readVideoAttachment).toHaveBeenCalledTimes(1)
})

it('提取内容重开时回听不混入手写补充，改掉原话并保存后正常返回属性', async () => {
  editExtra = { appNote: true, mediaSize: 40 * 1024 ** 2 }
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['录音']))
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const page = await mount(
    '开始。\n\n### 补充文字\n\n私人记录',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    '音频',
    '',
    undefined,
    undefined,
    '../附件/录音.wav',
    undefined,
    undefined,
    undefined,
    { timing: [{ from: 0, to: 3, start: 1, end: 4 }] },
  ).finally(() => (editExtra = {}))
  await organizeClick(page, '转写稿')
  expect(page.root.querySelector('.video-panel')?.textContent).toContain('开始。')
  expect(page.root.querySelector('.video-panel')?.textContent).not.toContain('私人记录')
  page.editor.commands.setContent('<p>改写后的内容。</p>')
  await page.flush()
  page.save.click()
  await vi.waitFor(() => expect(saveNote).toHaveBeenCalledOnce())
  await page.flush()
  expect(page.root.querySelector('.tab[aria-selected=true]')?.textContent?.trim()).toBe('属性信息')
  expect(writeAttachment).not.toHaveBeenCalled()
})

it('选段保存音频单独确认，取消后恢复未勾选，只有勾选才保存整份录音', async () => {
  localStorage.setItem('keep-original-video', '1')
  const file = new File(['audio'], '原录音.m4a', { type: 'audio/mp4' })
  const page = await mount(
    '正文',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    '音频',
    '原话',
    undefined,
    file,
    undefined,
    undefined,
    undefined,
    undefined,
    { mediaRange: { start: 3, end: 8 } },
  )
  vi.mocked(writeAttachment).mockResolvedValueOnce('附件/原录音.m4a')
  vi.mocked(writeNote).mockResolvedValueOnce('为人处世/旧标题.md')
  for (const action of ['取消', '保存']) {
    page.save.click()
    await page.flush()
    const dialog = document.querySelector('[role=alertdialog]')!
    expect(dialog.textContent).toContain('保留完整原音频')
    const check = dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!
    expect(check.checked).toBe(false)
    check.click()
    expect(writeAttachment).not.toHaveBeenCalled()
    ;[...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === action)!.click()
    await page.flush()
  }
  expect(writeAttachment).toHaveBeenCalledExactlyOnceWith(
    '',
    expect.any(String),
    expect.stringMatching(/-原音频\.m4a$/),
    file,
  )
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain('contenttomd_audio: "../附件/原录音.m4a"')
  expect(localStorage.getItem('keep-original-video')).toBe('1')
})

it('保留原视频时使用原文件的扩展名', async () => {
  const video = new File(['video'], '原始视频.webm', { type: 'video/webm' })
  const view = await mount(
    '正文',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '原文精修',
    '视频',
    undefined,
    undefined,
    video,
  )
  view.save.click()
  await view.flush()
  const dialog = document.querySelector('[role=alertdialog]')!
  dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  ;[...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === '保存')!.click()
  await view.flush()
  expect(writeAttachment).toHaveBeenCalledWith(
    expect.any(String),
    expect.any(String),
    expect.stringMatching(/-原视频\.webm$/),
    video,
  )
  app?.unmount()
  const next = await mount(
    '正文',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '原文精修',
    '视频',
    undefined,
    undefined,
    video,
  )
  next.save.click()
  await next.flush()
  expect(document.querySelector<HTMLInputElement>('[role=alertdialog] input[type=checkbox]')?.checked).toBe(true)
})
it('无声视频的提示只在编辑区显示，保留原视频后可保存空正文', async () => {
  const video = new File(['video'], '无声视频.mp4', { type: 'video/mp4' })
  const notice = '没识别到视频里的说话内容。'
  const view = await mount('', false, undefined, undefined, undefined, '', '视觉收藏', '视频', '', undefined, video)
  const confirm = async (keep: boolean) => {
    view.save.click()
    await view.flush()
    const dialog = document.querySelector('[role=alertdialog]')!
    if (keep) dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
    ;[...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === '保存')!.click()
    await view.flush()
  }
  expect(view.root.querySelector('.video-panel')).not.toBeNull()
  expect(view.root.textContent).toContain(notice)
  await confirm(false)
  expect(writeNote).not.toHaveBeenCalled()
  vi.mocked(writeAttachment).mockResolvedValueOnce('附件/2026-10/原视频.mp4')
  vi.mocked(writeNote).mockResolvedValueOnce('为人处世/旧标题.md')
  await confirm(true)
  const markdown = vi.mocked(writeNote).mock.calls[0][3]
  expect(markdown).not.toContain(notice)
  expect(markdown).not.toContain('没识别到视频里的文本内容。')
})

it('撤销期编辑不写旧恢复副本，结束后才记录新编辑', async () => {
  const page = await mount()
  page.fileState.recoveryPaused = true
  await nextTick()
  await page.setTitle('新编辑')
  await new Promise((resolve) => setTimeout(resolve, 850))
  expect(saveEditRecovery).not.toHaveBeenCalled()
  expect(clearEditRecovery).not.toHaveBeenCalled()
  page.fileState.recoveryPaused = false
  await vi.waitFor(() => expect(saveEditRecovery).toHaveBeenCalled())
  expect(vi.mocked(saveEditRecovery).mock.calls[0][0].draft.title).toBe('新编辑')
})

it('确认覆盖时把用户确认过的完整文件和身份传给保存接口', async () => {
  vi.mocked(saveNote).mockResolvedValue('为人处世/新编辑.md')
  const page = await mount()
  page.fileState.blocked = true
  await page.setTitle('新编辑')
  await page.overwriteFile('用户确认过的外部文件', '外部文件身份')
  expect(vi.mocked(saveNote).mock.calls[0].slice(5)).toEqual(['用户确认过的外部文件', '外部文件身份'])
})

async function typeFileName(view: Awaited<ReturnType<typeof mount>>, value: string) {
  const field = view.root.querySelector<HTMLInputElement>('input[aria-label="文件名"]')
  if (!field) throw new Error('缺少文件名')
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  return field
}

it('文件名输入时保留末尾空格，能接着输入后面的字', async () => {
  const view = await mount()
  expect((await typeFileName(view, '旧标题 ')).value).toBe('旧标题 ')
  expect((await typeFileName(view, '旧标题 新')).value).toBe('旧标题 新')
})

it('文件名比标题多了编号时，能改回和标题一样的名字并保存；改回原名则不算修改', async () => {
  vi.mocked(saveNote).mockClear()
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  editStem = '旧标题（2）'
  const view = await mount()
  editStem = '旧标题'
  await typeFileName(view, '旧标题（')
  expect((await typeFileName(view, '旧标题（2）')).value).toBe('旧标题（2）')
  expect(view.save.disabled).toBe(true)
  await typeFileName(view, '旧标题（')
  const field = await typeFileName(view, '旧标题')
  field.dispatchEvent(new Event('blur'))
  await nextTick()
  expect(field.value).toBe('旧标题')
  expect(view.save.disabled).toBe(false)
  view.save.click()
  await view.flush()
  expect(vi.mocked(saveNote).mock.calls[0][3]).toBe('旧标题')
  expect(view.save.disabled).toBe(true)
})

it('标题末尾带空格，保存后算已保存', async () => {
  vi.mocked(saveNote).mockResolvedValue('为人处世/新标题.md')
  const view = await mount()
  await view.setTitle('新标题 ')
  view.save.click()
  await view.flush()
  expect(view.dirty).toHaveBeenLastCalledWith(false)
})

it('撤销期内保存，先通知结束撤销期再照常保存', async () => {
  vi.mocked(saveNote).mockClear()
  vi.mocked(saveNote).mockResolvedValue('为人处世/新标题.md')
  const view = await mount()
  view.fileState.recoveryPaused = true
  await view.setTitle('新标题')
  expect(view.save.disabled).toBe(false)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }))
  await view.flush()
  expect(view.acceptVersion).toHaveBeenCalledOnce()
  expect(saveNote).toHaveBeenCalledOnce()
})

it.each([{ shiftKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { defaultPrevented: true }])(
  '保存快捷键忽略非指定组合或已被处理的按键：%j',
  async ({ defaultPrevented, ...modifiers }) => {
    const view = await mount()
    await view.setTitle('尚未保存的标题')
    expect(view.save.disabled).toBe(false)
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true, ...modifiers })
    if (defaultPrevented) event.preventDefault()
    window.dispatchEvent(event)
    await view.flush()
    expect(saveNote).not.toHaveBeenCalled()
  },
)

it('重名时标题跟着文件名加序号，另存的内容与外壳写入的一致', async () => {
  vi.mocked(saveNote).mockResolvedValue('为人处世/新名-2.md')
  const view = await mount()
  const title = view.root.querySelector<HTMLTextAreaElement>('textarea.title')!
  title.value = '新名'
  title.dispatchEvent(new Event('input'))
  await nextTick()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
  await vi.waitFor(() => expect(title.value).toBe('新名-2'))
  vi.mocked(saveNote).mockClear()
  title.value = '再改'
  title.dispatchEvent(new Event('input'))
  await nextTick()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
  await vi.waitFor(() => expect(saveNote).toHaveBeenCalledOnce())
  expect(vi.mocked(saveNote).mock.calls[0][5]).toContain('title: "新名-2"')
})

it('笔记开着时不清理旧图，关闭笔记才清理', async () => {
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  await mount()
  editor!.commands.insertContent('改动')
  await nextTick()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
  await vi.waitFor(() => expect(saveNote).toHaveBeenCalledOnce())
  expect(cleanReplacedAttachments).not.toHaveBeenCalled()
  app.unmount()
  await vi.waitFor(() => expect(cleanReplacedAttachments).toHaveBeenCalledOnce())
})

it('附件文件夹不见了时，正文任何位置读不到的图片都显示灰格子，删除失效图片一次删掉', async () => {
  vi.mocked(readCover).mockRejectedValue(new Error('not found'))
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  editExtra = { attachmentsHome: { kind: 'missing' } }
  const body = '第一段 ![截图](../附件/a.png)。\n\n<img src="../附件/b.png" alt="界面" width="220" />\n\n最后一段'
  const view = await mount(body)
  editExtra = {}
  await view.flush()
  const placeholders = [...view.root.querySelectorAll('.tiptap .body-pic-failed')]
  expect(placeholders.map((p) => p.textContent?.trim())).toEqual(['附件文件夹不见了', '附件文件夹不见了'])
  // 没写宽度的图片读不到时，外框不能缩成 0 把灰格子裁掉
  const frame = placeholders[0].closest('.body-pic') as HTMLElement
  expect(frame.style.width).toBe('min(100%, 240px)')
  // 读不到的图片和顶部灰格子一样，不带任何按钮
  expect(frame.querySelector('.pic-tools, .pic-menu, .pic-resize, .frame-remove')).toBeNull()
  // 正文灰格子下就有删除入口，点任意一个都删掉全部失效图片
  // 每张读不到的图片下都有自己的删除入口
  expect([...view.root.querySelectorAll('.body-pic-remove')].map((b) => b.textContent?.trim())).toEqual([
    '删除图片',
    '删除图片',
  ])
  const remove = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '删除失效图片')!
  remove.click()
  await view.flush()
  expect(view.root.querySelector('.tiptap .body-pic')).toBeNull()
  view.save.click()
  await view.flush()
  const written = vi.mocked(saveNote).mock.calls[0][4]
  expect(written).not.toContain('附件/a.png')
  expect(written).not.toContain('附件/b.png')
  expect(written).toContain('最后一段')
})

it('每张读不到的正文图片可以单独删除，只删这一张', async () => {
  vi.mocked(readCover).mockRejectedValue(new Error('not found'))
  editExtra = { attachmentsHome: { kind: 'missing' } }
  const view = await mount('第一段\n\n![](../附件/a.png) ![](../附件/b.png)\n\n最后一段')
  editExtra = {}
  await view.flush()
  expect(view.root.querySelectorAll('.tiptap .body-pic-failed')).toHaveLength(2)
  ;(view.root.querySelector('.body-pic-remove') as HTMLButtonElement).click()
  await view.flush()
  expect(view.root.querySelectorAll('.tiptap .body-pic-failed')).toHaveLength(1)
})

it('图文笔记可对照正文，保留配图和原文附件，不标成仅根据图片整理', async () => {
  const files = [{ file: new File(['图'], '图.png', { type: 'image/png' }) }]
  const view = await mount(
    '图文合并',
    false,
    { files, saved: [] },
    undefined,
    undefined,
    '',
    '原文精修',
    '图片',
    '帖子正文',
  )
  expect(view.root.textContent).toContain('原文对照')
  vi.mocked(writeAttachment).mockResolvedValueOnce('附件/a.png').mockResolvedValueOnce('附件/b.txt')
  vi.mocked(writeNote).mockResolvedValueOnce('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const md = vi.mocked(writeNote).mock.calls[0][3]
  expect(md).toContain('transcript: "../附件/b.txt"')
  expect(md).toContain('![](../附件/a.png)')
  expect(md).not.toContain('仅根据图片整理')
})

it('导入笔记不显示原文对照也不写原文附件，保存和重开都保留导入笔记与摘要', async () => {
  vi.mocked(writeNote).mockResolvedValue('为人处世/旧标题.md')
  const fresh = await mount('原样正文', false, undefined, undefined, undefined, '', '导入笔记', '文字', '原样正文')
  expect(fresh.root.querySelector('label.summary')).not.toBeNull()
  expect([...fresh.root.querySelectorAll<HTMLButtonElement>('.tab')].map((b) => b.textContent?.trim())).toEqual([
    '属性信息',
  ])
  expect(fresh.root.textContent).toContain('导入笔记')
  fresh.save.click()
  await fresh.flush()
  expect(writeAttachment).not.toHaveBeenCalled()
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain('mode: 导入笔记')

  app?.unmount()
  document.body.replaceChildren()
  const reopened = await mount('原样正文', true, undefined, undefined, undefined, '', '导入笔记', '文字')
  expect(reopened.root.querySelector('label.summary')).not.toBeNull()
  expect(reopened.root.textContent).toContain('导入笔记')
})

it('新笔记或导入笔记里读不到的本机图片显示成失效灰格子和删除入口，不露出编辑按钮', async () => {
  const view = await mount('前文\n\n![丢了](assets/gone.png)\n\n![](附件/正文图片-1.png)\n\n后文', false)
  await view.flush()
  const failed = view.root.querySelectorAll('.tiptap .body-pic-failed')
  expect(failed).toHaveLength(2)
  const frame = failed[0].closest('.body-pic') as HTMLElement
  expect(frame.querySelector('.pic-tools, .pic-menu, .pic-resize, .frame-remove')).toBeNull()
  expect(view.root.querySelectorAll('.body-pic-remove')).toHaveLength(2)
  expect([...view.root.querySelectorAll('.body-pic-remove')].map((b) => b.textContent?.trim())).toEqual([
    '删除图片',
    '删除图片',
  ])
})

it('已保存笔记重开时，Windows 和 Mac 绝对路径本地图片也显示灰格子和删除入口，不读外部磁盘', async () => {
  const view = await mount(
    '前文\n\n![Mac](/Users/test/a.png)\n\n![Win](D:/test/b.png)\n\n![网图](https://example.com/c.png)\n\n后文',
    true,
  )
  await view.flush()
  expect(view.root.querySelectorAll('.tiptap .body-pic-failed')).toHaveLength(2)
  expect([...view.root.querySelectorAll('.body-pic-remove')].map((b) => b.textContent?.trim())).toEqual([
    '删除图片',
    '删除图片',
  ])
  expect(readCover).not.toHaveBeenCalled()
})

it('换库后相同编号不能代替原领域，重新选择后保留编辑并写进新库', async () => {
  const view = await mount('保留正文', false)
  await view.setTitle('保留标题')
  view.config.vaultPath = '/乙库'
  view.config.domains[0].name = '工作共享'
  await nextTick()
  expect(view.save.disabled).toBe(true)
  expect(view.root.textContent).toContain('请重新选择领域')
  await chooseDomain(view.root, '工作共享')
  vi.mocked(writeNote).mockResolvedValueOnce('工作共享/保留标题.md')
  view.save.click()
  await vi.waitFor(() =>
    expect(writeNote).toHaveBeenCalledWith('/乙库', '工作共享', '保留标题', expect.stringContaining('保留正文')),
  )
})

it('第二张图失败，恢复草稿后只补第二张，并核对原笔记版本', async () => {
  const { retryImages } = await import('../shell/noteImages')
  const files = ['甲', '乙'].map((name) => ({ file: new File([name], name + '.png', { type: 'image/png' }) }))
  const view = await mount('保留正文', false, { files, saved: [] }, undefined, undefined, '', '视觉收藏', '图片')
  vi.mocked(writeAttachment).mockResolvedValueOnce('附件/a.png').mockRejectedValueOnce(new Error('空间不足'))
  vi.mocked(writeNote).mockResolvedValueOnce('为人处世/旧标题.md')
  view.save.click()
  await view.flush()
  const partial = view.saved.mock.calls[0][0].partial
  expect(partial).toBeDefined()
  const { data, files: blobs } = toDraft({ ...view.job, partial })
  const restored = fromDraft(
    JSON.parse(JSON.stringify(data)),
    Object.fromEntries(blobs.map((f) => [f.name, f.blob])),
  ).job
  vi.mocked(writeAttachment).mockResolvedValueOnce('附件/冲突.png')
  vi.mocked(saveNote).mockRejectedValueOnce(new Error('已被其他程序修改'))
  await expect(retryImages(restored.partial!, restored.images!)).rejects.toThrow('已被其他程序修改')
  expect(removeAttachment).toHaveBeenCalledExactlyOnceWith('', '附件/冲突.png')
  vi.mocked(writeAttachment).mockClear().mockResolvedValueOnce('附件/b.png')
  vi.mocked(saveNote).mockClear()
  vi.mocked(saveNote).mockResolvedValueOnce('为人处世/旧标题.md')
  await retryImages(restored.partial!, restored.images!)
  expect(writeAttachment).toHaveBeenCalledOnce()
  expect(writeNote).toHaveBeenCalledOnce()
  const [, path, , , content, expected] = vi.mocked(saveNote).mock.calls[0]
  expect(path).toBe('为人处世/旧标题.md')
  expect(expected).toBe(vi.mocked(writeNote).mock.calls[0][3])
  expect(content).toMatch(/a\.png[\s\S]*b\.png[\s\S]*保留正文/)
})

const frameBody = '### 准备\n\n清点展品数量。\n\n### 布展\n\n调整**展台**高度。\n\n核对展签编号。'
async function linkedVideo(body = frameBody, text = '', restored?: Job, mediaRange?: Job['mediaRange']) {
  const view = await mount(
    body,
    false,
    undefined,
    undefined,
    undefined,
    '',
    restored?.mode ?? '要点提炼',
    '视频',
    text,
    undefined,
    new File(['v'], '展览.mp4'),
    undefined,
    undefined,
    [1.112345, 6.01, 11.25],
    undefined,
    {
      mediaRange,
      frameLinks: [
        { frame: 1, seconds: 1.11, quote: '清点展品数量', evidence: '展品数量清单' },
        { frame: 2, seconds: 6.01, quote: '调整展台高度', evidence: '展台高度标记' },
        { frame: 3, seconds: 11.25, quote: '核对展签编号', evidence: '展签编号对照' },
      ],
      timing: text ? [{ from: 0, to: text.length, start: 1, end: 2 }] : undefined,
      draftMedia: restored?.draftMedia,
      edits: restored?.edits,
    },
  )
  const player = view.root.querySelector('video')!
  Object.defineProperty(player, 'duration', { value: 15 })
  const pause = vi.spyOn(player, 'pause').mockImplementation(() => {})
  player.dispatchEvent(new Event('loadedmetadata'))
  await view.flush()
  const buttons = (selector: string) => [...view.root.querySelectorAll<HTMLButtonElement>(selector)]
  return { ...view, player, pause, buttons }
}

it('选段从原片起点开始回听，仍可查看区间之外的画面', async () => {
  const v = await linkedVideo(frameBody, '有声内容', undefined, { start: 5, end: 12 })
  expect(v.player.currentTime).toBe(5)
  expect(v.root.textContent).toContain('00:05 至 00:12')
  v.player.currentTime = 1
  v.player.dispatchEvent(new Event('timeupdate'))
  await v.flush()
  expect(v.player.currentTime).toBe(1)
})

it('视觉收藏重选原视频恢复草稿，仍能从插图返回且不会再插同一张图', async () => {
  const v = await linkedVideo()
  v.buttons('.heading-frames')[0].click()
  await v.flush()
  const { source } = mockFrameCapture()
  v.buttons('.related-insert')[0].click()
  source.dispatchEvent(new Event('loadeddata'))
  await nextTick()
  source.dispatchEvent(new Event('seeked'))
  await v.flush()
  const edits = { ...v.job.draft!, body: v.editor.getMarkdown().replace('核对展签编号', '不必核对展签编号') }
  const { data, files } = toDraft({ ...v.job, mode: '视觉收藏', edits, draftMedia: v.draftMedia() })
  const restored = fromDraft(JSON.parse(JSON.stringify(data)), Object.fromEntries(files.map((f) => [f.name, f.blob])))
  expect(restored.needsFile).toBe(true)
  expect(current.value?.action?.label).toBe('撤销')
  app.unmount()
  expect(current.value).toBeNull()
  vi.restoreAllMocks()
  const back = await linkedVideo(frameBody, '', restored.job)
  expect(back.buttons('.body-frame-time')).toHaveLength(1)
  expect(back.buttons('.heading-frames').map((b) => b.textContent)).toEqual(['1 张', '1 张'])
  back.buttons('.body-frame-time')[0].click()
  await back.flush()
  expect(back.player.currentTime).toBe(1.112345)
  const add = back.buttons('.related-insert')[0]
  expect(add.textContent?.trim()).toBe('已插入')
  add.click()
  await back.flush()
  expect(back.draftMedia()?.inlineImages).toHaveLength(1)
})

it('单张、多张共用小节入口，独立于回听，切换画面时只定位不插入', async () => {
  const v = await linkedVideo(frameBody, '清点展品数量。')
  expect(v.buttons('.heading-frames').map((b) => b.textContent)).toEqual(['1 张', '2 张'])
  expect(v.buttons('.heading-replay')).toHaveLength(1)
  v.buttons('.heading-frames')[0].click()
  await v.flush()
  expect(v.buttons('.related-insert')).toHaveLength(1)
  expect(v.player.currentTime).toBe(1.112345)
  expect(v.pause).toHaveBeenCalled()
  v.buttons('.heading-frames')[1].click()
  await v.flush()
  expect(v.buttons('.related-insert')).toHaveLength(2)
  expect(v.player.currentTime).toBe(6.01)
  v.buttons('.related-frame .reference-frame')[1].click()
  await v.flush()
  expect(v.player.currentTime).toBe(11.25)
  expect(v.root.querySelector('.frame-quote')?.textContent).toBe('核对展签编号')
  expect(v.editor.getMarkdown()).toBe(frameBody)
  expect(v.draftMedia()?.inlineImages).toBeUndefined()
  v.buttons('.related-all')[0].click()
  await v.flush()
  expect(v.buttons('.reference-grid .reference-frame')).toHaveLength(3)
})

it('无口播时也能逆序插入到各自段后，连点不重复，撤销不留下草稿附件', async () => {
  const v = await linkedVideo()
  v.buttons('.heading-frames')[1].click()
  await v.flush()
  const { source: frame } = mockFrameCapture()
  for (const i of [1, 0]) {
    const button = v.buttons('.related-insert')[i]
    button.click()
    button.click()
    frame.dispatchEvent(new Event('loadeddata'))
    await nextTick()
    frame.dispatchEvent(new Event('seeked'))
    await v.flush()
    expect(v.buttons('.heading-frames')).toHaveLength(2)
    expect(v.root.querySelector('.frame-quote')).not.toBeNull()
    button.click()
    await v.flush()
  }
  expect(v.buttons('.body-frame-time').map((b) => b.textContent?.trim())).toEqual(['00:06', '00:11'])
  expect(v.draftMedia()?.frames).toHaveLength(0)
  expect(v.draftMedia()?.inlineImages).toHaveLength(2)
  const md = v.editor.getMarkdown()
  const [first, second] = v.draftMedia()!.inlineImages!
  expect(md.indexOf(first.src)).toBeGreaterThan(md.indexOf('高度'))
  expect(md.indexOf(first.src)).toBeLessThan(md.indexOf('核对'))
  expect(md.indexOf(second.src)).toBeGreaterThan(md.indexOf('核对'))
  v.buttons('.body-frame-time')[1].click()
  await v.flush()
  expect(v.player.currentTime).toBe(11.25)
  expect(v.editor.commands.undo()).toBe(true)
  await v.flush()
  expect(v.draftMedia()?.inlineImages?.map((x) => x.src)).toEqual([second.src])
  expect(v.buttons('.heading-frames')).toHaveLength(2)
  expect(v.editor.commands.undo()).toBe(true)
  await v.flush()
  expect(v.draftMedia()?.inlineImages).toBeUndefined()
  expect(v.editor.getMarkdown()).toBe(frameBody)
  expect(v.editor.commands.redo()).toBe(true)
  await v.flush()
  expect(v.draftMedia()?.inlineImages?.map((x) => x.src)).toEqual([second.src])
  v.save.click()
  await v.flush()
  const dialog = document.querySelector('[role=alertdialog]')!
  ;[...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === '保存')!.click()
  await v.flush()
  expect(writeAttachment).toHaveBeenCalledTimes(1)
  expect(vi.mocked(writeNote).mock.calls[0][3]).toContain('../附件/2026-10/新裁剪.png')
})

it('重复短语不猜位置，截帧时改写原段落也不能插到别处', async () => {
  const v = await linkedVideo(frameBody + '\n\n清点展品数量。')
  expect(v.buttons('.heading-frames').map((b) => b.textContent)).toEqual(['2 张'])
  v.buttons('.heading-frames')[0].click()
  await v.flush()
  const { source: frame } = mockFrameCapture()
  v.buttons('.related-insert')[0].click()
  v.editor.commands.setContent('<h3>修改</h3><p>只保留新的段落。</p>')
  frame.dispatchEvent(new Event('loadeddata'))
  await nextTick()
  frame.dispatchEvent(new Event('seeked'))
  await v.flush()
  expect(v.draftMedia()?.inlineImages).toBeUndefined()
  expect(v.buttons('.heading-frames')).toHaveLength(0)
  expect(v.buttons('.related-insert')).toHaveLength(0)
})

it('一段对应两张图时保持画面顺序，移除后不留下空行', async () => {
  const body = '调整展台高度，再核对展签编号。'
  const v = await linkedVideo(body)
  v.buttons('.heading-frames')[0].click()
  await v.flush()
  const { source } = mockFrameCapture()
  for (const add of v.buttons('.related-insert')) {
    add.click()
    source.dispatchEvent(new Event('loadeddata'))
    await nextTick()
    source.dispatchEvent(new Event('seeked'))
    await v.flush()
  }
  expect(v.buttons('.body-frame-time').map((button) => button.textContent)).toEqual(['00:06', '00:11'])
  for (const remove of v.buttons('.body-pic .frame-remove')) {
    remove.click()
    await v.flush()
  }
  expect(v.editor.getMarkdown()).toBe(body)
  expect(v.draftMedia()?.inlineImages).toBeUndefined()
})

it('正文截图秒数或唯一口播时间明显冲突时不推荐，编辑后不能把入口挪到另一个段落', async () => {
  const v = await linkedVideo(frameBody.replace('清点展品数量。', '清点展品数量（截图 9 秒）。'), '核对展签编号。')
  expect(v.buttons('.heading-frames').map((b) => b.textContent)).toEqual(['1 张'])
  v.buttons('.heading-frames')[0].click()
  await v.flush()
  expect(v.player.currentTime).toBe(6.01)
  v.editor.commands.setContent('<p>不再调整展台高度。</p>')
  await v.flush()
  expect(v.buttons('.related-insert')).toHaveLength(0)
})

it('同段两句各有截图时间时，只保留符合所在句的关联', async () => {
  const v = await linkedVideo(
    '清点展品数量（截图 6.01 秒）。调整展台高度（截图 1.11 秒）。核对展签编号（截图 11.25 秒）。',
  )
  expect(v.buttons('.heading-frames').map((b) => b.textContent)).toEqual(['1 张'])
  v.buttons('.heading-frames')[0].click()
  await v.flush()
  expect(v.player.currentTime).toBe(11.25)
})

it('刚加载就定位不被默认预览时间覆盖，截图尚透明时等到真正的黑色画面才插入', async () => {
  const v = await linkedVideo()
  v.buttons('.heading-frames')[0].click()
  await v.flush()
  const { source, drawImage, getImageData } = mockFrameCapture()
  getImageData.mockImplementation(() => ({ data: [0, 0, 0, drawImage.mock.calls.length === 1 ? 0 : 255] }))
  v.buttons('.related-insert')[0].click()
  source.dispatchEvent(new Event('loadeddata'))
  await nextTick()
  source.dispatchEvent(new Event('seeked'))
  await v.flush()
  expect(HTMLCanvasElement.prototype.toBlob).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(v.draftMedia()?.inlineImages).toHaveLength(1))
  expect(drawImage).toHaveBeenCalledTimes(2)
  expect(HTMLCanvasElement.prototype.toBlob).toHaveBeenCalledOnce()
  expect(v.player.src).not.toContain('#t=')
})

function mockFrameCapture() {
  const source = document.createElement('video')
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => (tag === 'video' ? source : create(tag)))
  vi.spyOn(source, 'pause').mockImplementation(() => {})
  vi.spyOn(source, 'load').mockImplementation(() => {})
  Object.defineProperties(source, { videoWidth: { value: 640 }, videoHeight: { value: 360 }, readyState: { value: 2 } })
  const drawImage = vi.fn()
  const getImageData = vi.fn(() => ({ data: [0, 0, 0, 255] }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    getImageData,
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(new Blob(['frame'])))
  return { source, drawImage, getImageData }
}

it('点击关键画面和前后切换精确定位并暂停，不自动截取附件', async () => {
  const view = await mount(
    '正文',
    false,
    undefined,
    undefined,
    undefined,
    '',
    '视觉收藏',
    '视频',
    '',
    undefined,
    new File(['v'], 'a.mp4'),
    undefined,
    undefined,
    [1.11, 6.01],
  )
  const video = view.root.querySelector('video')!
  Object.defineProperty(video, 'duration', { value: 2, configurable: true })
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => {})
  video.dispatchEvent(new Event('loadedmetadata'))
  await nextTick()
  expect(view.root.querySelector('.video-track button')).toBeNull()
  const open = view.root.querySelector<HTMLButtonElement>('.reference-toggle')!
  expect(open.getAttribute('aria-expanded')).toBe('false')
  expect(view.root.querySelector('.frame-navigation .video-icon')).toBeNull()
  open.click()
  await nextTick()
  expect(view.root.querySelectorAll('.reference-frame')).toHaveLength(1)
  expect(view.root.querySelector('.frame-navigation .video-icon')).toBeNull()
  Object.defineProperty(video, 'duration', { value: 10 })
  video.dispatchEvent(new Event('loadedmetadata'))
  await nextTick()
  expect(view.root.querySelectorAll('.frame-navigation .video-icon')).toHaveLength(2)
  expect(view.root.querySelectorAll('.reference-frame')).toHaveLength(2)
  view.root.querySelector<HTMLButtonElement>('.reference-frame')!.click()
  await nextTick()
  expect(video.currentTime).toBe(1.11)
  view.root.querySelector<HTMLButtonElement>('[aria-label="下一个关键画面"]')!.click()
  await nextTick()
  expect(video.currentTime).toBe(6.01)
  view.root.querySelector<HTMLButtonElement>('[aria-label="上一个关键画面"]')!.click()
  expect(video.currentTime).toBe(1.11)
  expect(pause).toHaveBeenCalledTimes(3)
  expect(view.root.querySelector('.video-heading-row .frame-count')?.textContent?.trim()).toBe('0 张')
  const { source, drawImage } = mockFrameCapture()
  view.root.querySelectorAll<HTMLButtonElement>('.reference-add')[1].click()
  source.dispatchEvent(new Event('loadeddata'))
  await nextTick()
  source.dispatchEvent(new Event('seeked'))
  await view.flush()
  expect(video.currentTime).toBe(1.11)
  expect(pause).toHaveBeenCalledTimes(3)
  expect(source.currentTime).toBe(6.01)
  const added = view.root.querySelectorAll<HTMLButtonElement>('.reference-add')[1]
  expect(added.getAttribute('aria-disabled')).toBe('true')
  expect(view.root.querySelector('.video-frames .frame-time')?.textContent).toBe('0:06')
  open.click()
  await nextTick()
  expect(open.getAttribute('aria-expanded')).toBe('false')
  expect(view.root.querySelector('.frame-navigation .video-icon')).toBeNull()
  open.click()
  await nextTick()
  view.root.querySelectorAll<HTMLButtonElement>('.reference-add')[1].click()
  await view.flush()
  expect(drawImage).toHaveBeenCalledTimes(1)
  expect(drawImage).toHaveBeenCalledWith(source, 0, 0)
  expect(view.root.querySelector('.video-heading-row .frame-count')?.textContent?.trim()).toBe('1 张')
})

it('修改正文一个字后，未动过的双链、嵌入、公式、脚注、自定义任务、下标和裸链接逐字保留', async () => {
  const body = [
    '第一段',
    '',
    '看 [[甲]] 与 [[笔记#小节|别名]]',
    '',
    '![[笔记#小节]]',
    '',
    '公式 $a_1 * b_1$ 与 $\\frac{a}{b}$',
    '',
    '正文[^1]继续。',
    '',
    '[^1]: 脚注内容',
    '',
    '- [/] 进行中',
    '- [x] 已完成',
    '',
    '化学式 H~2~O 与 ~~旧词~~',
    '',
    '链接 https://a.com/a_b?x=1&y=2',
  ].join('\n')
  const view = await mount(body, true)
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const editor = view.editor!
  editor.view.dispatch(editor.state.tr.insertText('新', 1))
  await view.flush()
  view.save.click()
  await vi.waitFor(() => expect(saveNote).toHaveBeenCalledOnce())
  const saved = vi.mocked(saveNote).mock.calls[0][4]
  const savedBody = saved.replace(/^---[\s\S]*?\n---\n\n/, '').trimEnd()
  expect(savedBody).toBe('新' + body)
})

it('两处正文相同，先后点击仍各自定位到原句', async () => {
  const line = '盖上锅盖小火焖煮十分钟。'
  const view = await mount(line + '\n\n' + line, false, undefined, undefined, undefined, '', '原文精修', '文字', line)
  const tabs = [...view.root.querySelectorAll<HTMLButtonElement>('.tab')]
  tabs.find((tab) => tab.textContent?.includes('原文对照'))!.click()
  await view.flush()
  const scroll = vi.fn()
  const row = view.root.querySelector<HTMLElement>('.panel [data-i="0"]')!
  row.scrollIntoView = scroll
  const blocks = view.root.querySelectorAll<HTMLElement>('.tiptap > p')
  blocks[0].click()
  await view.flush()
  expect(scroll).toHaveBeenCalledTimes(1)
  blocks[1].click()
  await view.flush()
  expect(scroll).toHaveBeenCalledTimes(2)
})

it('切到原文对照时，标题下多出一行，滚动跟着补上，正文留在原来的高度', async () => {
  const view = await mount('图文合并', false, undefined, undefined, undefined, '', '原文精修', '文字', '帖子正文')
  const paper = view.root.querySelector<HTMLElement>('.paper')!
  const body = paper.querySelector<HTMLElement>('.tiptap')!
  // 属性行高 38：出现后正文下移 38，滚动多少就上移多少
  body.getBoundingClientRect = () =>
    new DOMRect(0, 200 + (paper.querySelector('.meta-row') ? 38 : 0) - paper.scrollTop, 600, 900)
  paper.scrollTop = 60
  const tabs = [...view.root.querySelectorAll<HTMLButtonElement>('.tab')]
  tabs.find((tab) => tab.textContent?.includes('原文对照'))!.click()
  await view.flush()
  expect(paper.querySelector('.meta-row')).not.toBeNull()
  expect(paper.scrollTop).toBe(98)
  tabs.find((tab) => tab.textContent?.includes('属性信息'))!.click()
  await view.flush()
  expect(paper.scrollTop).toBe(60)
})

it.each([
  ['没换领域时留在原来的子文件夹', '为人处世', '为人处世/项目A', '../../附件/2026-10/'],
  ['换了领域时移到新领域的第一层', '其他', '其他', '../附件/2026-10/'],
])('子文件夹里的笔记%s，图片路径跟着位置写', async (_, domain, folder, prefix) => {
  const path = '为人处世/项目A/旧标题.md'
  editExtra = { path }
  const view = await mount('正文 ![图](../../附件/2026-10/正文图.png)', true, {
    files: [{ file: new File(['x'], '顶图.png', { type: 'image/png' }), noteImageIndex: 0, crop: null }],
    saved: [{ path: '../../附件/2026-10/顶图.png', caption: '' }],
  }).finally(() => (editExtra = {}))
  expect(view.root.querySelector('.save-folders')?.textContent).toBe('/ 为人处世 / 项目A')
  if (domain !== '为人处世') await chooseDomain(view.root, domain)
  await view.setTitle('新标题')
  vi.mocked(saveNote).mockResolvedValue(`${folder}/新标题.md`)
  view.save.click()
  await view.flush()
  const [, from, to, , md] = vi.mocked(saveNote).mock.calls[0]
  expect([from, to]).toEqual([path, folder])
  const text = decodeURIComponent(md)
  expect(text).toContain(`${prefix}顶图.png`)
  expect(text).toContain(`(${prefix}正文图.png)`)
  if (folder === '其他') expect(text).not.toContain('../../')
})

it.each([
  ['只改标题', false, false],
  ['改正文', true, false],
  ['另存到别的领域后改正文', true, true],
])('子文件夹里的笔记换领域后接着保存（%s），附件链接仍按新位置写', async (_, editBody, copy) => {
  const old = '../../附件/2026-10/'
  editExtra = {
    path: '为人处世/项目A/旧标题.md',
    meta: {
      domain: '为人处世',
      type: '视频',
      mode: '视觉收藏',
      source: '',
      platform: '',
      author: '',
      created: '2026-10-23',
      cover: `${old}画面.png`,
      video: `${old}会议.mp4`,
      transcript: `${old}转写.txt`,
    },
  }
  const view = await mount(
    `第一段\n\n正文 ![图](${old}正文图.png)\n\n[资料](${old}资料.pdf)`,
    true,
    {
      files: [{ file: new File(['x'], '画面.png', { type: 'image/png' }), noteImageIndex: 0, crop: null }],
      saved: [{ path: `${old}画面.png`, caption: '画面' }],
    },
    undefined,
    undefined,
    '',
    '视觉收藏',
    '视频',
  ).finally(() => (editExtra = {}))
  await chooseDomain(view.root, '其他')
  vi.mocked(saveNote).mockImplementation(async (_root, _from, folder, stem) => `${folder}/${stem}.md`)
  vi.mocked(writeNote).mockImplementation(async (_root, folder, stem) => `${folder}/${stem}.md`)
  if (copy) await view.saveCopy()
  else view.save.click()
  await view.flush()
  expect(copy ? writeNote : saveNote).toHaveBeenCalledOnce()
  vi.mocked(saveNote).mockClear()
  // 不关页面就能找到原视频，换了写法的画面缩略图也还在
  const tab = (name: string) =>
    [...view.root.querySelectorAll<HTMLButtonElement>('.tab')].find((item) => item.textContent?.trim() === name)!
  tab('视频画面').click()
  await view.flush()
  expect(vi.mocked(readVideoAttachment).mock.calls[0]?.[1]).toBe('附件/2026-10/会议.mp4')
  expect(view.root.querySelector('.video-frame img')).not.toBeNull()
  tab('属性信息').click()
  await nextTick()
  view.root.querySelector<HTMLButtonElement>('.attachment-open')!.click()
  await view.flush()
  expect(vi.mocked(openNote).mock.calls.at(-1)?.[1]).toBe('附件/2026-10/会议.mp4')

  if (editBody) {
    // 连同带图片、链接的两段一起改，都要重新生成
    const doc = view.editor!.state.doc
    let tr = view.editor!.state.tr
    const starts: number[] = []
    doc.forEach((_node, offset) => starts.push(offset + 1))
    for (const at of starts.reverse()) tr = tr.insertText('新', at)
    view.editor!.view.dispatch(tr)
    await view.flush()
  } else await view.setTitle('新标题')
  view.save.click()
  await view.flush()
  expect(saveNote).toHaveBeenCalledOnce()
  const text = decodeURIComponent(vi.mocked(saveNote).mock.calls[0][4])
  for (const name of ['正文图.png', '资料.pdf', '画面.png', '会议.mp4', '转写.txt'])
    expect(text).toMatch(new RegExp(`(?<!/)\\.\\./附件/2026-10/${name}`))
  expect(text).not.toContain('../../')
})

it('换领域保存后接着改一段，没动过的段落一字不变，只有附件链接换了写法', async () => {
  const old = '../../附件/2026-10/'
  const rest = (prefix: string) =>
    `* 甲\n* 乙\n\n3. 三\n3. 又三\n\n~~~\n代码\n~~~\n\n|甲|乙|\n|-|-|\n|1|2|\n\n![图](${prefix}图.png)`
  editExtra = { path: '为人处世/项目A/旧标题.md' }
  const view = await mount(`首段\n\n${rest(old)}`).finally(() => (editExtra = {}))
  await chooseDomain(view.root, '其他')
  vi.mocked(saveNote).mockImplementation(async (_root, _from, folder, stem) => `${folder}/${stem}.md`)
  view.save.click()
  await view.flush()
  view.editor!.view.dispatch(view.editor!.state.tr.insertText('新', 1))
  await view.flush()
  view.save.click()
  await view.flush()
  expect(saveNote).toHaveBeenCalledTimes(2)
  for (const [index, first] of ['首段', '新首段'].entries()) {
    const saved = vi.mocked(saveNote).mock.calls[index][4]
    expect(saved.replace(/^---[\s\S]*?\n---\n\n/, '').trimEnd()).toBe(`${first}\n\n${rest('../附件/2026-10/')}`)
  }
})

it('自动裁剪过的截图同时保存完整原图，笔记里记下位置，以后能恢复', async () => {
  const crop = { x: 0, y: 40, w: 300, h: 500 }
  const view = await mount(
    '正文',
    false,
    {
      files: [
        { file: new File(['long'], '截图.png', { type: 'image/png' }), autoCrop: crop, crop },
        { file: new File(['plain'], '照片.png', { type: 'image/png' }), autoCrop: null, crop: null },
      ],
      saved: [],
    },
    undefined,
    undefined,
    '',
    '要点提炼',
    '图片',
  )
  let n = 0
  vi.mocked(writeAttachment).mockImplementation(async () => `附件/2026-10/${++n}.png`)
  vi.mocked(writeNote).mockResolvedValue('其他/截图.md')
  view.save.click()
  await view.flush()
  expect(vi.mocked(cropForSave).mock.calls.map((call) => call[1])).toEqual([crop, null, null])
  const md = vi.mocked(writeNote).mock.calls[0][3]
  const { images } = parseNoteBody(md.slice(md.indexOf('\n---\n') + 5))
  expect(images.map((image) => [image.path, image.original, image.crop])).toEqual([
    ['../附件/2026-10/1.png', '../附件/2026-10/2.png', crop],
    ['../附件/2026-10/3.png', undefined, undefined],
  ])
})

it('旧笔记查找跨格式词，切换到原文并返回，不改正文、不触发保存', async () => {
  const v = await mount(
    '保留**秋天**的光，秋天的风。',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '文字',
    '这也是秋天的光。',
  )
  const before = editor?.getJSON()
  const send = (key: string) =>
    window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: key === 'f', metaKey: false, cancelable: true }))
  send('f')
  await v.flush()
  const input = v.root.querySelector<HTMLInputElement>('[aria-label="笔记内查找"] input')
  expect(input).toBeTruthy()
  if (!input) throw Error('未显示查找栏')
  input.value = '秋天的'
  input.dispatchEvent(new Event('input'))
  await v.flush()
  expect(v.root.querySelector('.find-count')?.textContent).toBe('1 / 3')
  v.root.querySelector<HTMLButtonElement>('[aria-label="上一处"]')?.click()
  await v.flush()
  expect(v.root.querySelector('.find-count')?.textContent).toBe('3 / 3')
  expect(v.root.querySelector('[role=tab][aria-selected=true]')?.textContent?.trim()).toBe('原文对照')
  expect(v.root.querySelector<HTMLElement>('.panel')?.style.display).toBe('')
  send('Escape')
  await v.flush()
  expect(v.root.querySelector('.find-count')).toBeNull()
  expect(v.back).not.toHaveBeenCalled()
  expect(editor?.getJSON()).toEqual(before)
  expect(v.dirty).not.toHaveBeenCalledWith(true)
  expect(saveNote).not.toHaveBeenCalled()
})

it('前面缺图后按原始图号对照，同一处文字不误开下一张', async () => {
  const pictures = {
    files: [1, 2].map((noteImageIndex) => ({
      noteImageIndex,
      file: new File(['photo'], noteImageIndex + 1 + '.png', { type: 'image/png' }),
    })),
    saved: [1, 2, 3].map((n) => ({ path: '../附件/' + n + '.png', caption: '' })),
  }
  const view = await mount(
    '### 第 1 张\n\n地址缺失\n\n### 第 2 张\n\n天文台地址\n\n### 第 3 张\n\n气象局地址',
    true,
    pictures,
    undefined,
    undefined,
    '',
    '提取内容',
    '图片',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { area: '图片文字', image: 2, text: '天文台地址', query: '地址' },
  )
  await view.flush()
  const selected = () => view.root.querySelector('[role=tab][aria-selected=true]')?.textContent?.trim()
  expect(selected()).toBe('原图对照')
  expect(view.root.querySelector('.frame img')?.getAttribute('alt')).toBe('2.png')
  expect(view.root.querySelector('.reading-bar')?.contains(document.activeElement)).toBe(true)
  document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }),
  )
  await view.flush()
  expect(selected()).toBe('属性信息')
  expect(view.dirty).not.toHaveBeenCalledWith(true)
})

it('多行代码只跳到命中整组搜索词的那一行', async () => {
  const view = await mount('~~~js\nconsole.log("a")\nconsole.log("b")\n~~~')
  const query = 'console "b"'
  const found = noteMatches(view.root, query, false)
  const i = targetIndex(found, { area: '正文', text: 'console.log("b")', query })
  expect(found[i].offset).toBe(17)
})

it('命中表格的一行时，跳过前面同名的小标题，原文连续跨句可查', async () => {
  const view = await mount(
    '## 名称\n\n| 名称 | 费用 |\n| --- | --- |\n| 交通 | 元 |',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '文字',
    '这里是起点。终点在右侧。',
  )
  const query = '名称 费用'
  const found = noteMatches(view.root, query, false)
  expect(targetIndex(found, { area: '正文', text: '| 名称 | 费用 |', query })).toBe(1)
  expect(noteMatches(view.root, '起点。终点', false).map((m) => m.area)).toEqual(['原文'])
})

it('源码模式选中具体字符，迟到的图片不拉回用户主动滚动的位置', async () => {
  const text = '<details>\n开头\n' + '段落\n'.repeat(100) + '末尾\n</details>'
  const v = await mount(
    text,
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '文字',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { area: '正文', text: '末尾', query: '末尾' },
  )
  await v.flush()
  const field = v.root.querySelector<HTMLTextAreaElement>('.body-raw')!
  expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('末尾')
  const paper = v.root.querySelector<HTMLElement>('.paper')!
  vi.spyOn(paper, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 500))
  paper.scrollTop = 410
  paper.dispatchEvent(new Event('scroll'))
  field.dispatchEvent(new Event('load'))
  await v.flush()
  expect(paper.scrollTop).toBe(410)
  expect(v.dirty).not.toHaveBeenCalledWith(true)
})

it('视频去配置时收起浮窗，返回后保留选择和手改内容，等点击才取画面', async () => {
  const page = await mount(
    '手改正文',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '视频',
    '已存的讲解',
    undefined,
    undefined,
    '../附件/视频.mp4',
  )
  page.config.services.text.apiKey = 'isolated-test'
  await page.setTitle('手改名称')
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '新稿' }
  })
  page.root.querySelector<HTMLButtonElement>('.organize')!.click()
  await page.flush()
  expect(document.querySelector('.organize-pop .extra-source [aria-expanded]')).toBeNull()
  expect(document.querySelector('.organize-pop .range-options button')?.getAttribute('aria-expanded')).toBe('false')
  const toggle = () => document.querySelector<HTMLInputElement>('.organize-pop [role=switch]')!
  const action = () => document.querySelector<HTMLButtonElement>('.organize-pop .primary')!
  expect(toggle().checked).toBe(false)
  expect(action().textContent).toBe('开始整理')
  toggle().click()
  await nextTick()
  expect(action().textContent).toBe('去配置')
  action().click()
  expect(page.goSettings).toHaveBeenCalledWith(['vision'])
  page.fileState.active = false
  await page.flush()
  expect(document.querySelector('.organize-pop')).toBeNull()
  page.config.services.vision.apiKey = 'isolated-test'
  page.fileState.active = true
  await page.flush()
  expect(toggle().checked).toBe(true)
  expect(action().textContent).toBe('开始整理')
  expect(page.root.querySelector<HTMLTextAreaElement>('textarea.title')?.value).toBe('手改名称')
  expect(run).not.toHaveBeenCalled()
  expect(readVideoAttachment).not.toHaveBeenCalled()
  vi.mocked(readVideoAttachment).mockResolvedValueOnce(new Blob(['video']))
  action().click()
  await page.flush()
  expect(run).toHaveBeenCalledOnce()
  expect(run.mock.calls[0][1].readVideoFrames).toBeTypeOf('function')
  expect(run.mock.calls[0][0].transcript).toBe('已存的讲解')
  expect(run.mock.calls[0][0].steps.filter((s) => s.status !== 'done').map((s) => s.id)).toEqual(['organize'])
})

it('精修已有转写可只选择唯一补充小节，保留后面的手稿且不重复追加', async () => {
  const page = await mount(
    '旧稿\n\n### 补充文字\n\n讲者叫林荫\n\n### 私人记录\n\n不发给服务',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '原文精修',
    '音频',
    '音频原话',
  )
  page.config.services.text.apiKey = 'isolated-test'
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '新稿\n\n### 补充文字\n\n' + job.supplement }
  })
  page.root.querySelector<HTMLButtonElement>('.organize')!.click()
  await page.flush()
  expect(document.querySelector('.extra-text')?.textContent).toBe('讲者叫林荫')
  const toggle = document.querySelector<HTMLInputElement>('.organize-pop [role=switch]')!
  expect(toggle.checked).toBe(false)
  toggle.click()
  await nextTick()
  document.querySelector<HTMLButtonElement>('.organize-pop .primary')!.click()
  await page.flush()
  expect(run.mock.calls[0][0].supplement).toBe('讲者叫林荫')
  expect(page.root.querySelector('.paper .body')?.textContent).toBe('新稿补充文字讲者叫林荫私人记录不发给服务')
})

it('视觉收藏没有画面时不能只用补充文字覆盖旧笔记', async () => {
  const page = await mount(
    '私人手稿',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '本地收藏',
    '视频',
    undefined,
    undefined,
    undefined,
    '../附件/留存.mp4',
  )
  page.config.services.vision.apiKey = 'isolated-test'
  vi.mocked(readVideoAttachment).mockResolvedValueOnce(new Blob(['video']))
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.frameTimes = []
    job.draft = { ...page.job.draft!, body: '### 补充文字\n\n' + job.supplement }
  })
  page.root.querySelector<HTMLButtonElement>('.organize')!.click()
  await page.flush()
  Array.from(document.querySelectorAll<HTMLButtonElement>('.organize-pop .choices button'))
    .find((b) => b.textContent?.trim() === '视觉收藏')!
    .click()
  await nextTick()
  document.querySelector<HTMLInputElement>('.extra-source input')!.click()
  await nextTick()
  document.querySelector<HTMLButtonElement>('.organize-pop .primary')!.click()
  await page.flush()
  expect(page.root.querySelector('.paper .body')?.textContent).toBe('私人手稿')
  expect(document.querySelector('.organize-pop [role=status]')?.textContent).toContain('没有可用的整理结果')
})

it('编辑图文时不反复解析补充章节，改写后需要重新选择', async () => {
  const read = vi.spyOn(organize, 'savedSupplement')
  const file = new File(['a'], '图.png', { type: 'image/png' })
  const page = await mount(
    '旧稿\n\n### 补充文字\n\n第一段',
    true,
    { files: [{ file }], saved: [{ path: '../附件/图.png', caption: '' }] },
    undefined,
    undefined,
    '',
    '要点提炼',
    '图片',
  )
  const trigger = page.root.querySelector<HTMLButtonElement>('.organize')!
  expect(read).not.toHaveBeenCalled()
  trigger.click()
  await page.flush()
  const toggle = () => document.querySelector<HTMLInputElement>('.organize-pop [role=switch]')!
  toggle().click()
  await nextTick()
  trigger.click()
  await page.flush()
  read.mockClear()
  page.editor.commands.insertContentAt(page.editor.state.doc.content.size - 1, '，第二段')
  await page.flush()
  expect(read).not.toHaveBeenCalled()
  trigger.click()
  await page.flush()
  expect(toggle().checked).toBe(false)
  expect(document.querySelector('.extra-text')?.textContent).toContain('第二段')
})
it('重开有原帖附件的图文时，只能选原帖，不误取旧稿里的同名小节', async () => {
  const post = '下午三点从东门集合'
  const file = new File(['a'], '海报.png', { type: 'image/png' })
  const pictures = { files: [{ file }], saved: [{ path: '../附件/海报.png', caption: '' }] }
  const page = await mount(
    '旧稿\n\n### 补充文字\n\n旧稿里的猜测',
    true,
    pictures,
    undefined,
    undefined,
    '',
    '原文精修',
    '图片',
    post,
  )
  page.config.services.vision.apiKey = 'isolated-test'
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '集合信息' }
  })
  page.root.querySelector<HTMLButtonElement>('.organize')!.click()
  await page.flush()
  const opt = document.querySelector<HTMLInputElement>('.organize-pop [role=switch]')!
  expect(opt.checked).toBe(false)
  expect(document.querySelector('.extra-text')?.textContent).toBe(post)
  opt.click()
  await nextTick()
  document.querySelector<HTMLButtonElement>('.organize-pop .primary')!.click()
  await page.flush()
  expect(run.mock.calls[0][0].transcript).toBe(post)
  expect(page.editor.getText()).toBe('集合信息')
  expect(writeAttachment).not.toHaveBeenCalled()
})

it.each(['本地收藏', '要点提炼'] as const)(
  '图文 %s 不把旧摘要和收藏时的想法当成补充文字，应用后原文只保留一份',
  async (mode) => {
    const text = '夜间请用栏杆夹'
    const body =
      mode === '本地收藏' ? text : '旧稿\r\n\r\n### 补充文字\r\n\r\n' + text + '\r\n\r\n### 私人备注\r\n\r\n不发送'
    const file = new File(['a'], '原图.png', { type: 'image/png' })
    editExtra = {
      meta: {
        domain: '为人处世',
        type: '图片',
        mode,
        source: '',
        platform: '',
        author: '',
        created: '2026-10-23',
        cover: '../附件/原图.png',
      },
    }
    const page = await mount(
      body,
      true,
      { files: [{ file }], saved: [{ path: '../附件/原图.png', caption: '' }] },
      undefined,
      undefined,
      '',
      mode,
      '图片',
    ).finally(() => (editExtra = {}))
    page.config.services.vision.apiKey = 'isolated-test'
    const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
      job.draft = { ...page.job.draft!, body: '拍摄要点' }
    })
    page.root.querySelector<HTMLButtonElement>('.organize')!.click()
    await page.flush()
    const toggle = () => document.querySelector<HTMLInputElement>('.organize-pop [role=switch]')
    expect(toggle()?.checked).toBe(false)
    toggle()!.click()
    await nextTick()
    const choose = async (label: string) => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('.organize-pop .choices button'))
        .find((b) => b.textContent?.trim() === label)!
        .click()
      await nextTick()
    }
    await choose('提取内容')
    expect(toggle()).toBeNull()
    await choose('要点提炼')
    expect(toggle()?.checked).toBe(true)
    document.querySelector<HTMLButtonElement>('.organize-pop .primary')!.click()
    await page.flush()
    expect(run.mock.calls[0][0].transcript).toBe(text)
    expect(page.editor.getText().split(text)).toHaveLength(2)
    if (mode !== '本地收藏') expect(page.editor.getText()).toContain('不发送')
    expect(page.editor.getText()).not.toContain('旧稿')
    expect(saveNote).not.toHaveBeenCalled()
    Array.from(document.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === '应用整理结果')!
      .click()
    await page.flush()
    vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
    page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
    await page.flush()
    expect(saveNote).toHaveBeenCalledOnce()
    expect(vi.mocked(saveNote).mock.calls[0][4]).not.toContain('仅根据图片整理')
  },
)

it('本地笔记只发当前正文，先对照，撤销恢复手改标题，最后才更新同一篇笔记', async () => {
  const page = await mount('会议正文', true, undefined, undefined, undefined, '', '本地收藏')
  page.config.services.text.apiKey = 'isolated-test'
  await page.setTitle('手改标题')
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    expect(job.transcript).toBe('会议正文')
    job.draft = { ...page.job.draft!, title: '会议纪要', body: '整理结果' }
  })
  const click = async (label: string) => {
    const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
    if (!button) throw new Error('缺少' + label)
    button.click()
    await page.flush()
  }
  await click('AI 整理')
  expect(run).not.toHaveBeenCalled()
  await click('开始整理')
  expect(page.root.querySelector('.tab[aria-selected=true]')?.textContent).toContain('原笔记')
  expect(page.root.querySelector('.old-note')?.textContent).toContain('手改标题')
  expect(page.root.querySelector('.reading-bar')?.textContent).toContain('整理结果')
  expect(page.editor.getText()).toContain('整理结果')
  await click('应用整理结果')
  expect(saveNote).not.toHaveBeenCalled()
  expect(writeAttachment).not.toHaveBeenCalled()
  await click('撤销整理')
  expect(page.editor.getText()).toContain('会议正文')
  expect(page.root.querySelector<HTMLTextAreaElement>('textarea.title')?.value).toBe('手改标题')
  await click('AI 整理')
  await click('开始整理')
  await click('应用整理结果')
  vi.mocked(saveNote).mockResolvedValue('为人处世/会议纪要.md')
  page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await page.flush()
  expect(saveNote).toHaveBeenCalledOnce()
  const call = vi.mocked(saveNote).mock.calls[0]
  expect(call[1]).toBe('为人处世/旧标题.md')
  expect(call[4]).toContain('整理结果')
  expect(call[4]).toContain('mode: 要点提炼')
  expect(call[5]).toBe('打开时完整文件')
  expect(writeNote).not.toHaveBeenCalled()
  expect(writeAttachment).toHaveBeenCalledOnce()
  // 保存成功后仍留在编辑页时，下一次手改不能退回本地收藏。
  await page.setTitle('会议纪要（补记）')
  page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await page.flush()
  expect(vi.mocked(saveNote).mock.calls[1][4]).toContain('mode: 要点提炼')
  expect(writeAttachment).toHaveBeenCalledOnce()
})

it('恢复整理前附件时，整理后才添加的文件不会混入原笔记', async () => {
  const view = await mount('手改正文', true, undefined, undefined, undefined, '', '本地收藏')
  view.config.services.text.apiKey = 'isolated-test'
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...view.job.draft!, title: '生成的标题', body: '新稿' }
  })
  async function add(name: string) {
    const input = view.root.querySelector<HTMLInputElement>('.attachment-heading input')!
    Object.defineProperty(input, 'files', { value: [new File(['内容'], name)], configurable: true })
    input.dispatchEvent(new Event('change'))
    await view.flush()
  }
  async function click(label: string, selector = 'button') {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).find(
      (b) => b.textContent?.trim() === label,
    )
    if (!button) throw new Error('缺少' + label)
    button.click()
    await view.flush()
  }
  await add('原附件.docx')
  await click('AI 整理')
  await click('开始整理')
  await click('应用整理结果')
  await add('新附件.pdf')
  await new Promise((r) => setTimeout(r, 850))
  const [record, media] = vi.mocked(saveEditRecovery).mock.calls.at(-1)!
  const recovered = NoteRecoverySchema.parse(record)
  app.unmount()
  const reopened = await mount(
    '手改正文',
    true,
    undefined,
    recovered,
    undefined,
    '',
    '本地收藏',
    '文字',
    undefined,
    undefined,
    undefined,
    undefined,
    media,
  )
  await reopened.flush()
  expect(reopened.root.querySelector('.note-attachments')?.children.length).toBe(2)
  await click('撤销整理')
  if (document.querySelector('[role=alertdialog]')) await click('撤销整理', '[role=alertdialog] button')
  expect(reopened.editor.getText()).toBe('手改正文')
  expect(reopened.root.textContent).toContain('原附件.docx')
  expect(reopened.root.textContent).not.toContain('新附件.pdf')
})

it('重新整理保留原文中引用的本地图片、插图和附件，不复制代码里的示例', async () => {
  const page = await mount(
    '记录\n\n![插图](../附件/图.png)\n\n[计划](<../附件/安排.pdf>)\n\n`![示例](../附件/示例.png)`',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '本地收藏',
  )
  page.config.services.text.apiKey = 'isolated-test'
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '要点' }
  })
  page.root.querySelector<HTMLButtonElement>('.organize')!.click()
  await page.flush()
  document.querySelector<HTMLButtonElement>('.organize-pop .primary')!.click()
  await page.flush()
  expect(page.editor.getMarkdown()).toContain('图.png')
  expect(page.editor.getMarkdown()).toContain('安排.pdf')
  expect(page.editor.getMarkdown()).not.toContain('示例.png')
})

async function organizeClick(page: Awaited<ReturnType<typeof mount>>, label: string) {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!button) throw Error('找不到' + label)
  button.click()
  await page.flush()
}

it.each(['音频', '视频'] as const)('仅保留提取正文的%s可以再整理，保留未保存修改和私人记录', async (type) => {
  editExtra = { appNote: true }
  const page = await mount(
    '原话\n\n### 补充文字\n\n我的补充\n\n### 私人记录\n\n不发送',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    type,
  ).finally(() => (editExtra = {}))
  page.config.services.text.apiKey = 'test-only'
  page.editor.commands.insertContentAt(1, '修订的')
  await page.flush()
  const before = page.editor.getMarkdown()
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '整理结果' }
  })
  const click = (label: string) => organizeClick(page, label)
  await click('重新整理')
  expect(document.querySelector('.organize-pop')?.textContent).toContain('基于当前正文整理')
  expect(document.querySelector('.organize-pop')?.textContent).not.toContain('提取内容')
  await click('原文精修')
  await click('开始整理')
  expect(run).toHaveBeenCalledOnce()
  expect(run.mock.calls[0][0]).toMatchObject({ transcript: '修订的原话', type: '文字', steps: [{ id: 'organize' }] })
  expect(run.mock.calls[0][0].supplement).toBeUndefined()
  expect(readVideoAttachment).not.toHaveBeenCalled()
  expect(page.editor.getMarkdown().match(/我的补充/g)).toHaveLength(1)
  await click('应用整理结果')
  await click('撤销整理')
  expect(page.editor.getMarkdown()).toBe(before)
  expect(writeAttachment).not.toHaveBeenCalled()
  expect(saveNote).not.toHaveBeenCalled()
})

it.each(['音频', '视频'] as const)('保留原%s时默认按正文整理，主动重新提取才需要转写，保存沿用原时间', async (type) => {
  const path = type === '视频' ? '../附件/笔记.mp4' : '../附件/笔记.wav'
  editExtra = {
    appNote: true,
    mediaSize: 40 * 1024 ** 2,
    meta: {
      type,
      mode: '提取内容',
      domain: '为人处世',
      created: '2026-10-23',
      source: '',
      platform: '',
      author: '',
      cover: '',
      ...(type === '视频' ? { video: path } : { audio: path }),
    },
  }
  const page = await mount(
    '确认过的讲解',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    type,
    undefined,
    undefined,
    undefined,
    path,
    undefined,
    undefined,
    undefined,
    { mediaRange: { start: 4, end: 9 } },
  ).finally(() => (editExtra = {}))
  page.config.services.text.apiKey = 'test-only'
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['测试']))
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '提炼后的要点' }
  })
  const click = (label: string) => organizeClick(page, label)
  await click('重新整理')
  const menu = document.querySelector('.organize-pop')!
  expect(menu.querySelector('[aria-pressed=true]')?.textContent).toBe('要点提炼')
  expect(menu.textContent).toContain('基于当前正文整理')
  expect(menu.textContent?.includes('分析视频画面')).toBe(type === '视频')
  await click('提取内容')
  expect(menu.textContent).toContain('未配置语音转写')
  await click('要点提炼')
  expect(readVideoAttachment).not.toHaveBeenCalled()
  await click('开始整理')
  expect(run).toHaveBeenCalledOnce()
  expect(run.mock.calls[0][0]).toMatchObject({ type: '文字', transcript: '确认过的讲解' })
  expect(run.mock.calls[0][1].readVideoFrames).toBeUndefined()
  expect(readVideoAttachment).not.toHaveBeenCalled()
  await click('转写稿')
  expect(readVideoAttachment).toHaveBeenCalledOnce()
  expect(page.root.querySelector('.video-panel ' + (type === '音频' ? 'audio' : 'video'))).toBeTruthy()
  await click('应用整理结果')
  expect(writeAttachment).not.toHaveBeenCalled()
  vi.mocked(saveNote).mockResolvedValueOnce('为人处世/旧标题.md')
  vi.mocked(writeAttachment).mockResolvedValueOnce('附件/原稿.txt')
  page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await page.flush()
  const md = vi.mocked(saveNote).mock.calls[0][4]
  expect(md).toContain(path)
  expect(md).toContain('contenttomd_range: [4, 9]')
  expect(md).toContain('提炼后的要点')
  expect(md).toContain('附件/原稿.txt')
  expect(writeAttachment).toHaveBeenCalledOnce()
})

it.each(['音频', '视频'] as const)('重新提取%s后补标题失败，重试复用本次转写，放弃后不会套用原话', async (type) => {
  editExtra = { appNote: true, mediaSize: 40 * 1024 ** 2 }
  const path = type === '视频' ? '../附件/讲座.mp4' : '../附件/讲座.wav'
  const page = await mount(
    '手动确认的正文',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '提取内容',
    type,
    undefined,
    undefined,
    undefined,
    path,
  ).finally(() => (editExtra = {}))
  page.config.services.text.apiKey = 'test-only'
  page.config.services.asr.apiKey = 'test-only'
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['测试']))
  const run = vi
    .spyOn(pipeline, 'runJob')
    .mockImplementationOnce(async (job, ctx) => {
      job.transcript = '本次重新转写的原话'
      for (const step of job.steps) if (step.id !== 'organize') step.status = 'done'
      ctx.onUpdate()
      throw Error('模拟补标题失败')
    })
    .mockImplementation(async (job) => {
      job.draft = { ...page.job.draft!, body: '本次提取' }
    })
  const click = (label: string) => organizeClick(page, label)
  await click('重新整理')
  await click('提取内容')
  await click('开始整理')
  await click('开始整理')
  expect(run.mock.calls[1][0].transcript).toBe('本次重新转写的原话')
  expect(run.mock.calls[1][0].steps.find((step) => step.id === 'transcribe')?.status).toBe('done')
  await click('放弃整理')
  await click('重新整理')
  await click('开始整理')
  expect(run.mock.calls[2][0].transcript).toBe('手动确认的正文')
  await click('放弃整理')
  await click('重新整理')
  await click('提取内容')
  expect(document.querySelector('.organize-pop')?.textContent).toContain('将调用语音转写服务')
})

it('后整理按方式记住本次要求，改选时间需转写，取消后不把新稿套给原选段', async () => {
  const page = await mount(
    '私人记录',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '视频',
    '原时间的内容',
    undefined,
    undefined,
    '../附件/演讲.mp4',
    undefined,
    undefined,
    undefined,
    { timing: [{ from: 0, to: 6, start: 18, end: 20 }] },
  )
  page.config.services.text.apiKey = 'test-only'
  page.config.services.asr.apiKey = 'test-only'
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['视频']))
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job, ctx) => {
    job.transcript = '新时间的内容'
    for (const step of job.steps) step.status = 'done'
    ctx.onUpdate()
    job.draft = { ...page.job.draft!, body: '整理后的内容' }
  })
  const click = (label: string) => organizeClick(page, label)
  await click('转写稿')
  const player = page.root.querySelector<HTMLVideoElement>('.video-panel video')!
  Object.defineProperty(player, 'duration', { value: 40 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await click('属性信息')
  await click('重新整理')
  const request = () => document.querySelector<HTMLTextAreaElement>('.organize-pop textarea')!
  request().value = '只保留例子'
  request().dispatchEvent(new Event('input'))
  await click('原文精修')
  expect(request().value).toBe('')
  await click('要点提炼')
  expect(request().value).toBe('只保留例子')
  await click('选择片段')
  const video = document.querySelector<HTMLVideoElement>('.organize-pop video')!
  Object.defineProperty(video, 'duration', { value: 40 })
  video.dispatchEvent(new Event('loadedmetadata'))
  await page.flush()
  const input = document.querySelector<HTMLInputElement>('.organize-pop [aria-label="开始时间"]')!
  input.value = '10'
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new Event('blur'))
  await page.flush()
  expect(run).not.toHaveBeenCalled()
  expect(document.querySelector('.organize-pop')?.textContent).toContain('重新转写')
  await click('开始整理')
  expect(run.mock.calls[0][0]).toMatchObject({ mediaRange: { start: 10, end: 40 }, request: '只保留例子' })
  expect(run.mock.calls[0][0].steps[0].id).toBe('extract')
  expect(page.root.textContent).toContain('00:10 至 00:40')
  expect(player.currentTime).toBe(10)
  await click('放弃整理')
  expect(player.currentTime).toBe(0)
  expect(page.editor.getText()).toBe('私人记录')
  expect(writeAttachment).not.toHaveBeenCalled()
  await click('重新整理')
  expect(document.querySelector('.organize-pop')?.textContent).toContain('复用已有转写稿')
  expect(request().value).toBe('')
  run.mockImplementationOnce(async (job) => {
    job.draft = { ...page.job.draft!, body: '原范围新稿' }
  })
  await click('开始整理')
  expect(run.mock.calls[1][0].transcript).toBe('原时间的内容')
  expect(run.mock.calls[1][0].mediaRange).toBeUndefined()
})

it.each(['音频', '视频'] as const)('本地%s后整理的时间戳可回听，画面可定位，放弃清除联动', async (type) => {
  const video = type === '视频'
  const page = await mount(
    '手写',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '本地收藏',
    type,
    undefined,
    undefined,
    undefined,
    video ? '../附件/展厅.mp4' : '../附件/会议.wav',
  )
  for (const service of Object.values(page.config.services)) service.apiKey = 'test-only'
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['测试']))
  const transcript = '清点展品数量。'
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job, ctx) => {
    job.transcript = transcript
    job.chunkStarts = [0, 573 * 16000]
    job.transcriptOffsets = [0, 2]
    job.timing = [{ from: 0, to: transcript.length, start: 1, end: 3 }]
    for (const step of job.steps) step.status = 'done'
    ctx.onUpdate()
    if (video) {
      job.frameTimes = [1.112345]
      job.frameLinks = [{ frame: 1, seconds: 1.11, quote: '清点展品数量', evidence: '展品数量清单' }]
    }
    job.draft = { ...page.job.draft!, body: frameBody }
  })
  const click = (label: string) => organizeClick(page, label)
  await click('AI 整理')
  if (video) document.querySelector<HTMLInputElement>('.organize-pop [role=switch]')!.click()
  await click('开始整理')
  await click('转写稿')
  const player = page.root.querySelector<HTMLMediaElement>('.video-panel ' + (video ? 'video' : 'audio'))!
  expect(player).toBeTruthy()
  vi.spyOn(player, 'play').mockResolvedValue()
  vi.spyOn(player, 'pause').mockImplementation(() => {})
  Object.defineProperty(player, 'duration', { value: 9 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await page.flush()
  page.root.querySelector<HTMLElement>('.cue-text')!.click()
  expect(player.currentTime).toBeCloseTo(0.94)
  if (video) {
    page.root.querySelector<HTMLButtonElement>('.heading-frames')!.click()
    await page.flush()
    expect(player.currentTime).toBe(1.112345)
    expect(page.root.querySelector('.related-insert')?.textContent).toContain('插入正文')
  }
  await click('放弃整理')
  expect(page.root.querySelector('.heading-frames')).toBeNull()
  await vi.waitFor(() => expect(page.root.querySelector('.cue-time')).toBeNull())
  expect(page.editor.getText()).toBe('手写')
  await click('AI 整理')
  expect(document.querySelector('.organize-pop')?.textContent).toContain('复用已有转写稿')
  expect(run).toHaveBeenCalledTimes(1)
  if (video) {
    document.querySelector<HTMLInputElement>('.organize-pop [role=switch]')!.click()
    let starts: number[] | undefined
    run.mockImplementationOnce(async (job) => {
      starts = job.chunkStarts
      job.draft = { ...page.job.draft!, body: frameBody }
    })
    await click('开始整理')
    expect(starts).toEqual([0, 573 * 16000])
  }
})

it.each(['保存修改', '撤销整理', '放弃整理'])('转写稿播放中%s，停掉旧录音，正文播放条可直接播放', async (action) => {
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['录音']))
  vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
  const page = await mount(
    '手写',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '本地收藏',
    '音频',
    undefined,
    undefined,
    undefined,
    '../附件/会议.wav',
  )
  for (const service of Object.values(page.config.services)) service.apiKey = 'test-only'
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.transcript = '周五开会。'
    job.draft = { ...page.job.draft!, body: '整理结果' }
  })
  const click = (label: string) => organizeClick(page, label)
  await click('AI 整理')
  await click('开始整理')
  if (action !== '放弃整理') await click('应用整理结果')
  await click('转写稿')
  const old = page.root.querySelector<HTMLAudioElement>('.video-panel audio')!
  Object.defineProperty(old, 'paused', { value: false })
  // 浏览器可能等到元素已移出页面才派发 pause。
  const pause = vi.spyOn(old, 'pause').mockImplementation(() => {})
  old.dispatchEvent(new Event('play'))
  await page.flush()
  expect(page.root.querySelector('.video-panel [aria-label="暂停"]')).toBeTruthy()
  if (action === '保存修改') {
    page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
    await page.flush()
    expect(saveNote).toHaveBeenCalledOnce()
  } else await click(action)
  const current = page.root.querySelector<HTMLAudioElement>('.media-summary audio')!
  expect(current).toBeTruthy()
  expect(pause).toHaveBeenCalledOnce()
  expect(page.editor.getText()).toBe(action === '保存修改' ? '整理结果\n\n补充文字\n\n手写' : '手写')
  const play = vi.spyOn(current, 'play').mockResolvedValue()
  page.root.querySelector<HTMLButtonElement>('.recording-controls [aria-label="播放"]')!.click()
  expect(play).toHaveBeenCalledOnce()
  current.dispatchEvent(new Event('play'))
  old.dispatchEvent(new Event('pause'))
  await page.flush()
  expect(page.root.querySelector('.recording-controls [aria-label="暂停"]')).toBeTruthy()
})

it('图文后整理按可见原图应用图注和裁剪，放弃恢复，保存保留原图和手动裁剪', async () => {
  const crop = { x: 3, y: 4, w: 125, h: 150 }
  const manual = { x: 1, y: 1, w: 98, h: 100 }
  const files = [1, 2].map((n) => ({
    file: new File(['pic'], n + '.png', { type: 'image/png' }),
    crop: n === 2 ? manual : undefined,
  }))
  const saved = files.map((p, i) => ({ path: '../附件/' + p.file.name, caption: i ? '手写说明' : '', crop: p.crop }))
  const page = await mount('笔记', true, { files, saved }, undefined, undefined, '', '本地收藏', '图片')
  page.config.services.vision.apiKey = 'test'
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '新正文', image_captions: ['落日', '重复说明'] }
    for (const pic of job.images!) pic.crop = pic.autoCrop = crop
  })
  const click = (label: string) => organizeClick(page, label)
  await click('AI 整理')
  await click('开始整理')
  const alt = () => [...page.root.querySelectorAll<HTMLImageElement>('.paper [data-picture] img')].map((el) => el.alt)
  expect(alt()).toEqual(['落日', '手写说明'])
  await click('放弃整理')
  expect(alt()).toEqual(['', '手写说明'])
  expect(files[0].crop).toBeFalsy()
  expect(files[1].crop).toEqual(manual)
  expect(writeAttachment).not.toHaveBeenCalled()
  await click('AI 整理')
  await click('开始整理')
  await click('应用整理结果')
  vi.mocked(saveNote).mockResolvedValueOnce('为人处世/旧标题.md')
  page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await page.flush()
  expect(cropForSave).toHaveBeenCalledTimes(1)
  const md = vi.mocked(saveNote).mock.calls[0][4]
  expect(md).toContain('落日')
  expect(md).toContain('手写说明')
  expect(md).toContain('contenttomd-crop 3,4,125,150 [原图](<../附件/1.png>)')
})

it.each(['要点提炼', '提取内容'] as const)(
  '后整理从恢复副本保存%s，改选后旧稿只列为附件，不混入新转写',
  async (mode) => {
    vi.stubGlobal('crypto', (await vi.importActual<{ webcrypto: Crypto }>('node:crypto')).webcrypto)
    const before = {
      title: '旧标题',
      domainId: 1,
      summary: '',
      tags: [],
      keywords: [],
      body: '旧正文',
      image_captions: [],
    }
    const speech = '只用于核对的音频内容'
    const org = {
      mode,
      original: speech,
      mediaRange: { start: 2, end: 6 },
      sourceLink: '',
      before,
      applied: true,
      timing: [{ from: 0, to: speech.length, start: 2, end: 4 }],
    }
    const recovery = NoteRecoverySchema.parse({
      root: '',
      path: '为人处世/旧标题.md',
      originalText: '旧文件',
      version: 1,
      savedAt: 1,
      images: [],
      draft: { ...before, body: '确认正文' },
      organization: org,
    })
    editExtra = {
      mediaSize: 40 * 1024 ** 2,
      meta: {
        type: '音频',
        mode: '原文精修',
        domain: '为人处世',
        source: '',
        author: '',
        platform: '',
        created: '2026-10-23',
        cover: '',
        audio: '../附件/会议.wav',
        transcript: '../附件/旧原稿.txt',
        timingPath: '../附件/旧回听.json',
      },
    }
    vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['mock']))
    const page = await mount(
      '旧正文',
      true,
      undefined,
      recovery,
      undefined,
      '',
      '原文精修',
      '音频',
      '旧转写',
      undefined,
      undefined,
      '../附件/会议.wav',
    ).finally(() => (editExtra = {}))
    vi.mocked(saveNote).mockResolvedValue('为人处世/旧标题.md')
    vi.mocked(writeAttachment).mockResolvedValueOnce('附件/新原稿.txt').mockResolvedValueOnce('附件/新回听.json')
    page.save.click()
    await vi.waitFor(() => expect(saveNote).toHaveBeenCalledOnce())
    const md = vi.mocked(saveNote).mock.calls[0][4]
    expect(md).not.toContain('旧回听.json')
    expect(md).toContain('contenttomd_range: [2, 6]')
    expect(md).toContain('确认正文')
    expect(md).not.toContain(speech)
    expect(md).toContain('[旧原稿.txt](<../附件/旧原稿.txt>)')
    expect(md.match(/\.\.\/附件\/旧原稿.txt/g)).toHaveLength(1)
    if (mode === '提取内容') {
      expect(writeAttachment).not.toHaveBeenCalled()
      expect(md).not.toMatch(/^transcript:/m)
      expect(md).not.toContain('contenttomd_timing')
    } else {
      expect(writeAttachment).toHaveBeenCalledTimes(2)
      expect(md).toContain('contenttomd_timing: "../附件/新回听.json"')
      const raw = await vi.mocked(writeAttachment).mock.calls[1][3].text()
      expect(raw).not.toContain(speech)
      expect(JSON.parse(raw).cues).toEqual(org.timing)
      expect(md).toContain('transcript: "../附件/新原稿.txt"')
    }
  },
)

it.each([
  ['音频', ''],
  ['视频', '   '],
] as const)('旧稿暂不可用时按%s正文整理，另存对照并保留旧附件链接', async (type, transcript) => {
  editExtra = {
    appNote: true,
    meta: {
      type,
      mode: '提取内容',
      domain: '为人处世',
      source: '',
      author: '',
      platform: '',
      created: '2026-10-23',
      cover: '',
      transcript: '../附件/先前原稿.txt',
    },
  }
  const page = await mount('手改讲稿', true, undefined, undefined, undefined, '', '提取内容', type, transcript).finally(
    () => (editExtra = {}),
  )
  page.config.services.text.apiKey = 'test-only'
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '讲稿要点' }
  })
  vi.mocked(writeAttachment).mockResolvedValueOnce('附件/新稿.txt')
  vi.mocked(saveNote).mockResolvedValueOnce('为人处世/旧标题.md')
  await organizeClick(page, '重新整理')
  await organizeClick(page, '开始整理')
  await organizeClick(page, '应用整理结果')
  page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await page.flush()
  const md = vi.mocked(saveNote).mock.calls[0][4]
  expect(md).toContain('[先前原稿.txt](<../附件/先前原稿.txt>)')
  expect(md).toContain('transcript: "../附件/新稿.txt"')
  expect(writeAttachment).toHaveBeenCalledOnce()
  expect(await vi.mocked(writeAttachment).mock.calls[0][3].text()).toBe('手改讲稿')
  expect(removeAttachment).not.toHaveBeenCalled()
})

it('已有选段，打开视频画面再整理同范围，播放器不应丢失已加载的时长', async () => {
  const page = await mount(
    '原笔记原文',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '视频',
    undefined,
    undefined,
    undefined,
    '../附件/大会.mp4',
    undefined,
    undefined,
    undefined,
    { mediaRange: { start: 2, end: 8 } },
  )
  const click = (label: string) => organizeClick(page, label)
  page.config.services.text.apiKey = 'example'
  page.config.services.asr.apiKey = 'example'
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['视频']))
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.transcript = '今天天气很好。'
    job.timing = [{ from: 0, to: 7, start: 3, end: 6 }]
    job.draft = { ...page.job.draft!, body: '重写正文' }
  })
  await click('视频画面')
  const player = page.root.querySelector<HTMLVideoElement>('.video-panel video')!
  vi.spyOn(player, 'play').mockResolvedValue()
  vi.spyOn(player, 'pause').mockImplementation(() => {})
  Object.defineProperty(player, 'duration', { value: 9 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await page.flush()
  const url = player.src
  player.currentTime = 5
  await click('重新整理')
  await click('开始整理')
  await click('转写稿')
  expect(run).toHaveBeenCalledOnce()
  expect(page.root.querySelector('.video-panel video')).toBe(player)
  expect(player.src).toEqual(url)
  expect(player.currentTime).toBe(2)
  expect(page.root.querySelector('.cue-time')).toBeTruthy()
})
it('对已有图片笔记再次视觉收藏，不应报逐图提取失败', async () => {
  const files = [{ file: new File(['pic'], 'pic.png', { type: 'image/png' }) }]
  const saved = [{ path: '../附件/pic.png', caption: '图注' }]
  const page = await mount('笔记正文', true, { files, saved }, undefined, undefined, '', '视觉收藏', '图片')
  const click = (label: string) => organizeClick(page, label)
  page.config.services.vision.apiKey = 'example'
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '新正文', image_captions: ['新图注'], image_texts: [] }
  })
  await click('重新整理')
  await click('开始整理')
  expect(page.editor.getText()).toContain('新正文')
  expect(page.root.textContent).not.toContain('识别结果未按图片完整分开')
})
it('仅打开选段查看，开始整理前不得自动扩展已有小数秒范围', async () => {
  const page = await mount(
    '原笔记原文',
    true,
    undefined,
    undefined,
    undefined,
    '',
    '要点提炼',
    '视频',
    '原稿',
    undefined,
    undefined,
    '../附件/大会.mp4',
    undefined,
    undefined,
    undefined,
    { mediaRange: { start: 2.5, end: 8.2 } },
  )
  const click = (label: string) => organizeClick(page, label)
  page.config.services.text.apiKey = 'example'
  page.config.services.asr.apiKey = 'example'
  vi.mocked(readVideoAttachment).mockResolvedValue(new Blob(['视频']))
  const run = vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '重写正文' }
  })
  await click('重新整理')
  await click('调整片段')
  const player = document.querySelector<HTMLVideoElement>('.organize-pop video')!
  Object.defineProperty(player, 'duration', { value: 12 })
  player.dispatchEvent(new Event('loadedmetadata'))
  await page.flush()
  expect(document.querySelector('.organize-pop')?.textContent).toContain('复用已有转写稿')
  await click('开始整理')
  expect(run).toHaveBeenCalledOnce()
  expect(run.mock.calls[0][0]).toMatchObject({ transcript: '原稿', mediaRange: { start: 2.5, end: 8.2 } })
})

it('首次多图提取只有合并正文时提示核对原图', async () => {
  const files = [1, 2].map((n) => ({ file: new File(['pic'], n + '.png', { type: 'image/png' }) }))
  const saved = files.map(({ file }) => ({ path: '../附件/' + file.name, caption: '' }))
  const page = await mount('笔记正文', true, { files, saved }, undefined, undefined, '', '本地收藏', '图片')
  page.config.services.vision.apiKey = 'example'
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '两张图合并正文', image_texts: [] }
  })
  await organizeClick(page, 'AI 整理')
  await organizeClick(page, '提取内容')
  await organizeClick(page, '开始整理')
  expect(page.root.textContent).toContain('识别结果未按图片完整分开')
})
it('后整理自动补图注不能删掉原有图片缩放', async () => {
  const files = [{ file: new File(['one'], 'a.png', { type: 'image/png' }), noteImageIndex: 0, zoom: 25 }]
  const saved = parseNoteBody('<img src="../附件/a.png" alt="" style="zoom:25%;" />').images
  const page = await mount('原笔记原文', true, { files, saved }, undefined, undefined, '', '本地收藏', '图片')
  const click = (label: string) => organizeClick(page, label)
  page.config.services.vision.apiKey = 'example'
  vi.mocked(saveNote).mockResolvedValueOnce('为人处世/旧标题.md')
  vi.spyOn(pipeline, 'runJob').mockImplementation(async (job) => {
    job.draft = { ...page.job.draft!, body: '新正文', image_captions: ['花'] }
  })
  await click('AI 整理')
  await click('开始整理')
  await click('应用整理结果')
  page.root.querySelector<HTMLButtonElement>('.action-row .btn-primary')!.click()
  await page.flush()
  const md = vi.mocked(saveNote).mock.calls[0][4]
  expect(md).toContain('zoom:25%')
  expect(md).toContain('alt="花"')
})
