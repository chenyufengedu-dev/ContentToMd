<script setup lang="ts">
// 投放页：放入内容 → 处理中 / 失败 → 确认页 → 保存成功（方案第 6、11 节）。
// 图片、视频和音频可附一份文字。补充文字不替换音视频转写。
import { mediaSize } from '../core/organize'
import { retryImages } from '../shell/noteImages'
import { vPageFade } from '../components/pageFade'
import { useImageSort } from '../components/useImageSort'
import { vImportSize } from '../components/importSize'
import { MODE_ICONS } from '../components/modeIcons'
import { vPress } from '../components/pressFeedback'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import {
  type Config,
  collectionSnapshot,
  SERVICE_KINDS,
  sameConnection,
  SERVICE_LABELS,
  isServiceConfigured,
  notesRoot,
  storeLabel,
  type ServiceKind,
} from '../core/config'
import {
  type Mode,
  MODES,
  type NoteDraft,
  type Prompts,
  type SourceType,
  modeAvailable,
  preselectMode,
} from '../core/note'
import { resolvePrompts } from '../core/defaultPrompts'
import {
  COST_MISSED,
  decodeAudio,
  isFrameJob,
  type Job,
  localCollection,
  newFrameJob,
  newImageJob,
  newJob,
  newTextJob,
  runJob,
  supportsVideoFrames,
  useOriginal,
} from '../core/pipeline'
import { parseShareText, type ShareInfo } from '../core/shareText'
import {
  formatDuration,
  probeVideoSound,
  sameRange,
  validRange,
  rangeLabel,
  spanLabel,
  waveformEnvelope,
  type MediaRange,
} from '../core/audio'
import MediaRangeEditor from '../components/MediaRangeEditor.vue'
import { decodeText } from '../core/textFile'
import { audioInput as makeAudioInput } from '../shell/audioInput'
import FileTypeIcon from '../components/FileTypeIcon.vue'
import { kindOfName, type FileKind } from '../components/fileKind'
import { isScanned, LONG_TEXT_CHARS, pageRanges, readDocx, readPdf, setPdfWorker, type DocText } from '../core/docText'
import { estimateImageWait, estimateWait, REFINE_CHUNK, lengthProblem, MAX_CHARS } from '../core/longText'
import { importFailed } from '../core/importMessages'
import { localImagePaths } from '../core/importNote'
import pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { AppError, describeError, isAppError, type ErrorCode } from '../core/errors'
import { readVideoFrames, type FrameMode, type VideoFrame } from '../core/videoFrames'
import { checkImages, MAX_IMAGES, readPixels, toAiDataUrls, type Rect } from '../core/image'
import {
  appendUsage,
  clearDraft,
  destroyWindow,
  guardClose,
  requestAttention,
  httpFetch,
  listVaultTags,
  loadDraft,
  prepareImportNote,
  type readMovieAudio,
  saveDraft,
} from '../shell/tauri'
import { collectShortcut, hasPrimaryModifier, isWindows, shortcutLabel } from '../shell/platform'
import { fromDraft, toDraft, type DraftData } from '../core/draft'
import { estimateTextCost, formatYuan } from '../core/cost'
import NoticeDialog from '../components/NoticeDialog.vue'
import { toast } from '../components/useToast'
import { isTauri } from '@tauri-apps/api/core'
import ConfirmPage, { type SavedNote } from './ConfirmPage.vue'
import SavedView from '../components/SavedView.vue'
import ProcessingView from '../components/ProcessingView.vue'
import {
  ChevronDown,
  Expand,
  CircleAlert,
  Clock,
  FilePlus2,
  ImportNote,
  Link2,
  Pencil,
  TextInput,
  Upload,
  X,
} from '../components/icons'
import ImageAddButton from '../components/ImageAddButton.vue'
import CropDialog from '../components/CropDialog.vue'

const props = withDefaults(
  defineProps<{
    config: Config
    prompts: Prompts
    active?: boolean
    /** 笔记或设置也没保存，关闭软件由那一页一起问 */
    closeHandled?: boolean
  }>(),
  { active: true },
)
const emit = defineEmits<{
  goSettings: [missing?: ServiceKind[]]
  editPrompt: [Mode]
  configChanged: [Config]
  openNote: [path: string]
  collected: []
  /** 在别的页面点「查看」：回到新增页 */
  show: []
  revealForClose: []
  closeCancelled: []
}>()

type Phase = 'drop' | 'processing' | 'failed' | 'confirm' | 'saved'
const phase = ref<Phase>('drop')

// 同收藏库视图和保留原视频选项一样，只在这台设备上记住用户的选择。
const AI_CHOICE = 'collect-ai-enabled'
const SKIP_LOCAL_NOTICE = 'collect-skip-local-notice'
function preference(key: string) {
  try {
    const value = localStorage.getItem(key)
    return value === '1' ? true : value === '0' ? false : undefined
  } catch {
    return undefined
  }
}
function remember(key: string, enabled: boolean) {
  try {
    localStorage.setItem(key, enabled ? '1' : '0')
  } catch {
    // 浏览器不允许持久化时，仍保留本次会话的选择。
  }
}
const configured = computed(() => Object.values(props.config.services).some(isServiceConfigured))
const aiChoice = ref(preference(AI_CHOICE))
const aiEnabled = computed({
  get: () => aiChoice.value ?? configured.value,
  set: (value: boolean) => {
    aiChoice.value = value
    remember(AI_CHOICE, value)
  },
})
const askLocal = ref(false)
const skipLocalNotice = ref(preference(SKIP_LOCAL_NOTICE) ?? false)
const rememberLocal = ref(false)

// ---------------- 投放区 ----------------
const AUDIO = ['mp3', 'm4a', 'wav']
const VIDEO = ['mp4', 'mov']
const TEXT = ['md', 'txt']
const DOC = ['pdf', 'docx']
const MAX_DOC_BYTES = 50 * 1024 ** 2
/** 投放区底下列出的支持类型 */
const SUPPORTED: { kind: FileKind; label: string }[] = [
  { kind: 'video', label: '音视频' },
  { kind: 'image', label: '截图' },
  { kind: 'md', label: 'md / txt' },
  { kind: 'pdf', label: 'pdf' },
  { kind: 'docx', label: 'docx' },
]
const MAX_AUDIO_BYTES = 1024 ** 3
const MAX_VIDEO_BYTES = 500 * 1024 ** 2
const MAX_TEXT_BYTES = 10 * 1024 ** 2

const file = shallowRef<File | null>(null)
const fileType = ref<SourceType | null>(null)
/** 音视频的本地地址（缩略图取第一帧）和时长 */
const fileUrl = ref('')
const duration = ref<number | null>(null)
const rangePlayer = shallowRef<HTMLMediaElement>()
const rangeEditor = ref<InstanceType<typeof MediaRangeEditor>>()
const mediaRange = ref<MediaRange>()
const rangeInvalid = ref(false)
const rangePanel = ref<'closed' | 'open' | 'large'>('closed')
const rangeOpen = computed(() => rangePanel.value !== 'closed')
function mediaReady(event: Event) {
  const player = event.target as HTMLMediaElement
  if (Number.isFinite(player.duration) && player.duration > 0) duration.value = player.duration
}
function toggleRange() {
  if (rangeOpen.value && !rangeEditor.value?.commit()) return
  rangePanel.value = rangeOpen.value ? 'closed' : 'open'
}
let videoHasPicture: Promise<boolean> | undefined

/** 放入的 MD / TXT / PDF / Word：放入时就解出文字（F07、F15、F16），认不出的不加入 */
const textFile = shallowRef<
  | (DocText & {
      name: string
      type: SourceType
      encoding?: string
    })
  | null
>(null)
const PASTED_TEXT = '粘贴的正文'
const postInput = ref<HTMLTextAreaElement>()
const postTrigger = ref<HTMLButtonElement>()
const modeGroup = ref<HTMLElement>()
const mediaText = ref('')
// 仅本次同一文件、同一模式失败或取消后复用。成功后立即释放，不写入草稿。
let selectedFrames: { file: File; mode: FrameMode; range?: MediaRange; frames: VideoFrame[] } | undefined
async function framesFor(f: File, signal: AbortSignal, mode: FrameMode, range?: MediaRange) {
  if (selectedFrames?.file === f && selectedFrames.mode === mode && sameRange(selectedFrames.range, range))
    return selectedFrames.frames
  const frames = await readVideoFrames(f, signal, mode, range)
  if (!signal.aborted && file.value === f && frames.length) selectedFrames = { file: f, mode, range, frames }
  return frames
}
const postOpen = ref(false)
/** 放入的图片；url 是缩略图用的本地地址，移除时释放；region 是提取内容时的识别范围 */
const images = ref<{ file: File; url: string; region?: Rect | null }[]>([])
/** 来源框里显示的文字；粘贴分享文字后换成认出的链接（F02） */
const source = ref('')
/** 认出的分享文字：原文、平台、作者。“改回原文”时清掉 */
const share = ref<(ShareInfo & { raw: string }) | null>(null)
const requests = ref<Partial<Record<Job['mode'], string>>>({})
const REQUEST_MAX = 500
const errors = ref<string[]>([])
const mode = ref<Mode>('要点提炼')
const includeFrames = ref(false)
type VideoChoice = 'frames' | 'speech'
const videoChoice = ref<VideoChoice>()
const supportsFrames = computed(() => supportsVideoFrames(fileType.value, mode.value))
// 暂时覆盖开关，撤销时回到用户原先的选择。直接操作开关时以新选择为准。
const useFrames = computed({
  get: () => supportsFrames.value && (videoChoice.value ? videoChoice.value === 'frames' : includeFrames.value),
  set: (checked: boolean) => {
    videoChoice.value = undefined
    includeFrames.value = checked
  },
})
watch(aiEnabled, (on) => {
  if (!on) videoChoice.value = undefined
})
const manualMode = ref<Mode>()
function chooseMode(m: Mode) {
  if (m !== mode.value) {
    videoChoice.value = undefined
    includeFrames.value = false
    selectedFrames = undefined
  }
  manualMode.value = m
  mode.value = m
  importChosen.value = false
}
// 导入笔记（F38）：只对 Markdown 文件出现，放入 .md 默认选中；正文原样收进来，AI 只补标题、领域、标签等
const importChosen = ref(false)
/** 用户自己点过「导入笔记」：加图片时不替用户切换整理方式；软件自动选中的才切回 */
const importManual = ref(false)
function chooseImport() {
  importManual.value = true
  manualMode.value = undefined
  importChosen.value = true
  importImagesConfirmed.value = false
  job.value = null
}
function chooseImportMode(type: SourceType, suggested = preselectMode(type, usePost.value)) {
  const preferred = manualMode.value
  importChosen.value = type === '文字' && isMarkdown.value && !preferred
  importManual.value = false
  mode.value =
    preferred && (preferred !== '提取内容' || type === '图片' || type === '视频') && modeAvailable(preferred, type)
      ? preferred
      : suggested
}
const dragging = ref(false)
const fileInput = ref<HTMLInputElement>()

const kind = computed<SourceType | null>(() =>
  images.value.length ? '图片' : (fileType.value ?? textFile.value?.type ?? (postOpen.value ? '文字' : null)),
)
const hasMaterial = computed(() => !!file.value || images.value.length > 0)
const hasPost = computed(() =>
  file.value ? !!mediaText.value.trim() : textFile.value?.type === '文字' && !!textFile.value.text.trim(),
)
const supportsPost = computed(() => hasMaterial.value && (!aiEnabled.value || mode.value !== '提取内容'))
const postHint = computed(() => {
  if (!aiEnabled.value) return hasMaterial.value ? '输入或粘贴补充文字' : '输入或粘贴正文'
  if (images.value.length) return '粘贴帖子正文，AI 会结合图片一起整理。'
  if (fileType.value === '视频') return '粘贴帖子正文、视频简介等内容，AI 会结合这些文字一起整理。'
  if (fileType.value === '音频') return '粘贴节目简介等内容，AI 会结合这些文字一起整理。'
  return '输入或粘贴要整理的文字'
})
const usePost = computed(() => supportsPost.value && postOpen.value && hasPost.value)
function hidePost() {
  postOpen.value = false
  if (images.value.length) chooseImportMode('图片')
  void nextTick(() => {
    const target = supportsPost.value
      ? postTrigger.value
      : modeGroup.value?.querySelector<HTMLButtonElement>('.mode.on')
    target?.focus({ preventScroll: true })
  })
}
const postBody = computed({
  get: () => (file.value ? mediaText.value : (textFile.value?.text ?? '')),
  set: (text: string) => {
    postOpen.value = true
    longOk = false
    if (file.value) {
      mediaText.value = text
      return
    }
    // 图文中的 Markdown 改过后，仍要用最新正文解析属性和图片引用。
    if (textFile.value && markdownFile.value) {
      textFile.value = { ...textFile.value, text }
      preparedImport.value = undefined
      importImagesConfirmed.value = false
    } else textFile.value = text ? { name: PASTED_TEXT, type: '文字', text } : null
    job.value = null
    if (images.value.length) chooseImportMode('图片')
    else if (text.trim()) chooseImportMode('文字', defaultMode('文字', text.length))
  },
})
function openPost() {
  if (hasMaterial.value && !supportsPost.value) return
  if (!hasMaterial.value && !readingPost.value) cancelImport()
  postOpen.value = true
  if (images.value.length) chooseImportMode('图片')
  else if (!file.value) chooseImportMode('文字', defaultMode('文字', postBody.value.length))
  void nextTick(() => postInput.value?.focus({ preventScroll: true }))
}

function closeEmptyPost() {
  if (hasPost.value) return
  postOpen.value = false
  textFile.value = null
  if (!images.value.length) resetModeChoice()
  void nextTick(() => postTrigger.value?.focus({ preventScroll: true }))
}
const hasContent = computed(() => (kind.value === '文字' ? hasPost.value : !!kind.value))

// 文件读取和文档解析不能中途停止，用同一取消信号丢弃被替换、移除或卸载后的结果。
let importController: AbortController | null = null
const readingPost = ref(false)
const postQueue: File[] = []
function cancelImport() {
  importController?.abort()
  importController = null
  postQueue.length = 0
  readingPost.value = false
}

const isHeic = (f: File) => /\.hei[cf]$/i.test(f.name)
function accept(chosen: File[]) {
  if (!chosen.length || (starting.value && !importChosen.value)) return
  // Windows 不认识 HEIC，给的文件类型是空的；补上类型才会按图片处理
  const files = chosen.map((f) =>
    isHeic(f) && !f.type ? new File([f], f.name, { type: 'image/heic', lastModified: f.lastModified }) : f,
  )
  if (pendingDraft.value && waitingForMedia.value) {
    const old = pendingDraft.value.data.job
    const f = files[0]
    const identity = old.mediaIdentity
    if (
      files.length !== 1 ||
      f.name !== old.fileName ||
      (identity && (identity.size !== f.size || identity.lastModified !== f.lastModified))
    ) {
      errors.value = [`文件与草稿不匹配，请重新导入「${old.fileName}」。`]
      return
    }
    void resumeDraft(f)
    return
  }
  if (!readingPost.value) errors.value = []
  const media = files.filter((f) => !f.type.startsWith('image/'))
  const pics = files.filter((f) => f.type.startsWith('image/'))
  const withPictures = pics.length > 0 || images.value.length > 0 || readingPost.value
  const article = withPictures && media.length === 1 && TEXT.includes(extension(media[0])) ? media[0] : undefined
  if (media.length && !article) {
    const ext = extension(media[0])
    const addingMedia = !file.value && (VIDEO.includes(ext) || AUDIO.includes(ext))
    if (file.value && hasPost.value) {
      errors.value.push('请先移除当前文件，再添加其他文件。')
      return
    }
    if (!withPictures && postOpen.value && hasPost.value && (!addingMedia || media.length > 1)) {
      errors.value.push('文字可以搭配图片、一段视频或一段音频。')
      return
    }
    if (withPictures || media.length > 1) {
      errors.value.push('图片可以搭配一份 MD 或 TXT 正文。其他文件请单独导入。')
      return
    }
    cancelImport()
    errors.value = []
    importController = new AbortController()
    acceptFile(media[0], importController.signal)
    return
  }
  // 自动选中的导入笔记，图片读出来后由 chooseImportMode 切回；正在开始或等确认时不动
  const importLocked =
    importChosen.value && ((aiEnabled.value && importManual.value) || starting.value || askImportImages.value)
  if (file.value || textFile.value?.type === '文档' || importLocked) {
    errors.value.push('已有文件，请先移除再添加图片。')
    return
  }
  if (!readingPost.value) {
    cancelImport()
    importController = new AbortController()
  }
  if (article) postQueue.push(article)
  postQueue.push(...pics)
  if (!readingPost.value && importController) void acceptPost(importController.signal)
}

// 正文文件和图片按批次排队，后一批不能打断前面尚未解码的图片。
async function acceptPost(signal: AbortSignal) {
  readingPost.value = true
  while (true) {
    const file = postQueue.shift()
    if (!file) break
    if (!file.type.startsWith('image/')) {
      if (hasPost.value) errors.value.push(importFailed(file.name, '已有正文，请先清空正文再导入。'))
      else await acceptText(file, signal)
      if (signal.aborted) return
      continue
    }
    const { rejected } = checkImages(images.value.length, [file])
    if (rejected.length) {
      errors.value.push(importFailed(file.name, rejected[0].reason))
    } else {
      try {
        const bitmap = await createImageBitmap(file)
        bitmap.close()
        if (signal.aborted) return
        if (!images.value.length && hasPost.value) postOpen.value = true
        images.value.push({ file, url: URL.createObjectURL(file) })
        job.value = null
        chooseImportMode('图片')
      } catch {
        if (signal.aborted) return
        errors.value.push(
          importFailed(
            file.name,
            isHeic(file) ? '无法读取 HEIC 照片，请转为 JPG 后导入。' : '图片无法读取。如果来自压缩包，请先解压再导入。',
          ),
        )
      }
    }
  }
  readingPost.value = false
}

function extension(f: File) {
  return f.name.split('.').pop()?.toLowerCase() ?? ''
}

function acceptFile(f: File, signal: AbortSignal) {
  const ext = extension(f)
  if (TEXT.includes(ext)) {
    void acceptText(f, signal)
    return
  }
  if (DOC.includes(ext)) {
    void acceptDoc(f, ext, signal)
    return
  }
  const type: SourceType | null = VIDEO.includes(ext) ? '视频' : AUDIO.includes(ext) ? '音频' : null
  if (!type) {
    errors.value.push(
      `不支持 .${ext || '（无扩展名）'} 文件。目前支持：图片、mp3 / m4a / wav、mp4 / mov、md / txt、pdf / docx。`,
    )
    return
  }
  if (f.size > (type === '视频' ? MAX_VIDEO_BYTES : MAX_AUDIO_BYTES)) {
    errors.value.push(
      importFailed(
        f.name,
        type === '视频' ? '视频超过 500 MB，请截取需要整理的片段后再导入。' : '文件超过 1GB，请压缩或截取后导入。',
      ),
    )
    return
  }
  const text = !file.value && postOpen.value ? postBody.value : ''
  clearFile()
  mediaText.value = text
  postOpen.value = !!text
  file.value = f
  fileType.value = type
  fileUrl.value = URL.createObjectURL(f)
  duration.value = null
  chooseImportMode(type)
  probeMedia(f, type, signal)
}

/** 放入音视频时先让浏览器内核试着读一下：读不出来的格式（比如部分 H.265 视频）现在就说，不等到“提取声音”那一步才报错 */
function probeMedia(f: File, type: SourceType, signal: AbortSignal) {
  const el = document.createElement(type === '视频' ? 'video' : 'audio')
  el.preload = 'metadata'
  el.addEventListener(
    'loadedmetadata',
    () => {
      if (file.value === f && Number.isFinite(el.duration) && el.duration > 0) duration.value = el.duration
    },
    { once: true },
  )
  if (type === '视频') {
    videoHasPicture = new Promise((resolve) => {
      const finish = (readable: boolean) => {
        clearTimeout(timer)
        resolve(readable)
      }
      const timer = window.setTimeout(() => finish(false), 3000)
      el.addEventListener('loadedmetadata', () => finish((el as HTMLVideoElement).videoWidth > 0), { once: true })
      el.addEventListener('error', () => finish(false), { once: true })
    })
  }
  el.onerror = () => {
    if (signal.aborted || file.value !== f || phase.value !== 'drop' || job.value) return // 用户已经移除或换了别的文件
    removeFile(true)
    errors.value.push(
      importFailed(f.name, type === '视频' ? '视频无法读取，请转为 MP4 后导入。' : '音频无法读取，请转为 MP3 后导入。'),
    )
  }
  el.src = fileUrl.value
}

/** MD / TXT：认不出编码或是空文件时不加入（方案第 8 节） */
async function acceptText(f: File, signal: AbortSignal) {
  if (f.size > MAX_TEXT_BYTES) {
    errors.value.push(importFailed(f.name, '文字文件超过 10MB，请拆分后导入。'))
    return
  }
  let buf: ArrayBuffer
  try {
    buf = await f.arrayBuffer()
  } catch {
    if (!signal.aborted) errors.value.push(importFailed(f.name, '文件读取失败，可能已损坏。'))
    return
  }
  if (signal.aborted) return
  const decoded = decodeText(buf)
  if (!decoded) {
    errors.value.push(importFailed(f.name, '文件编码无法识别，请另存为 UTF-8 后导入。'))
    return
  }
  if (!decoded.text.trim()) {
    errors.value.push(importFailed(f.name, '文件无有效内容或已损坏，请检查后重新导入。'))
    return
  }
  if (tooLongToAccept(f.name, decoded.text)) return
  // 读取期间用户可能已在页面上粘贴了另一份正文。
  if (readingPost.value && hasPost.value) {
    errors.value.push(importFailed(f.name, '已保留刚粘贴的正文。'))
    return
  }
  clearFile()
  textFile.value = { name: f.name, text: decoded.text, type: '文字', encoding: decoded.encoding }
  if (images.value.length) {
    postOpen.value = true
    chooseImportMode('图片')
  } else chooseImportMode('文字', defaultMode('文字', decoded.text.length))
}

/** 超过要点提炼的上限（8 万字）的内容哪种方式都装不下，不加入 */
function tooLongToAccept(name: string, text: string): boolean {
  const problem = lengthProblem('要点提炼', text.length)
  if (problem) errors.value.push(importFailed(name, problem))
  return !!problem
}

/** 预选整理方式；文字超过原文精修的上限（2 万字）时改选要点提炼 */
const defaultMode = (type: SourceType, chars: number): Mode =>
  chars > MAX_CHARS.原文精修 ? '要点提炼' : preselectMode(type)

/** PDF / Word：只取文字（F15、F16）；扫描版、有密码、读不出的不加入（方案 US7） */
async function acceptDoc(f: File, ext: string, signal: AbortSignal) {
  if (f.size > MAX_DOC_BYTES) {
    errors.value.push(importFailed(f.name, '文档超过 50MB，请拆分后导入。'))
    return
  }
  try {
    setPdfWorker(pdfWorker)
    const buf = await f.arrayBuffer()
    if (signal.aborted) return
    const doc = await (ext === 'pdf' ? readPdf(buf) : readDocx(buf))
    if (signal.aborted) return
    if (ext === 'pdf' && isScanned(doc)) {
      errors.value.push(importFailed(f.name, 'PDF中没有可读取的文字，可能是扫描件。可改用截图导入。'))
      return
    }
    if (!doc.text.trim()) {
      errors.value.push(importFailed(f.name, '文件无有效内容或已损坏，请检查后重新导入。'))
      return
    }
    if (tooLongToAccept(f.name, doc.text)) return
    clearFile()
    textFile.value = { name: f.name, ...doc, type: '文档' }
    chooseImportMode('文档', defaultMode('文档', doc.text.length))
  } catch (e) {
    if (signal.aborted) return
    const locked = e instanceof Error && e.name === 'PasswordException'
    errors.value.push(
      locked
        ? importFailed(f.name, '文件已加密，请解除密码后导入。')
        : importFailed(f.name, '文件读取失败，可能已损坏。'),
    )
  }
}

/** 来源框粘贴：是分享文字就换成链接，平台、作者显示在下面（F02）。只在本地拆文字，不联网 */
function onSourcePaste(e: ClipboardEvent) {
  const raw = e.clipboardData?.getData('text') ?? ''
  const info = parseShareText(raw)
  if (!info || raw.trim() === info.url) return
  e.preventDefault()
  source.value = info.url
  share.value = { ...info, raw: raw.trim() }
}
function restoreShareText() {
  if (!share.value) return
  source.value = share.value.raw
  share.value = null
}
/** 手动改了链接，认出的平台、作者就不再算数 */
function onSourceInput() {
  if (share.value && source.value.trim() !== share.value.url) share.value = null
}

function onDrop(e: DragEvent) {
  dragging.value = false
  if (askLocal.value || askImportImages.value || askLong.value) return
  const files = [...(e.dataTransfer?.files ?? [])]
  if (files.length && startNext()) accept(files)
}

/** 停在「已保存」时直接放入新内容：开始下一条。还有图片没存好时先不动，免得丢掉补存的机会 */
function startNext() {
  if (phase.value === 'drop') return true
  if (phase.value !== 'saved' || retrying.value) return false
  if (job.value?.partial) {
    toast('还有图片没有保存，请先补存。', { kind: 'error' })
    return false
  }
  clearContent()
  phase.value = 'drop'
  return true
}

const { sorting, startSort, afterDrag } = useImageSort(moveImage)
function moveImage(from: number, to: number, button?: EventTarget | null) {
  const list = images.value
  if (starting.value || from === to || !list[from] || !list[to]) return
  list.splice(to, 0, ...list.splice(from, 1))
  job.value = null
  if (button instanceof HTMLElement) void nextTick(() => button.focus({ preventScroll: true }))
}
function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  accept([...(input.files ?? [])])
  input.value = ''
}
/** 粘贴截图；剪贴板里的图片没有像样的文件名，按顺序起名 */
function onPaste(e: ClipboardEvent) {
  if (
    e.defaultPrevented ||
    !props.active ||
    !['drop', 'saved'].includes(phase.value) ||
    starting.value ||
    regionEditing.value !== null ||
    askLong.value ||
    askLocal.value ||
    askClose.value ||
    askImportImages.value
  )
    return
  const target = e.target
  const files = [...(e.clipboardData?.files ?? [])]
  if (
    target instanceof Element &&
    target.closest('input:not([type=checkbox]), textarea, [contenteditable=true]') &&
    !(target === postInput.value && files.some((f) => f.type.startsWith('image/')))
  )
    return
  if (!files.length) {
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (
      !text.trim() ||
      pendingDraft.value ||
      (hasMaterial.value && !supportsPost.value) ||
      textFile.value?.type === '文档' ||
      importChosen.value
    )
      return
    e.preventDefault()
    if (!startNext()) return
    if (hasPost.value) {
      toast(hasMaterial.value ? '已有补充文字，请在输入框内粘贴。' : '已有正文，请在正文框内粘贴。')
      openPost()
      return
    }
    if (!readingPost.value && !file.value) cancelImport()
    postBody.value = text
    return
  }
  e.preventDefault()
  if (!startNext()) return
  accept(
    files.map((f, i) =>
      f.type.startsWith('image/')
        ? new File([f], `粘贴的图片-${images.value.length + i + 1}.${f.type.split('/')[1] || 'png'}`, {
            type: f.type,
          })
        : f,
    ),
  )
}

function removeImage(i: number) {
  URL.revokeObjectURL(images.value[i].url)
  const rail = document.activeElement?.closest('.thumbs')
  images.value.splice(i, 1)
  if (rail && images.value.length) {
    const next = Math.min(i, images.value.length - 1)
    void nextTick(() => rail.querySelectorAll<HTMLButtonElement>('.thumb-region')[next]?.focus({ preventScroll: true }))
  }
  job.value = null
  if (!images.value.length) {
    if (hasPost.value) {
      postOpen.value = textFile.value?.name === PASTED_TEXT
      chooseImportMode('文字', defaultMode('文字', postBody.value.length))
    } else closeEmptyPost()
  }
}

function resetModeChoice() {
  manualMode.value = undefined
  mode.value = '要点提炼'
  importChosen.value = false
}

// 提取内容：每张图可以用现有裁剪浮层框一个矩形，只当作发给看图服务的识别范围
const regionEditing = ref<number | null>(null)
function onRegionDone(regions: (Rect | null)[]) {
  regions.forEach((region, i) => (images.value[i].region = region))
  regionEditing.value = null
  job.value = null
}
function removeFile(keepDraftFile = false) {
  const text = mediaText.value
  clearContent(keepDraftFile)
  if (text.trim()) postBody.value = text
}
function clearFile() {
  mediaRange.value = undefined
  rangePanel.value = 'closed'
  rangeInvalid.value = false
  selectedFrames = undefined
  videoChoice.value = undefined
  mediaText.value = ''
  includeFrames.value = false
  if (fileUrl.value) URL.revokeObjectURL(fileUrl.value)
  fileUrl.value = ''
  file.value = null
  fileType.value = null
  textFile.value = null
  postOpen.value = false
  duration.value = null
  job.value = null
  longOk = false
  preparedImport.value = undefined
  importImagesConfirmed.value = false
  askImportImages.value = false
  importChosen.value = false
}
/** keepDraftFile：从草稿恢复前清空界面时，不能把草稿也删了 */
function clearContent(keepDraftFile = false) {
  cancelImport()
  clearFile()
  images.value.forEach((x) => URL.revokeObjectURL(x.url))
  images.value = []
  source.value = ''
  share.value = null
  requests.value = {}
  errors.value = []
  if (!keepDraftFile) {
    resetModeChoice()
    if (!pendingDraft.value && !loadingDraft.value && !draftReadError.value) dropDraft()
  }
}

// 草稿（F10）：任务开始、每一步做完、停下来时存；保存成功、放弃、移除内容时删。存不了不打断处理
const confirmPage = ref<InstanceType<typeof ConfirmPage>>()
let lastWrite = Promise.resolve(true)
function keepDraft(withFiles = false) {
  if (!job.value) return
  lastWrite = saveDraft(job.value, withFiles).then(
    () => true,
    () => {
      toast('草稿未能保存，请检查磁盘空间和写入权限。', { kind: 'error' })
      return false
    },
  )
}
const dropDraft = () =>
  void clearDraft().catch(() => toast('未能清除草稿，下次打开时可能仍会看到它。', { kind: 'error' }))
const closing = ref(false)
/** 关闭前存好草稿、放掉正在转换的视频；返回 false 表示现在不能关 */
async function prepareClose() {
  if (closing.value) return false
  closing.value = true
  try {
    if (confirmPage.value?.saving || retrying.value) {
      toast('笔记正在保存，请稍后再关闭。')
      return false
    }
    if (job.value && (phase.value !== 'saved' || job.value.partial)) {
      if (phase.value === 'processing') keepDraft()
      confirmPage.value?.flushDraft()
      if (!(await lastWrite)) {
        keepDraft()
        if (!(await lastWrite)) return false
      }
    }
    // 窗口提前销毁会使系统转码来不及释放临时文件。
    if (isWindows && movieRead) {
      cancel()
      await movieRead.catch(() => {})
    }
    return true
  } finally {
    closing.value = false
  }
}
async function finishClose() {
  if (closing.value) return
  const ready = await prepareClose()
  // 恢复之前的页面，让它的未保存提示可见。
  cancelClose()
  if (!ready) return
  await nextTick()
  await destroyWindow()
}

function modeHelp(m: Mode) {
  if (kind.value === '图片') {
    if (usePost.value)
      return {
        要点提炼: '合并正文和配图里的要点，保留关键数据和例外。',
        原文精修: '保留正文的原话和顺序，补上配图中独有的信息。',
        视觉收藏: '以画面为主，用正文核对名称和背景。',
        提取内容: '只提取图片里的文字，不发送正文。',
      }[m]
    return {
      要点提炼: '把图里的观点、步骤和关键数据整理成要点。',
      原文精修:
        images.value.length > 1
          ? '接好跨图的句子，去掉截图重叠的文字，保留原话。'
          : '保留图中原话，补标点、分段，整理成文章。',
      视觉收藏: '保留图片，记录配色、布局等画面细节。',
      提取内容: '逐张提取图中文字，保留原有段落，方便对照原图。',
    }[m]
  }
  const video = kind.value === '视频'
  switch (m) {
    case '视觉收藏':
      return video
        ? '手动截取喜欢的画面。开启画面分析后，AI 也会参考视频截图。'
        : '保留图片，描述画面细节，方便以后查找。'
    case '提取内容':
      return video || kind.value === '音频' ? '把语音转成文字并分段，不做总结。' : '保留原文，不写摘要。'
    case '原文精修':
      if (file.value && usePost.value) return '精修语音转写，用补充文字核对名称，并在文末单独保留补充文字。'
      return (video ? '只处理语音。' : '') + '按原有顺序去掉重复、补标点，保留原话和例子。'
    default:
      return '提炼结论和具体做法，保留关键条件和例外。' + (video ? '可结合视频画面补充细节。' : '')
  }
}
const markdownFile = computed(() => !!textFile.value && /\.(md|markdown)$/i.test(textFile.value.name))
const isMarkdown = computed(() => !images.value.length && markdownFile.value)
/** 导入笔记时正文里引用的本机图片：点「开始处理」时提示这些本地图片不会一并导入 */
const preparedImport = shallowRef<{
  file: NonNullable<typeof textFile.value>
  local: boolean
  note: Awaited<ReturnType<typeof prepareImportNote>>
  localImages: number
}>()
const askImportImages = ref(false)
const importImagesConfirmed = ref(false)

function confirmImportWithoutImages() {
  askImportImages.value = false
  importImagesConfirmed.value = true
  void start(true)
}

function continueLocal() {
  askLocal.value = false
  if (aiEnabled.value) return
  if (rememberLocal.value) {
    skipLocalNotice.value = true
    remember(SKIP_LOCAL_NOTICE, true)
  }
  void start(true)
}
function configureFromNotice() {
  askLocal.value = false
  emit('goSettings', missingServices.value)
}

const modeLabel = computed(() => (importChosen.value ? '导入笔记' : mode.value))
// 切换整理方式时保留各自的输入，避免把摘要要求带到原文或提取任务。
const request = computed({
  get: () => requests.value[modeLabel.value] ?? '',
  set: (value: string) => {
    requests.value[modeLabel.value] = value
  },
})
const transcriptOnly = computed(() => modeLabel.value === '提取内容' && kind.value !== '图片')
const requestHint = computed(() => {
  switch (modeLabel.value) {
    case '导入笔记':
      return isServiceConfigured(props.config.services.text) ? '保留笔记正文。例如：用项目名称作为标签' : ''
    case '提取内容':
      if (!transcriptOnly.value) return '例如：只提取表格中的文字，保留换行'
      return isServiceConfigured(props.config.services.text) ? '保留完整转写。例如：按话题分段' : ''
    case '原文精修':
      if (kind.value === '图片' || kind.value === '文字') return '例如：保留原来的小标题和段落'
      return '例如：保留说话语气，按话题分段'
    case '视觉收藏':
      return kind.value === '视频' && !useFrames.value
        ? usePost.value
          ? '例如：结合简介整理讲解中的具体步骤'
          : '仅整理语音。例如：保留讲解中的具体步骤'
        : '例如：重点描述画面中值得借鉴的细节'
    default:
      return '例如：重点整理可借鉴的方法，或用三句话总结'
  }
})
const visibleModes = computed(() =>
  MODES.filter((m) =>
    m === '提取内容' ? kind.value === '图片' || kind.value === '视频' : !kind.value || modeAvailable(m, kind.value),
  ),
)
const modeSummary = computed(() => {
  const multiple = images.value.length > 1
  switch (modeLabel.value) {
    case '导入笔记':
      return '保留笔记正文'
    case '提取内容':
      if (transcriptOnly.value) return '语音转文字'
      return multiple ? '逐张提取文字' : '提取图中文字'
    case '视觉收藏':
      if (fileType.value === '视频') return useFrames.value ? '分析关键画面' : '手动收藏截图'
      return '记录画面细节'
    case '原文精修':
      if (file.value) return '整理成讲稿'
      if (images.value.length && !usePost.value) return multiple ? '连成一篇文章' : '整理图中文字'
      return '保留原文表达'
    case '要点提炼':
      return images.value.length && usePost.value ? '合并图文要点' : '提炼关键信息'
    default:
      return modeLabel.value satisfies never
  }
})
const postLabel = computed(() => {
  if (!hasMaterial.value) return '正文'
  if (images.value.length) return '原帖文字'
  return fileType.value === '视频' ? '视频简介或原帖文字' : '节目简介或原帖文字'
})

/** 文件那一行的灰字：时长、大小，或者字数、编码（各占一格，用间距隔开，不用圆点） */
const itemInfo = computed(() =>
  textFile.value
    ? [
        `${textFile.value.text.length.toLocaleString()} 字`,
        textFile.value.pages && `${textFile.value.pages} 页`,
        textFile.value.encoding && `${textFile.value.encoding} 编码`,
      ].filter((x): x is string => !!x)
    : [
        duration.value ? formatDuration(Math.ceil(duration.value)) : '',
        file.value ? mediaSize(file.value.size) : '',
      ].filter(Boolean),
)

const job = ref<Job | null>(null)
// 调整范围时先保留上一次已付费的结果，直到真正开始处理新的选段。
const matchingJob = computed(() => (sameRange(job.value?.mediaRange, mediaRange.value) ? job.value : null))
const transcribed = computed(
  () => !!file.value && matchingJob.value?.steps.some((s) => s.id === 'transcribe' && s.status === 'done'),
)
const hasTranscriptProgress = computed(
  () => transcribed.value || (!!file.value && !!matchingJob.value?.transcribedChunks?.length),
)

// 开始前检查需要的服务（方案第 8 节“没有配置所需服务”）
const soundFile = shallowRef<File>()
let soundCheck: Promise<void> | undefined
const visualVideo = computed(() => kind.value === '视频' && mode.value === '视觉收藏')
const needsProbe = computed(() => {
  // 预检只读视频开头。选段以本地解码后的实际声音为准，不用片头推断。
  if (
    mediaRange.value ||
    !aiEnabled.value ||
    videoChoice.value === 'frames' ||
    !props.active ||
    phase.value !== 'drop' ||
    transcribed.value ||
    (!visualVideo.value && !useFrames.value)
  )
    return false
  return (
    !isServiceConfigured(props.config.services.asr) ||
    (!useFrames.value && !isServiceConfigured(props.config.services.text))
  )
})
watch(
  file,
  () => {
    soundFile.value = undefined
  },
  { flush: 'sync' },
)
watch([needsProbe, file, matchingJob], ([needed, current], _, cleanup) => {
  if (!needed || !current || soundFile.value === current || !fileUrl.value || matchingJob.value?.wavChunks) return
  const controller = new AbortController()
  cleanup(() => {
    controller.abort()
    soundCheck = undefined
  })
  soundCheck = probeVideoSound(fileUrl.value, controller.signal).then((found) => {
    if (found && !controller.signal.aborted && current === file.value) soundFile.value = current
  })
})
const requiredServices = computed<ServiceKind[]>(() => {
  if (videoChoice.value === 'frames') return ['vision']
  if (useFrames.value || visualVideo.value) {
    const required: ServiceKind[] = useFrames.value ? ['vision'] : []
    const audible =
      matchingJob.value?.wavChunks?.length ?? (!mediaRange.value && file.value && soundFile.value === file.value)
    if (!transcribed.value && audible) required.push('asr')
    if (!useFrames.value && (transcribed.value ? job.value?.transcript : audible)) required.push('text')
    return required
  }
  if (transcribed.value) return mode.value === '提取内容' ? [] : ['text']
  if ((kind.value === '视频' || kind.value === '音频') && mode.value === '提取内容') return ['asr']
  if (kind.value === '图片') return ['vision']
  if (kind.value === '文字' || kind.value === '文档') return ['text']
  return ['asr', 'text']
})
const missingServices = computed(() =>
  requiredServices.value.filter((k) => !isServiceConfigured(props.config.services[k])),
)
const missingService = computed(() => (aiEnabled.value ? (missingServices.value[0] ?? null) : null))
const alternative = computed<VideoChoice | undefined>(() => {
  if (!file.value || !supportsFrames.value || videoChoice.value) return undefined
  const { asr, text, vision } = props.config.services
  // 不能丢掉已付费的转写段。只在完全没有转写进度时允许改成仅画面。
  if (missingService.value === 'asr' && isServiceConfigured(vision) && !hasTranscriptProgress.value) return 'frames'
  if (
    missingService.value === 'vision' &&
    isServiceConfigured(text) &&
    (transcribed.value ? !!job.value?.transcript : isServiceConfigured(asr))
  )
    return 'speech'
  return undefined
})
const serviceHint = computed(() => {
  const missing = missingService.value
  if (missing === 'asr') return '未配置语音转写，无法生成转写稿。'
  if (missing === 'vision' && kind.value === '视频') return '未配置看图理解，无法分析视频画面。'
  if (missing) return '尚未配置' + SERVICE_LABELS[missing] + '服务，请先完成配置。'
  if (videoChoice.value === 'frames')
    return usePost.value ? '分析画面和补充文字，不转写语音。' : '仅分析画面，不转写语音。'
  if (videoChoice.value === 'speech')
    return usePost.value ? '整理语音和补充文字，不分析画面。' : '仅按语音整理，不分析画面。'
  return ''
})
watch(aiEnabled, (on) => {
  if (!on) {
    if (rangePlayer.value && !rangePlayer.value.paused) rangePlayer.value.pause()
    rangePanel.value = 'closed'
    rangeInvalid.value = false
  }
})
const localHint = computed(() => {
  if (aiEnabled.value || !hasContent.value) return ''
  if (file.value) return `将完整${kind.value}保存到收藏库附件中，占用 ${itemInfo.value.at(-1)}。暂不转写。`
  if (images.value.length) return `将 ${images.value.length} 张原图存入同一篇笔记，稍后可用 AI 整理。`
  return kind.value === '文档' ? '只保存提取出的文字，稍后可用 AI 整理。' : '保留原文，稍后可用 AI 整理。'
})

// ---------------- 处理 ----------------
const error = ref<{ code?: ErrorCode; message: string; detail?: string } | null>(null)
const tagSource = ref({ root: '', tags: [] as string[] })
const existingTags = computed(() => (tagSource.value.root === notesRoot(props.config) ? tagSource.value.tags : []))
async function refreshTags() {
  const root = notesRoot(props.config)
  const tags = await listVaultTags(root).catch(() => [])
  if (root === notesRoot(props.config)) tagSource.value = { root, tags }
}
let abort: AbortController | null = null
let movieRead: ReturnType<typeof readMovieAudio> | undefined
const now = ref(Date.now())
let ticker: number | undefined

const summary = computed(() => {
  if (images.value.length)
    return {
      name: `${images.value.length} 张图片`,
      info: textLength.value ? [`${textLength.value.toLocaleString()} 字`, modeLabel.value] : [modeLabel.value],
    }
  if (textFile.value)
    return { name: textFile.value.name, info: [`${textFile.value.text.length.toLocaleString()} 字`, modeLabel.value] }
  if (file.value)
    return {
      name: file.value.name,
      info: [`${(file.value.size / 1048576).toFixed(1)} MB`, fileType.value ?? '', modeLabel.value].filter(Boolean),
    }
  // 从草稿接着处理的音视频：已经转写完，原文件不在了
  if (job.value) return { name: job.value.fileName, info: [job.value.type, job.value.mode] }
  return null
})

const textLength = computed(() => (hasMaterial.value && !usePost.value ? 0 : postBody.value.length))
const lengthNotice = computed(() =>
  lengthProblem(!aiEnabled.value || importChosen.value ? '提取内容' : mode.value, textLength.value),
)

/** 内容比较长时的等待时间提示（不挡着开始） */
const waitNotice = computed(() => {
  if (!aiEnabled.value || importChosen.value || missingService.value) return null
  return images.value.length ? estimateImageWait(images.value.length) : estimateWait(mode.value, textLength.value)
})
/** 设置里填过价格才估得出来 */
const longCost = computed(() => {
  const rewrite = mode.value === '原文精修'
  const chunks = rewrite ? Math.ceil(textLength.value / REFINE_CHUNK) : 1
  return estimateTextCost(props.config.services.text.price, textLength.value, chunks, rewrite)
})

/** 文字超过 8000 字时先问一句（方案 US7），确认过就不再问 */
const askLong = ref(false)
let longOk = false
const starting = ref(false)
// 两种入口共用同一次 Markdown 解析和缺图检查。切换文件或方式后丢弃旧结果。
async function prepareMarkdown(current: NonNullable<typeof textFile.value>, local: boolean) {
  starting.value = true
  const stale = () =>
    textFile.value !== current ||
    local === aiEnabled.value ||
    (!local && !importChosen.value) ||
    phase.value !== 'drop' ||
    disposed
  try {
    if (preparedImport.value?.file !== current || preparedImport.value.local !== local) {
      const note = await prepareImportNote(current.name, current.text, local)
      if (stale()) return
      preparedImport.value = { file: current, local, note, localImages: localImagePaths(note.body).length }
    }
    const { note, localImages } = preparedImport.value
    if (localImages && !importImagesConfirmed.value) {
      askImportImages.value = true
      return
    }
    if (!source.value.trim() && note.source) source.value = note.source
    return note
  } catch (e) {
    if (!stale()) errors.value.push(importFailed(current.name, typeof e === 'string' ? e : describeError(e).message))
  } finally {
    starting.value = false
  }
}

function hiddenPost() {
  return !usePost.value && (postOpen.value || hasPost.value)
    ? { text: postBody.value, enabled: postOpen.value }
    : undefined
}

function confirmLocal(note?: Awaited<ReturnType<typeof prepareImportNote>>) {
  const type = kind.value
  if (aiEnabled.value || !type) return
  const input = textFile.value
  const pictures = images.value.length ? images.value.map((x) => x.file) : undefined
  const local = localCollection({
    type,
    fileName: file.value?.name ?? pictures?.[0].name ?? input?.name ?? PASTED_TEXT,
    text:
      hasMaterial.value && !usePost.value
        ? ''
        : (note?.body ?? (file.value ? mediaText.value : undefined) ?? input?.text ?? ''),
    pictures,
    imported: note?.facts,
  })
  if (hasMaterial.value) local.postDraft = hiddenPost()
  // Markdown 解析会拆出标题和属性。返回修改时仍应拿到导入时的原文件内容。
  if (input && markdownFile.value) local.postDraft = { text: input.text, enabled: postOpen.value, name: input.name }
  if (file.value) {
    local.mediaIdentity = { size: file.value.size, lastModified: file.value.lastModified }
    local.duration = duration.value ?? undefined
    local.supplement = usePost.value ? mediaText.value : undefined
  }
  local.source = source.value.trim()
  local.platform = share.value?.platform ?? ''
  local.author = share.value?.author || note?.author || ''
  local.shareText = share.value?.raw
  local.collection = collectionSnapshot(props.config)
  job.value = local
  phase.value = 'confirm'
  keepDraft(true)
  void refreshTags()
}

// 只比较连接本身。准备期间更换模型或密钥要重新开始，保存外观设置不打断处理。
function trackConnections() {
  const before = SERVICE_KINDS.map((kind) => ({ ...props.config.services[kind] }))
  return () => SERVICE_KINDS.some((kind, i) => !sameConnection(before[i], props.config.services[kind]))
}

async function start(localConfirmed = false) {
  if (rangeOpen.value && !rangeEditor.value?.commit()) return
  if (
    loadingDraft.value ||
    draftReadError.value ||
    pendingDraft.value ||
    starting.value ||
    readingPost.value ||
    !hasContent.value ||
    rangeInvalid.value ||
    askLocal.value ||
    askImportImages.value ||
    askLong.value ||
    missingService.value ||
    lengthNotice.value ||
    phase.value !== 'drop'
  )
    return
  if (!aiEnabled.value) {
    cancelImport()
    if (!configured.value && !skipLocalNotice.value && !localConfirmed) {
      rememberLocal.value = false
      askLocal.value = true
      return
    }
    if (textFile.value && markdownFile.value && (!images.value.length || usePost.value)) {
      const note = await prepareMarkdown(textFile.value, true)
      if (note) confirmLocal(note)
    } else confirmLocal()
    return
  }
  const connectionChanged = trackConnections()
  // 用户刚打开画面分析就点开始时，复用正在进行的短检测，避免抢先进入整段解码。
  if (soundCheck) {
    const check = soundCheck
    starting.value = true
    try {
      await check
      if (
        disposed ||
        !props.active ||
        soundCheck !== check ||
        connectionChanged() ||
        missingService.value ||
        phase.value !== 'drop'
      )
        return
    } finally {
      starting.value = false
    }
  }
  cancelImport()
  if (!importChosen.value && textLength.value > LONG_TEXT_CHARS && !longOk) {
    askLong.value = true
    return
  }
  // 取消后再开始：同样的内容、同一种整理方式时沿用已完成的步骤
  const framesOnly = videoChoice.value === 'frames'
  const previous = matchingJob.value
  const same = previous && isFrameJob(previous) === framesOnly && previous.mode === modeLabel.value
  if (!same && importChosen.value && textFile.value) {
    const current = textFile.value
    const note = await prepareMarkdown(current, false)
    if (!note || connectionChanged()) return
    const imported = newTextJob(current.name, note.body, '导入笔记')
    Object.assign(imported, { imported: note.facts, author: note.author })
    job.value = reactive(imported) as Job
  } else if (!same && framesOnly) {
    // 选了仅画面再调回已转写的范围，按这次授权重新建任务，不能把旧转写附上。
    if (!file.value || !supportsVideoFrames(fileType.value, mode.value)) return
    job.value = newFrameJob(file.value.name, mode.value)
  } else if (!same && !hasTranscriptProgress.value) {
    job.value = reactive(
      images.value.length
        ? newImageJob(
            images.value.map((x) => ({ file: x.file, region: x.region ?? null })),
            mode.value,
          )
        : textFile.value
          ? newTextJob(textFile.value.name, textFile.value.text, mode.value, textFile.value.type)
          : newJob(file.value!.name, fileType.value!, mode.value),
    ) as Job
  }
  const current = job.value!
  // 同一选段换方式可能需要全新任务。只继承漏计提示，不带入旧任务的声音或画面。
  if (file.value && previous?.costMissed && current !== previous) {
    current.costMissed = true
    current.costUnknown = previous.costUnknown
  }
  if (file.value) current.mediaRange = mediaRange.value ? { ...mediaRange.value } : undefined
  if (framesOnly && duration.value && Number.isFinite(duration.value)) current.duration = duration.value
  if (file.value) current.mediaIdentity = { size: file.value.size, lastModified: file.value.lastModified }
  if (current.images || file.value) current.postDraft = hiddenPost()
  const input = {
    mode: importChosen.value ? current.mode : mode.value,
    ...(current.images ? { transcript: usePost.value ? postBody.value : '' } : {}),
    ...(file.value ? { supplement: usePost.value ? mediaText.value : '' } : {}),
    source: source.value.trim(),
    shareText: share.value?.raw ?? '',
    platform: share.value?.platform ?? '',
    author: share.value?.author || (importChosen.value ? (current.author ?? '') : ''),
    request: requestHint.value ? request.value.trim() : '',
  }
  if (Object.entries(input).some(([key, value]) => (current[key as keyof typeof input] ?? '') !== value)) {
    const index = current.steps.findIndex((step) => step.id === 'organize')
    if (index >= 0) current.steps[index] = { id: 'organize', status: 'pending' }
    current.chunkResults = undefined
    current.chunkPlan = undefined
    current.draft = undefined
    current.edits = undefined
    current.domainFallback = undefined
    current.preview = undefined
  }
  Object.assign(current, input)
  if (!useFrames.value) selectedFrames = undefined
  current.frameTimes = useFrames.value ? [] : undefined
  current.collection ??= collectionSnapshot(props.config)
  pendingDraft.value = null
  keepDraft(true)
  rangePanel.value = 'closed'
  await startAfterTags(current)
}

// 开始和续做都只运行点下按钮时的任务。标签读取期间控件锁定，换文件或页面卸载后丢弃旧结果。
async function startAfterTags(current: Job) {
  const frames = useFrames.value
  const connectionChanged = trackConnections()
  starting.value = true
  try {
    await refreshTags()
    if (disposed || phase.value !== 'drop' || matchingJob.value !== current) return
    if (modeLabel.value !== current.mode || useFrames.value !== frames || connectionChanged()) {
      // 留待用户重新开始，无原文件的续做仍显示草稿入口。
      if (!hasContent.value) backToEdit()
      return
    }
    await run()
  } finally {
    starting.value = false
  }
}

const customPromptFailed = ref(false)

// 波形只在用户展开时本地读取，沿用处理时对长录音、系统解码和时长的检查。
function audioInput(f: File | null, type: SourceType, cancel: AbortSignal) {
  return makeAudioInput(f, type, cancel, duration.value, (task) => {
    movieRead = task
    const clear = () => {
      if (movieRead === task) movieRead = undefined
    }
    void task.then(clear, clear)
  })
}
async function readWave(signal: AbortSignal) {
  const { samples } = await decodeAudio({ ...audioInput(file.value, '音频', signal), cancel: signal })
  return waveformEnvelope(samples, signal)
}

async function run(useDefault = false) {
  if (!aiEnabled.value || !job.value || job.value.mode === '本地收藏' || phase.value === 'processing') return
  // 续做与重试可能绕过新增页的开始按钮，保留原文件和已完成的转写。
  if (file.value && missingService.value) {
    phase.value = 'drop'
    return
  }
  const mode = job.value.mode
  const connectionChanged = trackConnections()
  const prompts = useDefault ? props.prompts : resolvePrompts(props.prompts, props.config)
  const custom = mode !== '导入笔记' && prompts[mode] !== props.prompts[mode]
  customPromptFailed.value = false
  const f = file.value
  phase.value = 'processing'
  error.value = null
  abort = new AbortController()
  now.value = Date.now()
  ticker = window.setInterval(() => (now.value = Date.now()), 500)
  function completedParts() {
    const current = job.value
    if (!current) return ''
    return [
      current.steps.filter((s) => s.status === 'done').length,
      current.transcribedChunks?.length ?? 0,
      Object.keys(current.chunkResults ?? {}).length,
      Object.values(current.chunkPlan?.halves ?? {}).flat().length,
    ].join('/')
  }
  let lastProgress = completedParts()
  try {
    const cancel = abort.signal
    // 缩略图可能还没加载就开始了。复用导入时的检测和三秒超时，不重复读文件。
    if (
      isTauri() &&
      job.value.type === '视频' &&
      !duration.value &&
      videoHasPicture &&
      job.value.steps.some((s) => s.id === 'extract' && s.status !== 'done')
    ) {
      await Promise.race([
        videoHasPicture,
        new Promise<void>((resolve) => cancel.addEventListener('abort', () => resolve(), { once: true })),
      ])
      if (cancel.aborted || connectionChanged()) throw new AppError('cancelled', '已取消')
    }
    await runJob(job.value, {
      config: props.config,
      prompts,
      existingTags: existingTags.value,
      fetch: httpFetch,
      ...audioInput(f, job.value.type, cancel),
      readVideoFrames: useFrames.value && f ? (signal, mode, range) => framesFor(f, signal, mode, range) : undefined,
      videoHasPicture: job.value.type === '视频' ? videoHasPicture : undefined,
      toAiUrls: toAiDataUrls,
      readPixels,
      cancel,
      // 费用记录写不进去不打断处理
      onUsage: (rec) => void appendUsage(rec).catch(() => {}),
      onUpdate: () => {
        const progress = completedParts()
        if (progress !== lastProgress) keepDraft()
        lastProgress = progress
      },
    })
    selectedFrames = undefined
    phase.value = 'confirm'
    if (!props.active) toast('整理完成。', { action: { label: '查看', run: () => emit('show') } })
  } catch (e) {
    if (isAppError(e, 'auth') && missingService.value && file.value && job.value.wavChunks?.length) {
      // 开头安静或系统不允许预读：沿用已提取的声音，回到同一个配置入口。
      phase.value = 'drop'
    } else if (isAppError(e, 'cancelled')) {
      // 取消：已完成步骤的结果保留，回到投放区（方案第 8 节）
      job.value.steps.forEach((s) => s.status === 'failed' && (s.status = 'pending'))
      phase.value = 'drop'
      if (job.value.costMissed) toast(COST_MISSED)
    } else {
      error.value = describeError(e)
      customPromptFailed.value = custom && isAppError(e, 'format')
      phase.value = 'failed'
    }
  } finally {
    clearInterval(ticker)
    // 软件不在最前面时提醒一下；用户自己取消的不用提醒。
    if (!abort?.signal.aborted) void requestAttention().catch(() => {})
    abort = null
    keepDraft()
    // 无原文件的续做取消后，先保存进度，再恢复草稿入口，防止新任务覆盖已完成的转写。
    if (phase.value === 'drop' && !hasContent.value) restoreDraftEntry(job.value)
  }
}

function cancel() {
  abort?.abort()
}

/** AI 失败时先用原文：正文不需要 AI，直接进确认页 */
function saveOriginal() {
  if (!job.value || phase.value !== 'failed') return
  useOriginal(job.value)
  error.value = null
  phase.value = 'confirm'
  keepDraft()
}

/** 同一选段重试保留已完成的转写和首段失败时可能漏计的费用。 */
function backToEdit() {
  if (hasTranscriptProgress.value || (file.value && matchingJob.value?.costMissed)) {
    phase.value = 'drop'
    return
  }
  if (job.value && !hasContent.value) restoreDraftEntry(job.value)
  else {
    dropDraft()
    job.value = null
  }
  phase.value = 'drop'
}

// 原文件不在时，来源、补充文字和本次要求只留在草稿中，不能带到下一条内容里。
function restoreDraftEntry(current: Job) {
  const { data, files } = toDraft(current)
  pendingDraft.value = { data, files: Object.fromEntries(files.map((f) => [f.name, f.blob])) }
  clearContent(true)
}

// ---------------- 草稿恢复（F10，设计稿 设计稿/投放页/状态-有草稿.webp） ----------------
const loadingDraft = ref(true)
const draftReadError = ref(false)
const waitingForMedia = ref(false)
const pendingDraft = shallowRef<{ data: DraftData; files: Record<string, Blob> } | null>(null)
const confirmingDrop = ref(false)
const restoredDraft = computed(() => {
  const d = pendingDraft.value
  return d && fromDraft(d.data, d.files)
})
// 未完成的整理仍使用原来的服务和材料，不能静默转成本地任务或丢掉已有的转写。
const draftNeedsAi = computed(() => {
  const r = restoredDraft.value
  return !aiEnabled.value && !!r && !r.job.partial && !r.organized
})
const draftLabel = computed(() => {
  const r = restoredDraft.value
  if (!r) return ''
  if (r.job.partial) return `${r.job.partial.draft.title}（笔记已保存，图片待补存）`
  const state = r.atConfirm ? '整理完成，尚未保存' : r.needsFile ? '需要重新导入原文件' : '处理尚未完成'
  return `${r.job.fileName}（${state}）`
})

/** 继续：整理完的回确认页；没整理完的接着处理（已完成的步骤不重做）；音视频没转写完要重新放入原文件 */
async function resumeDraft(media?: File) {
  if (starting.value || !restoredDraft.value || draftNeedsAi.value) return
  const { job: j, needsFile, organized } = restoredDraft.value
  if (!validRange(j.mediaRange)) {
    errors.value = ['草稿中的片段时间无效，请重新导入原文件。']
    return
  }
  confirmingDrop.value = false
  if (j.partial) {
    if (j.partial.root !== notesRoot(props.config)) {
      errors.value = ['请先在设置中切回原收藏库，再补存图片。']
      return
    }
    pendingDraft.value = null
    clearContent(true)
    job.value = reactive(j) as Job
    const { path, draft, slots } = j.partial
    saved.value = {
      path,
      title: draft.title,
      text: draft.body,
      summary: draft.summary,
      partial: j.partial,
      failedImages: slots.flatMap((slot, i) => ('index' in slot ? [`第 ${i + 1} 张`] : [])),
    }
    phase.value = 'saved'
    return
  }
  if (needsFile && !media) {
    waitingForMedia.value = true
    errors.value = [`请重新导入「${j.fileName}」。`]
    return
  }
  waitingForMedia.value = false
  pendingDraft.value = null
  clearContent(true)
  mediaRange.value = j.mediaRange
  if (j.mode === '本地收藏') aiEnabled.value = false
  else if (j.mode === '导入笔记') chooseImport()
  else chooseMode(j.mode)
  source.value = j.source ?? ''
  share.value =
    j.platform || j.author || j.shareText
      ? { url: j.source ?? '', platform: j.platform ?? '', author: j.author ?? '', raw: j.shareText ?? '' }
      : null
  request.value = j.request ?? ''
  if (media) {
    file.value = media
    fileType.value = j.type
    fileUrl.value = URL.createObjectURL(media)
    if ((!j.draft || j.mode === '本地收藏') && (j.type === '视频' || j.type === '音频')) {
      importController = new AbortController()
      probeMedia(media, j.type, importController.signal)
    }
  }
  const localBody = j.mode === '本地收藏' ? j.draft?.body : undefined
  if (j.images) {
    images.value = j.images.map((i) => ({ file: i.file, url: URL.createObjectURL(i.file), region: i.region }))
    if (j.postDraft) {
      if (j.postDraft.name) textFile.value = { name: j.postDraft.name, text: j.postDraft.text, type: '文字' }
      else postBody.value = j.postDraft.text
      postOpen.value = j.postDraft.enabled
    } else if (localBody || j.transcript) postBody.value = localBody || j.transcript!
  } else if (j.type === '音频' || j.type === '视频') {
    mediaText.value = j.postDraft?.text ?? j.supplement ?? ''
    postOpen.value = j.postDraft?.enabled ?? !!j.supplement
  } else if (j.type === '文字' || j.type === '文档') {
    textFile.value = { name: j.fileName, text: j.postDraft?.text ?? localBody ?? j.transcript ?? '', type: j.type }
    postOpen.value = j.fileName === PASTED_TEXT
  }
  job.value = reactive(j) as Job
  // 老版本的完成稿没有原库记录，首次保存前需手动选择。
  j.collection ??= j.draft ? { root: '', domains: [] } : collectionSnapshot(props.config)
  phase.value = organized ? 'confirm' : 'drop'
  if (!organized && isFrameJob(j)) videoChoice.value = 'frames'
  // 已有转写却仍需原视频时，先让用户选择画面或其他模式，不自动发送材料。
  if (organized || isFrameJob(j) || j.frameTimes !== undefined || (needsFile && transcribed.value)) {
    void refreshTags()
    return
  }
  await startAfterTags(job.value)
}
function discardDraft() {
  if (!confirmingDrop.value) {
    confirmingDrop.value = true // 放弃前再确认一次（方案第 12 节“放弃草稿前需要确认”）
    return
  }
  confirmingDrop.value = false
  if (waitingForMedia.value) errors.value = []
  waitingForMedia.value = false
  pendingDraft.value = null
  dropDraft()
}

// ---------------- 关闭窗口（F10，方案第 8 节，设计稿 设计稿/确认页/定稿-关闭确认弹窗.webp） ----------------
const askClose = ref(false)
function cancelClose() {
  askClose.value = false
  emit('closeCancelled')
}
const hasUnsaved = () =>
  !!job.value?.partial ||
  (phase.value === 'drop' && hasContent.value) ||
  (!!job.value && ['processing', 'failed', 'confirm'].includes(phase.value))
/** 关闭软件时，新增页里的内容会怎样；没有内容时不提示 */
function closeNotice(): string | undefined {
  if (!hasUnsaved()) return
  if (job.value?.partial) return '笔记已保存。下次打开软件后，可从草稿补存图片。'
  return phase.value === 'drop'
    ? '内容尚未处理，关闭后需要重新放入。'
    : '关闭前会保存草稿，未完成转写的音视频需要重新导入。'
}
defineExpose({ hasUnsaved, closeNotice, prepareClose })
let unguard: (() => void) | undefined
let disposed = false

// ---------------- 保存后 ----------------
const saved = ref<SavedNote | null>(null)
function onSourceChanged(link: string) {
  const current = job.value
  if (!current) return
  current.source = link
  source.value = link
  // 分享文字中的平台和作者只对应原链接。单独导入的作者不受影响。
  if (current.shareText) {
    if (parseShareText(current.shareText)?.author) current.author = ''
    current.platform = ''
    current.shareText = ''
  }
  share.value = null
  keepDraft()
}
function onEdited(edits: NoteDraft) {
  if (!job.value) return
  job.value.edits = edits
  job.value.collection = confirmPage.value?.selectedCollection() ?? job.value.collection
  job.value.draftMedia = confirmPage.value?.draftMedia()
  keepDraft()
}
function onSaved(note: SavedNote) {
  saved.value = note
  phase.value = 'saved'
  if (note.partial && job.value) {
    job.value.partial = note.partial
    keepDraft()
  } else {
    if (job.value?.mode === '本地收藏' && props.active) {
      void next()
      emit('collected')
      toast('已保存到收藏库，稍后可用 AI 整理')
    } else dropDraft()
  }
}
const retrying = ref(false)
async function retryMissingImages() {
  const current = job.value
  if (retrying.value || !current?.partial || !current.images || !saved.value) return
  if (current.partial.root !== notesRoot(props.config)) {
    toast('请切回原收藏库后再补存图片。', { kind: 'error' })
    return
  }
  retrying.value = true
  try {
    await retryImages(current.partial, current.images)
    current.partial = undefined
    saved.value.partial = undefined
    saved.value.failedImages = []
    dropDraft()
    toast('图片已补存到原笔记。')
  } catch (e) {
    toast(
      String(e).includes('已被其他程序修改')
        ? '原笔记已修改，未覆盖。待补存的图片仍在草稿中。'
        : '补存失败，请检查原笔记、磁盘空间和写入权限。',
      { kind: 'error' },
    )
  } finally {
    retrying.value = false
  }
}
/** 保存成功页的「打开文档」：进软件里的笔记页（F22），不再用 Obsidian 或别的程序 */
function open() {
  if (saved.value?.partial && saved.value.partial.root !== notesRoot(props.config)) {
    toast('请先切回原收藏库。', { kind: 'error' })
    return
  }
  emit('openNote', saved.value!.path)
}
async function next() {
  if (retrying.value) return
  if (job.value?.partial) {
    const current = job.value
    if (!(await lastWrite)) {
      keepDraft()
      if (!(await lastWrite)) return
    }
    if (job.value !== current || !current.partial || retrying.value) return
    const { data, files } = toDraft(job.value)
    pendingDraft.value = {
      data: JSON.parse(JSON.stringify(data)),
      files: Object.fromEntries(files.map((f) => [f.name, f.blob])),
    }
  }
  clearContent()
  phase.value = 'drop'
}

// 按快捷键开始处理或继续收藏。
function onKey(e: KeyboardEvent) {
  if (!props.active || !hasPrimaryModifier(e) || e.key !== 'Enter') return
  if (phase.value === 'drop' || phase.value === 'saved') {
    e.preventDefault()
    if (phase.value === 'drop') void start()
    else next()
  }
}
onMounted(() => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('paste', onPaste)
  // 不在软件里（开发预览）时没有外壳，这两件事都跳过
  loadDraft()
    .then((d) => (pendingDraft.value = d))
    .catch(() => {
      draftReadError.value = isTauri()
    })
    .finally(() => {
      loadingDraft.value = false
    })
  guardClose(
    () => hasUnsaved() && !props.closeHandled,
    async () => {
      emit('revealForClose')
      await nextTick()
      askClose.value = true
    },
    true,
  )
    .then((f) => {
      if (disposed) f()
      else unguard = f
    })
    .catch(() => {})
})
onBeforeUnmount(() => {
  disposed = true
  cancelImport()
  unguard?.()
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('paste', onPaste)
  images.value.forEach((x) => URL.revokeObjectURL(x.url))
  if (fileUrl.value) URL.revokeObjectURL(fileUrl.value)
})
</script>

<template>
  <div v-page-fade="phase" :class="{ 'card-stage': phase !== 'confirm' }">
    <ConfirmPage
      v-if="phase === 'confirm' && job?.draft"
      ref="confirmPage"
      :active="active"
      :config="config"
      :job="job"
      :video-file="job.type === '视频' ? (file ?? undefined) : undefined"
      :audio-file="job.type === '音频' ? (file ?? undefined) : undefined"
      :existing-tags="existingTags"
      @saved="onSaved"
      @edited="onEdited"
      @source-changed="onSourceChanged"
      @go-settings="emit('goSettings')"
      @config-changed="(c) => emit('configChanged', c)"
      @discard="job.mode === '本地收藏' ? backToEdit() : next()"
    />

    <main v-else-if="phase === 'saved' && saved" class="proc-page" @dragover.prevent @drop.prevent="onDrop">
      <SavedView
        :cost="job?.costUnknown || job?.costMissed ? undefined : job?.cost"
        :cost-missed="job?.costMissed"
        :note="saved"
        :retrying="retrying"
        :location="saved.partial?.root ?? storeLabel(config)"
        @retry="retryMissingImages"
        @open="open"
        @next="next"
      />
    </main>

    <!-- 处理中 / 失败 -->
    <main v-else-if="phase !== 'drop' && job && summary" class="proc-page">
      <ProcessingView
        :job="job"
        :failed="phase === 'failed'"
        :custom-prompt-failed="customPromptFailed"
        :summary="summary"
        :error="error"
        :now="now"
        :wait="waitNotice"
        @cancel="cancel"
        @retry="run()"
        @retry-default="run(true)"
        @use-original="saveOriginal"
        @edit-prompt="job.mode !== '导入笔记' && job.mode !== '本地收藏' && emit('editPrompt', job.mode)"
        @back="backToEdit"
        @go-settings="emit('goSettings')"
      />
    </main>

    <!-- 投放（设计稿 设计稿/投放页/基准-已放视频.webp 和 状态-*.webp）：只有一张白卡片，里面不套卡片、输入框不带边框 -->
    <main
      v-else
      class="import-page card"
      @dragover.prevent="dragging = true"
      @dragleave.self="dragging = false"
      @drop.prevent="onDrop"
    >
      <div class="form-scroll" :inert="starting">
        <p v-if="draftReadError" class="notice">无法读取草稿。为避免覆盖原有内容，请检查文件权限后重新打开软件。</p>
        <div v-if="pendingDraft" class="draft-line">
          <Clock :size="16" aria-hidden="true" />
          <span class="draft-text">有未保存的草稿：{{ draftLabel }}</span>
          <button
            v-press="confirmingDrop ? 'tactile' : 'surface'"
            class="soft small"
            :class="{ danger: confirmingDrop }"
            @click="discardDraft"
          >
            {{ confirmingDrop ? '确认放弃' : '放弃草稿' }}
          </button>
          <button v-press="'tactile'" class="primary small" :disabled="draftNeedsAi" @click="resumeDraft()">
            继续
          </button>
        </div>
        <div v-import-size="`${kind}:${images.length}:${postOpen}:${rangePanel}`">
          <template v-if="images.length">
            <div class="thumbs" :class="{ sorting: !!sorting }">
              <TransitionGroup name="reorder" :css="false">
                <figure
                  v-for="(img, i) in images"
                  :key="img.url"
                  class="thumb-item"
                  :class="{
                    'sort-source': sorting?.from === i,
                    'insert-before': sorting?.target?.index === i && !sorting.target.after,
                    'insert-after': sorting?.target?.index === i && sorting.target.after,
                  }"
                >
                  <img
                    v-if="!aiEnabled && images.length === 1"
                    class="thumb thumb-region"
                    :src="img.url"
                    :alt="img.file.name"
                    draggable="false"
                  />
                  <button
                    v-else
                    type="button"
                    class="thumb thumb-region"
                    :class="{ 'zoom-thumb': aiEnabled }"
                    draggable="false"
                    :title="
                      images.length > 1
                        ? `拖动或按 ${shortcutLabel('Alt+←')} / ${shortcutLabel('Alt+→')} 调整顺序`
                        : undefined
                    "
                    :aria-label="aiEnabled ? `框选第 ${i + 1} 张的识别范围` : img.file.name"
                    @pointerdown="!starting && startSort($event, i)"
                    @keydown.alt.left.prevent="moveImage(i, i - 1, $event.currentTarget)"
                    @keydown.alt.right.prevent="moveImage(i, i + 1, $event.currentTarget)"
                    @click="aiEnabled && !afterDrag($event) && (regionEditing = i)"
                  >
                    <img :src="img.url" :alt="img.file.name" draggable="false" />
                    <span v-if="images.length > 1" class="thumb-number" aria-hidden="true">{{ i + 1 }}</span>
                    <span v-if="aiEnabled && img.region" class="region-mark">已框选</span>
                  </button>
                  <button
                    v-press="'icon'"
                    class="thumb-x"
                    :aria-label="`移除 ${img.file.name}`"
                    @click="removeImage(i)"
                  >
                    <X :size="12" />
                  </button>
                </figure>
                <ImageAddButton
                  v-if="images.length < MAX_IMAGES"
                  key="add"
                  class="thumb thumb-add"
                  :disabled="starting || readingPost"
                  :dragging="dragging"
                  @click="fileInput?.click()"
                />
              </TransitionGroup>
              <img
                v-if="sorting?.target"
                class="sort-preview"
                :src="images[sorting.from]?.url"
                alt=""
                draggable="false"
              />
            </div>
          </template>

          <div
            v-else-if="file || (textFile && !postOpen)"
            class="item"
            :class="{ 'large-preview': rangePanel === 'large' }"
          >
            <button
              v-if="fileType === '视频'"
              class="thumb video-thumb"
              :class="{ previewing: rangeOpen }"
              :aria-label="
                !aiEnabled ? file!.name : !rangeOpen ? '选择片段' : rangePanel === 'large' ? '缩小视频' : '放大视频'
              "
              :disabled="!aiEnabled || !duration || starting"
              @click="rangePanel = rangePanel === 'open' ? 'large' : 'open'"
            >
              <video ref="rangePlayer" :src="fileUrl" playsinline preload="auto" @loadedmetadata="mediaReady" />
              <span v-if="rangeOpen"><component :is="rangePanel === 'large' ? X : Expand" :size="16" /></span>
            </button>
            <span v-else class="thumb thumb-icon">
              <audio v-if="file" ref="rangePlayer" :src="fileUrl" preload="metadata" @loadedmetadata="mediaReady" />
              <FileTypeIcon :kind="textFile ? kindOfName(textFile.name) : 'audio'" :size="32" />
            </span>
            <span class="item-text">
              <span class="item-name">{{ textFile?.name ?? file!.name }}</span>
              <span class="item-info"
                ><span v-for="part in itemInfo" :key="part">{{ part }}</span></span
              >
              <span v-if="aiEnabled && mediaRange && !rangeOpen" class="range-summary"
                >已选择 {{ rangeLabel(mediaRange) }}，共 {{ spanLabel(mediaRange.end - mediaRange.start) }}</span
              >
            </span>
            <button
              v-if="aiEnabled && file && duration"
              v-press
              class="link range-toggle"
              :aria-expanded="rangeOpen"
              :disabled="starting"
              @click="toggleRange"
            >
              {{ rangeOpen ? '收起' : mediaRange ? '调整片段' : '选择片段' }}<ChevronDown :size="14" />
            </button>
            <button
              v-if="textFile?.type === '文字' && !(aiEnabled && importChosen && importManual)"
              v-press
              class="link"
              :disabled="starting"
              @click="fileInput?.click()"
            >
              添加图片
            </button>
            <button
              v-press="'icon'"
              class="icon-x item-remove"
              aria-label="移除文件"
              title="移除文件"
              @click="removeFile()"
            >
              <X :size="18" />
            </button>
          </div>

          <div v-else-if="!postOpen" class="drop" :class="{ dragging }" @click="fileInput?.click()">
            <FilePlus2 class="drop-icon" :size="40" />
            <span class="big">{{ dragging ? '松开以导入' : '拖入文件或粘贴内容' }}</span>
            <div class="drop-actions">
              <button v-press class="upload" @click.stop="fileInput?.click()"><Upload :size="17" />上传文件</button>
              <button ref="postTrigger" v-press class="enter-text" @click.stop="openPost">
                <TextInput :size="17" />输入文字
              </button>
            </div>
            <span class="kinds" aria-label="支持音视频、截图、md / txt、pdf / docx">
              <span v-for="k in SUPPORTED" :key="k.label" class="kind">
                <FileTypeIcon :kind="k.kind" :size="16" />{{ k.label }}
              </span>
            </span>
          </div>
          <MediaRangeEditor
            v-if="aiEnabled && file && duration && rangePlayer"
            ref="rangeEditor"
            :key="fileUrl"
            v-model="mediaRange"
            :duration="duration"
            :player="rangePlayer"
            :open="rangeOpen"
            :active="active && !starting && !closing"
            :url="fileUrl"
            :read-wave="readWave"
            @invalid="rangeInvalid = $event"
          />
          <div v-if="hasMaterial && (images.length || !postOpen)" class="material-tools">
            <p v-if="images.length" class="hint">
              <template v-if="aiEnabled">{{
                images.length > 1 ? '拖动排序，点击可框选范围。' : '点击图片可框选处理范围。'
              }}</template>
              <template v-else-if="images.length > 1">拖动排序。</template>
              <span v-if="aiEnabled && images.length > 1" class="merge-hint"
                >这些图片将合并为一篇笔记，不相关的内容请分开导入。</span
              >
            </p>

            <button
              ref="postTrigger"
              v-press
              :inert="!supportsPost || postOpen ? true : undefined"
              class="supplement small"
              :disabled="starting || readingPost"
              :title="postHint"
              aria-controls="post-text"
              aria-expanded="false"
              @click="openPost"
            >
              <Pencil :size="16" aria-hidden="true" />{{ hasPost ? '恢复补充文字' : '补充文字' }}
            </button>
          </div>
        </div>
        <input
          ref="fileInput"
          type="file"
          multiple
          :accept="
            images.length
              ? hasPost
                ? 'image/*'
                : '.md,.txt,image/*'
              : postOpen
                ? '.mp4,.mov,.mp3,.m4a,.wav,image/*'
                : hasPost
                  ? 'image/*'
                  : '.mp4,.mov,.mp3,.m4a,.wav,.md,.txt,.pdf,.docx,image/*'
          "
          hidden
          @change="onPick"
        />
        <div
          v-if="supportsPost || postOpen"
          id="post-text"
          v-import-size="String(postOpen)"
          class="post-panel"
          :class="{ standalone: !hasMaterial }"
          :inert="postOpen ? undefined : true"
        >
          <div class="field">
            <div class="field-label post-label">
              <label for="post-input"
                >{{ postLabel
                }}<span v-if="hasMaterial" class="optional" aria-live="polite">
                  {{ supportsPost ? '选填' : '本次提取不使用' }}
                </span></label
              >
              <button
                v-if="!hasMaterial"
                v-press
                class="link"
                title="可添加图片、视频或音频"
                @click="fileInput?.click()"
              >
                添加文件
              </button>
              <button
                v-if="hasMaterial || !hasPost"
                v-press="'icon'"
                class="icon-x"
                :aria-label="hasMaterial ? '收起补充文字' : '收起正文'"
                :title="hasMaterial ? '收起后保留输入，本次整理不使用补充文字。' : '收起正文'"
                :disabled="starting || readingPost"
                @click="hasMaterial ? hidePost() : closeEmptyPost()"
              >
                <X :size="14" aria-hidden="true" />
              </button>
            </div>
            <div class="input textarea">
              <textarea
                id="post-input"
                ref="postInput"
                v-model="postBody"
                :aria-label="hasMaterial ? '补充文字' : '正文'"
                rows="3"
                :placeholder="postHint"
                :readonly="hasMaterial && !supportsPost"
                :disabled="!postOpen || starting || readingPost"
              />
              <span class="count">{{ postBody.length.toLocaleString() }} 字</span>
            </div>
          </div>
        </div>
        <p v-if="textFile?.emptyPages?.length" class="notice" role="status">
          <CircleAlert :size="15" aria-hidden="true" />
          <span>第 {{ pageRanges(textFile.emptyPages) }} 页未读取到文字，仅整理其余页面。</span>
        </p>
        <p v-for="e in errors" :key="e" class="notice">
          <CircleAlert :size="15" aria-hidden="true" /><span>{{ e }}</span>
          <button v-press="'icon'" class="icon-x" aria-label="关闭提示" @click="errors = errors.filter((x) => x !== e)">
            <X :size="14" />
          </button>
        </p>

        <label class="field">
          <span class="field-label">来源链接<span class="optional"> 选填</span></span>
          <span class="input link-input">
            <Link2 v-if="!source" :size="16" aria-hidden="true" />
            <input
              v-model="source"
              :disabled="starting"
              placeholder="粘贴来源链接或分享文字"
              spellcheck="false"
              autocorrect="off"
              autocapitalize="off"
              @paste="onSourcePaste"
              @input="onSourceInput"
            />
          </span>
        </label>
        <p v-if="share" class="share">
          <span v-if="share.platform">{{ share.platform }}</span>
          <span v-if="share.author">@{{ share.author }}</span>
          <span class="share-from">已从分享文字识别</span>
          <button v-press class="link" @click="restoreShareText">还原分享文字</button>
        </p>

        <label class="ai-option">
          AI 整理
          <input
            v-model="aiEnabled"
            aria-label="AI 整理"
            type="checkbox"
            role="switch"
            :disabled="starting"
            aria-controls="ai-options"
          />
        </label>
        <p v-if="draftNeedsAi" role="status" class="notice">
          <CircleAlert :size="15" aria-hidden="true" />
          <span>继续处理草稿需要开启 AI 整理。</span>
        </p>
        <p v-else-if="localHint" class="hint" role="status">{{ localHint }}</p>
        <div id="ai-options" v-import-size="String(aiEnabled)" class="ai-options" :inert="aiEnabled ? undefined : true">
          <div class="ai-mode-group">
            <span class="field-label"
              >整理方式<span class="mode-summary" aria-live="polite">{{ modeSummary }}</span></span
            >
            <div ref="modeGroup" class="modes">
              <button
                v-for="m in visibleModes"
                :key="m"
                v-press
                class="mode"
                :disabled="starting"
                :class="{ on: mode === m && !importChosen }"
                :aria-pressed="mode === m && !importChosen"
                :title="modeHelp(m)"
                @click="chooseMode(m)"
              >
                <component :is="MODE_ICONS[m]" :size="17" aria-hidden="true" />{{ m }}
              </button>
              <button
                v-if="isMarkdown"
                v-press
                class="mode"
                :disabled="starting"
                :class="{ on: importChosen }"
                :aria-pressed="importChosen"
                title="导入你写好的笔记：正文不改，只补标签和摘要"
                @click="chooseImport"
              >
                <ImportNote :size="17" aria-hidden="true" />导入笔记
              </button>
            </div>
            <div v-if="fileType === '视频'" class="frame-row">
              <label
                v-if="supportsFrames"
                class="frame-option"
                title="自动选取视频中的关键画面，帮助 AI 理解视频内容，补充语音中没有提到的信息。"
              >
                <input v-model="useFrames" type="checkbox" role="switch" :disabled="starting" />
                结合视频画面整理
              </label>
            </div>
          </div>

          <label v-if="requestHint" class="field">
            <span class="field-label"
              >{{ transcriptOnly ? '标题与分段要求' : '本次要求' }}<span class="optional"> 选填</span></span
            >
            <span class="input textarea">
              <textarea
                v-model="request"
                :disabled="starting"
                rows="2"
                :maxlength="REQUEST_MAX"
                :placeholder="requestHint"
              />
              <span class="count">{{ request.length }}/{{ REQUEST_MAX }}</span>
            </span>
          </label>
        </div>
      </div>
      <div class="form-footer">
        <p v-if="lengthNotice" class="notice">
          <CircleAlert :size="15" aria-hidden="true" /><span>{{ lengthNotice }}</span>
        </p>
        <p v-else-if="waitNotice" class="notice info">
          <Clock :size="15" aria-hidden="true" /><span>{{ waitNotice }}</span>
        </p>
        <div class="actions">
          <p v-if="serviceHint && hasContent" class="service-hint" :class="{ missing: missingService }" role="status">
            {{ serviceHint }}
            <button
              v-if="alternative || videoChoice"
              v-press
              class="link"
              :disabled="starting"
              @click="videoChoice = alternative"
            >
              {{ videoChoice ? '撤销' : alternative === 'frames' ? '仅分析画面' : '仅按语音整理' }}
            </button>
          </p>
          <button
            v-press="'tactile'"
            class="primary start"
            :disabled="
              loadingDraft ||
              draftReadError ||
              !!pendingDraft ||
              starting ||
              readingPost ||
              !hasContent ||
              rangeInvalid ||
              (!missingService && !!lengthNotice)
            "
            @click="missingService ? emit('goSettings', missingServices) : start()"
          >
            <template v-if="missingService && hasContent">去配置服务</template>
            <template v-else
              >{{ aiEnabled ? '开始处理' : '下一步' }}
              <span class="muted-on-primary kbd">{{ collectShortcut }}</span></template
            >
          </button>
        </div>
      </div>
    </main>
  </div>
  <NoticeDialog
    v-if="askLocal"
    title="未配置 AI 服务"
    cancel-text="去配置服务"
    ok-text="继续收藏"
    dismiss-to-neutral
    focus-ok
    @neutral="askLocal = false"
    @cancel="configureFromNotice"
    @ok="continueLocal"
  >
    <p>本次仅保留原始内容，不进行 AI 整理。</p>
    <label class="remember-local"><input v-model="rememberLocal" type="checkbox" />下次不再提示</label>
  </NoticeDialog>
  <NoticeDialog
    v-if="askImportImages"
    title="本地图片无法导入"
    cancel-text="取消"
    ok-text="继续导入"
    @cancel="askImportImages = false"
    @ok="confirmImportWithoutImages"
  >
    <p>
      Markdown 文件仅包含图片链接，未附带图片文件，其中的 {{ preparedImport?.localImages }} 张本地图片导入后将无法显示。
    </p>
  </NoticeDialog>
  <NoticeDialog
    v-if="askLong"
    title="继续整理长文？"
    cancel-text="取消"
    ok-text="继续整理"
    @cancel="askLong = false"
    @ok="((askLong = false), (longOk = true), start())"
  >
    <p>共 {{ textLength.toLocaleString() }} 字，整理耗时和费用可能增加。{{ waitNotice }}</p>
    <p v-if="longCost !== null">预计费用{{ formatYuan(longCost) }}。</p>
  </NoticeDialog>
  <CropDialog
    v-if="regionEditing !== null"
    :images="images.map((i) => ({ url: i.url, crop: i.region ?? null }))"
    :start="regionEditing"
    title="框选处理范围"
    @done="onRegionDone"
    @cancel="regionEditing = null"
  />
  <NoticeDialog
    v-if="askClose"
    title="关闭软件？"
    cancel-text="暂不关闭"
    ok-text="关闭软件"
    @cancel="cancelClose"
    @ok="finishClose"
  >
    <p>{{ closeNotice() }}</p>
  </NoticeDialog>
</template>

<style scoped>
/* 投放页：一张白卡片，分组只靠留白和灰色小标题；尺寸只用 src/style.css 的令牌 */
/* 从导航可见下沿量起。长结果允许外层向下延伸，避免居中裁掉开头。 */
.card-stage {
  --edge-gap: calc(2 * var(--sp-2));
  --stage-top: calc(var(--edge-gap) - var(--nav-inset));
  --stage-height: calc(100vh - var(--titlebar-h));
  min-height: var(--stage-height);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--stage-top) var(--sp-5) var(--edge-gap);
}
.card {
  /* 在最小到默认窗口之间逐步恢复留白，保留控件尺寸。 */
  --extra-space: clamp(0px, calc((100vh - 640px) / 14), var(--sp-1));
  --field-gap: calc(var(--edge-gap) + var(--extra-space));
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  max-width: var(--collect-form-width);
  max-height: calc(var(--stage-height) - var(--stage-top) - var(--edge-gap));
  overflow: hidden;
  background: var(--card);
  border: 1px solid var(--panel-border);
  border-radius: var(--panel-radius);
  box-shadow: var(--shadow-card);
}
/* 只滚动输入区。两个区域为系统滚动条预留同样的空间，按钮不遮住键盘焦点。 */
.form-scroll,
.form-footer {
  padding-inline: var(--sp-4);
  scrollbar-gutter: stable both-edges;
}
.form-scroll::-webkit-scrollbar,
.form-footer::-webkit-scrollbar {
  width: var(--sp-2);
}
.form-scroll::-webkit-scrollbar-thumb {
  border-width: 2px;
}
.form-scroll {
  overflow-y: auto;
  padding-block: var(--field-gap) var(--sp-2);
  scroll-padding-block: var(--sp-2);
}
.form-footer {
  flex: none;
  overflow: hidden;
  padding-bottom: var(--field-gap);
}
.hint {
  margin: 0;
  font-size: var(--fs-sm);
  color: var(--faint);
}

/* ---- 有草稿：卡片最上面一行，没有底色和边框 ---- */
.draft-line {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-4);
  font-size: var(--fs-sm);
  color: var(--muted);
}
.draft-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.small {
  height: var(--h-xs);
  padding: 0 var(--px-sm);
  font-size: var(--fs-sm);
}
.soft {
  border: 0;
  background: var(--hover);
}
.soft:hover:not(:disabled) {
  background: var(--line);
}
.soft.danger {
  color: var(--err);
}

/* ---- 空白时的投放区：悬停浅靛蓝，拖入时显示细虚线 ---- */
.drop {
  cursor: pointer;
  min-height: 136px;
  padding: calc(var(--sp-2) + 4 * var(--extra-space)) var(--sp-4);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-4);
  border: 0;
  border-radius: var(--radius-md);
  background: var(--card-muted);
  color: var(--muted);
  transition: background var(--ease);
}
.drop-actions {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--sp-2);
}
.drop-actions button,
.supplement {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.drop-actions button {
  min-width: calc(4 * var(--h-xs));
  justify-content: center;
  border: 0;
  font-weight: var(--fw-label);
}
.drop-actions button:not(:hover, :focus-visible) svg {
  color: var(--accent);
}
.drop-actions button:is(:hover, :focus-visible) {
  background: var(--accent-soft);
  color: color-mix(in srgb, var(--accent) 88%, var(--fg-strong));
}
.drop:has(.drop-actions button:is(:hover, :focus-visible)) .drop-icon,
.drop.dragging .drop-icon {
  color: var(--accent);
}
@media (prefers-reduced-motion: no-preference) {
  .drop-icon,
  .drop-actions button svg {
    transition: color var(--ease);
  }
  .drop-actions button {
    transition:
      background var(--ease),
      color var(--ease);
  }
}
.merge-hint {
  display: block;
}
.material-tools {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
  min-height: var(--h-xs);
}
.hint + .supplement {
  background: transparent;
  padding-inline: var(--sp-2);
  gap: var(--sp-1);
}
.supplement[inert] {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .supplement {
    transition:
      opacity var(--ease),
      visibility var(--ease),
      background var(--ease);
  }
}
.supplement {
  flex: none;
  color: var(--accent);
  border: 0;
  background: var(--card-muted);
}
.supplement:hover:enabled {
  background: var(--accent-soft);
}
.drop.dragging {
  background: var(--accent-soft);
  outline: 1px dashed var(--accent);
  outline-offset: -1px;
}
.drop .big {
  font-size: var(--fs-action);
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
}

/* ---- 已放入的文件：缩略图 + 文件名 + 一行灰字 ---- */
.item {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
}
.item.large-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
}
.thumb {
  position: relative;
  flex: none;
  width: 64px;
  height: 64px;
  margin: 0;
  border-radius: var(--radius-md);
  background: var(--card-muted);
  object-fit: cover;
  overflow: hidden;
}
.thumb-icon {
  display: grid;
  place-items: center;
  background: var(--card-muted);
}
.video-thumb {
  color-scheme: light dark;
  padding: 0;
  border: 0;
}
.video-thumb.previewing {
  width: min(30%, calc(6 * var(--h-sm)));
  height: auto;
  aspect-ratio: 16/9;
}
.large-preview .video-thumb {
  grid-column: 1/-1;
  grid-row: 2;
  width: min(100%, calc(12 * var(--h-md) + var(--h-sm)));
  margin-inline: auto;
}
.video-thumb video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.video-thumb.previewing video {
  object-fit: contain;
}
.video-thumb span {
  position: absolute;
  bottom: var(--sp-1);
  right: var(--sp-1);
  display: grid;
  place-items: center;
  width: var(--sp-6);
  height: var(--sp-6);
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, light-dark(var(--fg-strong), var(--bg)) 60%, transparent);
  color: light-dark(var(--card), var(--fg-strong));
}
.range-toggle.link {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  flex: none;
  min-height: var(--h-dialog);
  font-weight: var(--fw-label);
}
.range-toggle svg {
  transition: transform var(--ease);
}
.range-toggle[aria-expanded='true'] {
  color: var(--muted);
}
.range-toggle[aria-expanded='true'] svg {
  transform: rotate(180deg);
}
.range-summary {
  color: var(--accent);
  font-size: var(--fs-md);
  font-variant-numeric: tabular-nums;
}
.kinds {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--sp-2) var(--sp-5);
  font-size: var(--fs-xs);
  color: var(--muted);
}
.kind {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
}
.item-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.item-name {
  font-size: var(--fs-lg);
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-info {
  display: inline-flex;
  gap: var(--sp-2);
  font-size: var(--fs-sm);
  color: var(--faint);
}
.icon-x {
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--faint);
}
.icon-x:hover:not(:disabled) {
  background: var(--hover);
  color: var(--fg);
}
.item-remove {
  position: relative;
  width: calc(var(--h-md) + var(--sp-2));
  height: calc(var(--h-md) + var(--sp-2));
}
.item-remove::before {
  content: '';
  position: absolute;
  inset: calc((var(--h-md) + var(--sp-2) - var(--file-remove-hover-size)) / 2);
  border-radius: var(--radius-sm);
  pointer-events: none;
}
.item-remove:hover:not(:disabled) {
  background: none;
}
.item-remove:hover:not(:disabled)::before {
  background: var(--hover);
}
.item-remove > svg {
  position: relative;
}

/* ---- 已放入的图片 ---- */
.thumbs {
  position: relative;
  isolation: isolate;
  user-select: none;
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-3);
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top;
}
.thumb-x {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--card);
  color: var(--muted);
  box-shadow: var(--shadow-card);
  display: grid;
  place-items: center;
}
.thumb-item {
  position: relative;
  margin: 0;
}
button.thumb-region {
  display: block;
  padding: 0;
  border: 0;
}
/* 白底截图和白卡片分得开 */
.thumb-region,
.video-thumb {
  box-shadow: 0 0 0 1px var(--line-strong);
}
.thumb-item:not(:only-of-type) .thumb-region {
  cursor: grab;
  touch-action: none;
}
.sorting .thumb-item .thumb-region {
  cursor: grabbing;
}
.sort-source .thumb-region,
.sort-source .thumb-x {
  opacity: 0.32;
}
.insert-before::before,
.insert-after::after {
  content: '';
  position: absolute;
  inset-block: 2px;
  width: 2px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  pointer-events: none;
  z-index: 2;
}
.insert-before::before {
  right: calc(100% + var(--sp-3) / 2 - 1px);
}
.insert-after::after {
  left: calc(100% + var(--sp-3) / 2 - 1px);
}
.sort-preview {
  position: absolute;
  inset: 0 auto auto 0;
  transform: var(--sort-position);
  width: calc(var(--h-md) + var(--sp-2));
  aspect-ratio: 1;
  object-fit: cover;
  object-position: top;
  border-radius: var(--radius-sm);
  pointer-events: none;
  box-shadow: var(--shadow-card);
  z-index: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .reorder-move {
    transition: transform var(--ease);
  }
}
.thumb-number,
.region-mark {
  position: absolute;
  inset: auto auto var(--sp-1) var(--sp-1);
  padding-inline: var(--sp-1);
  border-radius: var(--radius-sm);
  background: var(--card);
  color: var(--accent);
  font-size: var(--fs-xs);
}
.thumb-number {
  right: var(--sp-1);
  left: auto;
  text-align: center;
  border-radius: var(--radius-num);
  padding: 0;
  width: calc(2 * var(--sp-2));
  line-height: calc(2 * var(--sp-2));
  font-variant-numeric: tabular-nums;
  color: var(--fg);
}

/* ---- 一行提示（没加入的文件、没配置的服务）：没有底色和边框 ---- */
.notice {
  display: flex;
  align-items: flex-start;
  line-height: 1.6;
  gap: var(--sp-2);
  margin: var(--sp-3) 0 0;
  font-size: var(--fs-sm);
  color: var(--fg);
}
.notice > svg:first-child {
  flex: none;
  margin-top: calc((1.6em - 15px) / 2);
  color: var(--warn);
}
.notice.info > svg:first-child {
  color: var(--muted);
}
.notice span {
  flex: 1;
  min-width: 0;
}
.notice .link {
  font-size: inherit;
}

/* ---- 表单：灰色小标题，输入框浅灰底无边框，获得焦点时一圈淡靛蓝 ---- */
.field {
  display: block;
  margin-top: var(--field-gap);
}
.post-panel .field {
  margin-top: var(--sp-4);
}
.post-panel.standalone .field {
  margin-top: 0;
}
.ai-mode-group {
  margin-top: var(--sp-2);
}
.frame-row {
  margin-top: var(--sp-2);
  min-height: var(--sp-6);
}
.ai-option {
  margin-top: var(--field-gap);
  font-size: var(--fs-sm);
  color: var(--fg-strong);
  font-weight: var(--fw-heading);
}
.ai-option,
.frame-option {
  display: flex;
  width: fit-content;
  align-items: center;
  gap: var(--sp-2);
  min-height: var(--sp-6);
  cursor: pointer;
}
:is(.frame-option, .ai-option) input {
  appearance: none;
  margin: 0;
  width: 32px;
  height: 18px;
  padding: 2px;
  background: var(--line-strong);
  border-radius: var(--sp-5);
  cursor: inherit;
}
:is(.frame-option, .ai-option) input::before {
  content: '';
  display: block;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--card);
}
:is(.frame-option, .ai-option) input:checked {
  background: var(--accent);
}
:is(.frame-option, .ai-option) input:checked::before {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: no-preference) {
  :is(.frame-option, .ai-option) input::before {
    transition: transform 150ms ease;
  }
}
.remember-local {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-top: var(--sp-3);
  cursor: pointer;
}
.remember-local input {
  margin: 0;
  accent-color: var(--accent);
}
.ai-options,
.post-panel {
  display: flow-root;
}
.ai-options[inert],
.post-panel[inert] {
  height: 0;
  overflow: clip;
}
.post-panel .post-label {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.post-label label {
  flex: 1;
}
.post-label .optional {
  margin-left: var(--sp-2);
}
.post-panel textarea:read-only {
  color: var(--muted);
}
.post-label .icon-x {
  margin-block: calc(-1 * var(--sp-1));
}
.field-label {
  display: block;
  margin-bottom: var(--sp-2);
  font-size: var(--fs-sm);
  color: var(--fg-strong);
  font-weight: var(--fw-heading);
}
.optional {
  font-weight: 400;
  font-size: var(--fs-xs);
  color: var(--faint);
}
.input {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 0 var(--px-md);
  border-radius: var(--radius-md);
  background: var(--card-muted);
  color: var(--faint);
  transition:
    background var(--ease),
    box-shadow var(--ease);
}
.input:focus-within {
  background: var(--card);
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 4px var(--accent-soft);
}
.input input,
.input textarea {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: none;
  font: inherit;
  color: var(--fg);
}
.input input::placeholder,
.input textarea::placeholder {
  color: var(--faint);
}
.link-input {
  height: var(--h-md);
}
.textarea {
  position: relative;
  align-items: stretch;
  padding: var(--sp-3) var(--px-md) var(--sp-5);
}
.textarea textarea {
  resize: none;
  line-height: 1.6;
}
.count {
  position: absolute;
  right: var(--px-md);
  bottom: var(--sp-2);
  font-size: var(--fs-xs);
  color: var(--faint);
}
.share {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-sm);
  color: var(--muted);
}
.share-from {
  margin-left: auto;
  color: var(--faint);
}
.share .link {
  padding: 0;
  font-size: inherit;
}

/* ---- 整理方式：一排小胶囊；没选中浅灰底灰字，选中白底微浮、靛蓝字 ---- */
.modes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
}
.mode {
  font-weight: var(--fw-label);
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  border: 0;
  background: var(--card-muted);
  color: var(--muted);
}
.mode:hover:not(:disabled) {
  background: var(--hover);
}
.mode.on,
.mode.on:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}
.mode-summary {
  margin-left: var(--sp-2);
  color: var(--muted);
  font-size: var(--fs-xs);
  font-weight: 400;
}

.actions {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  justify-content: flex-end;
  margin-top: var(--sp-1);
}
.start {
  min-width: calc(6 * var(--sp-5));
  flex: none;
}
.service-hint {
  margin: 0 auto 0 0;
  color: var(--service-hint-color, var(--muted));
}
.service-hint.missing {
  --service-hint-color: var(--warn);
}
.service-hint .link {
  margin-left: var(--sp-2);
}
.muted-on-primary {
  margin-left: var(--sp-3);
  opacity: 0.7;
  font-size: var(--fs-xs);
  font-weight: 400;
}

/* ---- 处理中：主体小、四周留白多（设计稿 定稿-处理中-*.webp） ---- */
.proc-page {
  width: 100%;
  max-width: 820px;
}
</style>
