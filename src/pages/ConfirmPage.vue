<script setup lang="ts">
import OrganizeMenu from '../components/OrganizeMenu.vue'
import MediaSummary from '../components/MediaSummary.vue'
import { parseShareText, type ShareInfo } from '../core/shareText'
import { mediaSize, savedSupplement, type OrganizeSource, type Speech } from '../core/organize'
import type { Organization } from '../core/noteRecovery'
import { EditorState } from '@tiptap/pm/state'
import { Editor } from '@tiptap/vue-3'
import { vPress } from '../components/pressFeedback'
import {
  waveformEnvelope,
  waveformOutline,
  decodeTo16kMono,
  formatDuration,
  playbackTime,
  cueTime,
  rangeLabel,
  sameRange,
} from '../core/audio'
import { currentRow, transcriptRows } from '../core/transcript'
import { captureReference, frameSeconds, previewVideoFrames } from '../core/videoFrames'
import { FRAME_LINKS, verifiedFrameLinks } from '../core/frameLinks'
import { compatibleTime, groupFrames, locateFrames, type LocatedFrame } from '../editor/frameLinks'
import { closeHistory } from '@tiptap/pm/history'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useEditor, EditorContent } from '@tiptap/vue-3'
import {
  CircleAlert,
  Pencil,
  Folder,
  Video,
  Globe,
  Clock,
  FileText,
  Mic,
  CalendarDays,
  Image as ImageIcon,
  Link2,
  Trash2,
  ChevronLeft,
  ChevronRight,
  User,
  LoaderCircle,
  AudioLines,
  ImageOff,
  ExternalLink,
  Undo2,
} from '../components/icons'
import {
  type Config,
  type ServiceKind,
  addDomain,
  collectionSnapshot,
  annotationCss,
  checkDomainName,
  OTHER_DOMAIN_ID,
  notesRoot,
  storeLabel,
} from '../core/config'
import { writeImage as storeImage, writeImages } from '../shell/noteImages'
import { mediaSource as jobMediaSource, supplementSection, type Job, type PartialNote } from '../core/pipeline'
import {
  attachmentPrefix,
  folderOf,
  resolveAttachment,
  topFolder,
  originalArea,
  type SearchTarget,
} from '../core/library'
import { isLocalPath, keepBodyAttachments } from '../core/importNote'
import {
  buildMarkdown,
  MEDIA_SOURCE,
  hasAuthorList,
  INLINE_IMAGE_FILE_PREFIX,
  rebaseBodyAttachments,
  safeFileTitle,
  cutText,
  numberedNote,
  today,
  type NoteDraft,
  type Prompts,
  type NoteImage,
  type NoteMeta,
} from '../core/note'
import { checkImages, cropForSave, type Rect } from '../core/image'
import { imageFilePath, readImageHtml, rebaseImageHtml, addImageCaption } from '../core/imageMarkup'
import { saveFailure, type SaveFailure } from '../core/saveFailure'
import { createSourceMatcher, matchToSource } from '../core/sourceMatch'
import { HeadingReplay, showHeadingTimes } from '../editor/headingReplay'
import {
  clearEditRecovery,
  ensureSubfolder,
  noteDestination,
  readCover,
  readNotePicture,
  readVideoAttachment,
  openLink,
  openNote,
  revealNoteFile,
  saveEditRecovery,
  removeAttachment,
  saveConfig,
  saveNote,
  cleanReplacedAttachments,
  writeAttachment,
  writeClipboard,
  writeNote,
  type AttachmentsHome,
} from '../shell/tauri'
import { hasPrimaryModifier, isWindows, saveShortcut, systemFileManagerName, trashName } from '../shell/platform'
import type { NoteRecovery, RecoveryMedia } from '../core/noteRecovery'
import FileHandler from '@tiptap/extension-file-handler'
import { editorExtensions } from '../editor/extensions'
import { buildBlockBaseline, serializePreservingBlocks, type BlockBaseline } from '../editor/preserveMarkdown'
import { linkedBlockKey } from '../editor/linkedBlock'
import InfoTip from '../components/InfoTip.vue'
import NoteFind from '../components/NoteFind.vue'
import type { NoteMatch } from '../components/noteMatches'
import NoteProps from '../components/NoteProps.vue'
import SourcePanel from '../components/SourcePanel.vue'
import TranscriptPanel from '../components/TranscriptPanel.vue'
import OriginalImagePanel from '../components/OriginalImagePanel.vue'
import EditorToolbar from '../components/EditorToolbar.vue'
import { Camera, Check, Expand, Pause, Play, Plus, Volume, VolumeMute, X } from '../components/icons'
import CropDialog from '../components/CropDialog.vue'
import BodyImageView from '../editor/BodyImageView.vue'
import { useVideoLayout } from '../components/videoLayout'
import ImagePreviewDialog from '../components/ImagePreviewDialog.vue'
import NoticeDialog from '../components/NoticeDialog.vue'
import { dismiss, toast } from '../components/useToast'

/** 打开已有笔记修改（F22）：和确认页是同一个界面，保存时改原来的文件，不是新建 */
export interface EditInfo {
  mediaSize?: number | null
  appNote?: boolean
  attachments?: string[]
  /** 打开时的完整文件，保存前用于检查外部修改 */
  originalText: string
  fileId?: string | null
  assetsRevision?: string | null
  /** 笔记相对存放文件夹的路径 */
  path: string
  /** 文件名（不含 .md） */
  stem: string
  /** 原来的属性：类型、整理方式、来源、收藏日期这些界面上不改的，保存时原样写回 */
  meta: NoteMeta
  /** 正文前面的图片，保存时原样写回 */
  images: NoteImage[]
  /** 读不到的图片数，在图片的位置提示“图片文件不存在” */
  missing: number
  /** 笔记引用了附件，但收藏库最外层的附件文件夹不在 */
  attachmentsHome?: AttachmentsHome
}

const props = withDefaults(
  defineProps<{
    config: Config
    prompts?: Prompts
    job: Job
    videoFile?: File
    audioFile?: File
    existingTags: string[]
    edit?: EditInfo
    searchTarget?: SearchTarget
    active?: boolean
    recovery?: NoteRecovery
    recoveryMedia?: RecoveryMedia
    fileBlocked?: boolean
    recoveryPaused?: boolean
  }>(),
  {
    prompts: undefined,
    active: true,
    edit: undefined,
    searchTarget: undefined,
    recovery: undefined,
    recoveryMedia: undefined,
    videoFile: undefined,
    audioFile: undefined,
  },
)
/** 保存成功页要用的：笔记相对收藏库的路径、没写进去的图片（比如“第 2 张”），以及左边预览框的文字 */
export interface SavedNote {
  path: string
  failedImages: string[]
  partial?: PartialNote
  title: string
  summary: string
  text: string
}
/** edited：确认页改到一半的内容，由投放页存进草稿 */
const emit = defineEmits<{
  saved: [SavedNote]
  discard: []
  goSettings: [missing?: ServiceKind[]]
  edited: [NoteDraft]
  sourceChanged: [string]
  configChanged: [Config]
  updated: [string, string]
  organized: [string]
  fileConflict: []
  /** 撤销期内保存：等于确认用刚打开的版本 */
  acceptVersion: []
  back: []
  remove: []
  dirty: [boolean]
  restoreAttachments: [string]
}>()

const d = props.job.draft!
/** 从草稿恢复时接着上次改到的地方（F10） */
const start = props.job.edits ?? d
const savedTitle = ref(start.title.trim())
const form = reactive({
  title: start.title,
  domainId: start.domainId,
  tags: [...start.tags],
  keywords: [...start.keywords],
  collectionThought: start.collectionThought ?? '',
  summary: start.summary,
})
const created = props.edit?.meta.created || today()
// 编辑旧笔记时，转写附件和用户手动截取的图片都不能证明当初分析了哪些材料。
const organization = ref<Organization>()
const organizing = ref(false)
const reviewing = computed(() => !!organization.value && !organization.value.applied)
const oldTab = ref(false)
// 保存副本、部分成功或保存时仍有输入时，编辑器会继续使用刚写入的版本。
const savedOrganization = ref<Pick<Organization, 'mode' | 'mediaSource' | 'imageOnly' | 'original' | 'mediaRange'>>()
const activeOrganization = computed(() => organization.value ?? savedOrganization.value)
const noteMode = computed(() => activeOrganization.value?.mode ?? props.job.mode)
const mediaSource = computed(() =>
  activeOrganization.value
    ? activeOrganization.value.mediaSource
    : props.edit
      ? props.edit.meta.mediaSource
      : jobMediaSource(props.job),
)
const attachmentPicker = ref<HTMLInputElement>()
const inlineImagePicker = ref<HTMLInputElement>()
const inlineImages = new Map<string, { file: File; stored?: string; frame?: number }>(
  (props.recoveryMedia ?? props.job.draftMedia)?.inlineImages?.map(({ src, file, frame }) => [src, { file, frame }]),
)
const savedAttachments = ref([...(props.edit?.attachments ?? [])])
const pendingAttachments = ref<File[]>([])
const attachmentToRemove = ref<{ index: number; pending: boolean } | null>(null)

function pickAttachments(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  pendingAttachments.value.push(...Array.from(input.files ?? []))
  input.value = ''
}

function removeNoteAttachment() {
  const target = attachmentToRemove.value
  if (!target || saving.value) return
  const list = target.pending ? pendingAttachments.value : savedAttachments.value
  list.splice(target.index, 1)
  attachmentToRemove.value = null
}

async function openNoteAttachment(path: string) {
  if (!props.edit) return
  try {
    const rel = resolveAttachment(props.edit.path, path)
    if (!rel.startsWith('附件/')) throw new Error('附件路径不合法')
    await openNote(notesRoot(props.config), rel, false)
  } catch {
    toast('无法打开附件。', { kind: 'error' })
  }
}

async function revealMarkdown() {
  if (!props.edit) return
  try {
    await revealNoteFile(notesRoot(props.config), props.edit.path)
  } catch {
    toast(`无法在${systemFileManagerName}中显示这篇笔记。`, { kind: 'error' })
  }
}

const sourceLink = ref(props.edit?.meta.source ?? props.job.source ?? '')
const originalCredit = { platform: props.edit?.meta.platform ?? '', author: props.edit?.meta.author ?? '' }
const sourceCredit = ref(originalCredit)
const pastedShare = ref<ShareInfo>()
const sourceEdit = ref<string | null>(null)
const sourceChanged = computed(
  () => sourceEdit.value !== null && (sourceEdit.value.trim() !== sourceLink.value || !!pastedShare.value),
)
const sourceInput = ref<HTMLInputElement>()

function pasteSource(e: ClipboardEvent) {
  if (!props.edit) return
  const raw = e.clipboardData?.getData('text')?.trim()
  const info = raw && parseShareText(raw)
  if (!info || raw === info.url) return
  e.preventDefault()
  pastedShare.value = info
  sourceEdit.value = info.url
}
async function editSourceLink() {
  pastedShare.value = undefined
  sourceEdit.value = sourceLink.value
  await nextTick()
  sourceInput.value?.focus({ preventScroll: true })
  sourceInput.value?.setSelectionRange(0, 0)
  if (sourceInput.value) sourceInput.value.scrollLeft = 0
}

function applySourceLink() {
  if (sourceEdit.value === null) return
  if (sourceChanged.value) {
    let url = sourceEdit.value.trim()
    if (props.edit) {
      // 系统菜单可能只触发 input，没有 paste 事件。
      const parsed = parseShareText(url)
      const share = pastedShare.value?.url === url ? pastedShare.value : parsed?.url !== url ? parsed : undefined
      if (share) url = share.url
      const prior = sourceCredit.value
      const linked = !!prior.platform && parseShareText(sourceLink.value)?.platform === prior.platform
      const changed = url !== sourceLink.value
      sourceCredit.value = {
        platform: share?.platform || (changed && linked ? '' : prior.platform),
        author: hasAuthorList(props.edit.meta.extra)
          ? prior.author
          : share?.author || (changed && linked ? '' : prior.author),
      }
    }
    sourceLink.value = url
    if (!props.edit) emit('sourceChanged', sourceLink.value)
  }
  sourceEdit.value = null
  pastedShare.value = undefined
}

async function copySourceLink() {
  try {
    await writeClipboard(sourceLink.value)
    toast('来源链接已复制。')
  } catch {
    toast('未能复制来源链接。')
  }
}
async function openSourceLink() {
  try {
    await openLink(sourceLink.value)
  } catch {
    toast('无法打开来源链接。')
  }
}

const transcript = props.job.transcript ?? ''
// 重开时只信任本次整理返回的时间和画面。旧笔记没有记录时仍按原文对照。
const savedOriginal = computed(() => savedOrganization.value?.original ?? transcript)
const contrastText = computed(() => organization.value?.original ?? savedOriginal.value)
const savedRange = computed(() =>
  savedOrganization.value ? (savedOrganization.value.mediaRange ?? undefined) : props.job.mediaRange,
)
const mediaRange = computed(() =>
  organization.value?.mediaRange === undefined ? savedRange.value : (organization.value.mediaRange ?? undefined),
)
const mediaResult = computed(() => (props.edit ? organization.value : props.job))
const mediaPreview = computed(
  () =>
    !!contrastText.value &&
    (props.edit ? !!organization.value && !!retainedPath.value : !!(props.videoFile || props.audioFile)),
)
const frameTimes = computed(() => mediaResult.value?.frameTimes)
const frameLinks = computed(() =>
  props.job.type === '视频' && (props.videoFile || (organization.value && retainedPath.value))
    ? verifiedFrameLinks(FRAME_LINKS.parse(mediaResult.value?.frameLinks), frameTimes.value ?? [])
    : [],
)
const hasAssociations = computed(() => frameLinks.value.length > 0)
const originalFrames = shallowRef<LocatedFrame[]>([])
const keepPlayer = computed(() => mediaPreview.value || hasAssociations.value)
const extracting = computed(() => noteMode.value === '提取内容')
// 第一次整理时「原笔记」已包含当前正文或原图，不重复显示相同的对照。
const firstReview = computed(() => !!organization.value && !savedOrganization.value && props.job.mode === '本地收藏')
const imageCompare = computed(
  () =>
    (!firstReview.value || extracting.value) &&
    (extracting.value || (props.edit && noteMode.value !== '本地收藏')) &&
    comparisonImages.value.length > 0,
)
// 提取内容可以临时对照原稿，但保存时仍只保留用户确认的正文。
const keepTranscript = computed(
  () => !extracting.value && props.job.mode !== '导入笔记' && !!contrastText.value && !imageCompare.value,
)
const textCompare = computed(
  () =>
    mediaPreview.value ||
    keepTranscript.value ||
    (!!props.edit && !!contrastText.value && !imageCompare.value && (!firstReview.value || isMedia.value)),
)
const imageResults = computed(() => new Map(organization.value?.imageResults?.map((image) => [image.index, image])))
function pictureCaption(index: number) {
  if (!props.edit) return d.image_captions[index] ?? ''
  return savedFrames.value[index]?.caption || imageResults.value.get(index)?.caption || ''
}
const imageTexts = computed(() => {
  if (!organization.value?.imageResults?.some((image) => image.text !== undefined))
    return props.job.draft?.image_texts ?? []
  return pics.map((pic, i) => imageResults.value.get(pic.noteImageIndex ?? i)?.text ?? '')
})
const alignedImages = computed(() => imageTexts.value.length === pics.length)
const missingImages = computed(() =>
  comparisonImages.value.flatMap(({ text, originalIndex }) => (text.trim() ? [] : [originalIndex + 1])),
)
const missingImagesText = computed(() => {
  if (!extracting.value || (props.edit && !organization.value?.imageResults) || !imageCompare.value) return ''
  if (!alignedImages.value) return '识别结果未按图片完整分开，请对照原图核对正文。'
  const list = missingImages.value
  if (!list.length) return ''
  return `第 ${list.join('、')} 张没有识别到文字；其他图片的文字仍可编辑和保存。`
})

// ---------------- 图片（F29）----------------
// 图片放在正文前面，按裁剪框显示；悬停时可以调整裁剪或恢复原图
const videoWithoutText = props.job.type === '视频' && props.job.mode === '视觉收藏' && props.job.transcript === ''
const videoPanel = ref(
  !mediaPreview.value && (videoWithoutText || props.job.frameTimes !== undefined) && !!props.videoFile && !props.edit,
)
const videoPlayer = ref<HTMLVideoElement>()
const audioPlayer = ref<HTMLAudioElement>()
const playerEl = computed(() => audioPlayer.value ?? videoPlayer.value)
const initialAudioUrl = mediaPreview.value && props.audioFile ? URL.createObjectURL(props.audioFile) : ''
const recordingUrl = ref('')
const audioUrl = computed(() => initialAudioUrl || (mediaPreview.value ? recordingUrl.value : ''))
const speed = ref(1)
const RATES = [0.75, 1, 1.25, 1.5, 2]
const playbackFailed = ref(false)
const videoUrl = ref(props.videoFile ? URL.createObjectURL(props.videoFile) : '')
const videoLoadError = ref(false)
const videoFrames = ref<RecoveryMedia['frames']>([])
const addedTimes = computed(() => new Set(videoFrames.value.map((frame) => frame.sourceTime)))
const removedFrames = ref<number[]>([])
const askKeepVideo = ref(false)
const KEEP_VIDEO = 'keep-original-video'
function keptVideoLastTime() {
  try {
    return localStorage.getItem(KEEP_VIDEO) === '1'
  } catch {
    return false
  }
}
const keepVideo = ref(keptVideoLastTime())
const capturing = ref(false)
const zoomFrame = ref('')
let previewOrigin: HTMLElement | undefined
function openPreview(url: string, event: MouseEvent) {
  const target = event.currentTarget
  previewOrigin = target instanceof HTMLElement ? target : undefined
  zoomFrame.value = url
}
const removedDraftPictures = ref<number[]>([...(props.job.draftMedia?.removed ?? [])])
const frameToDelete = ref<{ saved: boolean; index: number; picture?: boolean } | null>(null)

function addVideoFrame(frame: RecoveryMedia['frames'][number]) {
  pics.push({ file: frame.file, noteImageIndex: -1, width: frame.displayWidth, crop: frame.crop ?? undefined })
  picUrls.push(URL.createObjectURL(frame.file))
  naturals.value.push({ w: frame.width, h: frame.height })
  videoFrames.value.push(frame)
}

function askPictureDelete(index: number) {
  const picture = pics[index]
  const added = videoFrames.value.findIndex((frame) => frame.file === picture.file)
  frameToDelete.value =
    added >= 0
      ? { saved: false, index: added }
      : props.edit
        ? { saved: true, index: picture.noteImageIndex ?? index, picture: true }
        : { saved: false, index, picture: true }
}

function confirmFrameDelete() {
  const target = frameToDelete.value
  if (target && !saving.value) {
    if (target.saved) removedFrames.value.push(target.index)
    else if (target.picture) removedDraftPictures.value.push(target.index)
    else videoFrames.value.splice(target.index, 1)
  }
  frameToDelete.value = null
}
const expandedVideo = ref<HTMLDialogElement>()
const videoExpanded = ref(false)
function closeExpandedVideo() {
  if (expandedVideo.value?.open) return
  stopVideoMotion()
  videoExpanded.value = false
}
async function dismissVideo(event: Event) {
  if (isWindows) {
    event.preventDefault()
    // WebView2 的 close 事件晚于弹窗隐藏，先把播放器移回侧栏，避免中间尺寸为零。
    stopVideoMotion()
    videoExpanded.value = false
    await nextTick()
  }
  expandedVideo.value?.close()
}
function videoToast(text: string, error = false) {
  toast(text, { kind: error ? 'error' : 'ok' })
}
const muted = ref(false)
const volume = ref(1)
async function expandVideo() {
  if (isWindows) {
    videoExpanded.value = true
    await nextTick()
  }
  expandedVideo.value?.showModal()
  if (!isWindows) videoExpanded.value = true
}
function changeVolume(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return
  volume.value = event.target.valueAsNumber
  if (playerEl.value) playerEl.value.volume = volume.value
  if (volume.value > 0) muted.value = false
}
const playTime = ref(0)
const playDuration = ref(0)
// 选段时末尾不足一秒也能选中。总时长沿用新增页的刻度，跳转仍按原始秒数。
const clockDuration = computed(() => (mediaRange.value ? Math.ceil(playDuration.value) : playDuration.value))
const rows = computed(() =>
  mediaPreview.value
    ? transcriptRows(contrastText.value, mediaResult.value?.timing, playbackFailed.value ? 0 : playDuration.value)
    : [],
)
const timed = computed(() => rows.value.flatMap((r, index) => (r.cue ? [{ ...r, index }] : [])))
// 起声前留一点余量，点句首后立即标出目标句。
const REPLAY_LEAD = 0.06
const current = computed(() => timed.value[currentRow(timed.value, playTime.value + REPLAY_LEAD)]?.index)
const playbackPercent = computed(() => (playDuration.value ? (100 * playTime.value) / playDuration.value : 0) + '%')
const transcription = ref<InstanceType<typeof TranscriptPanel>>()
const marks = computed(() =>
  (frameTimes.value ?? []).filter((t) => Number.isFinite(t) && t >= 0 && t <= playDuration.value),
)
const videoAspect = ref(16 / 9)
const { referencesOpen, leaving, toggleReferences, stop: stopVideoMotion } = useVideoLayout(videoPlayer, videoAspect)
if (mediaPreview.value && frameTimes.value?.length) referencesOpen.value = true
const showFrames = computed(() => videoPanel.value || videoExpanded.value)
const selectedFrame = ref<number>()
const seeAllFrames = ref(false)
const frameDetails = ref<HTMLElement>()
const previews = ref<Record<number, string>>({})
const showPreviews = computed(() => referencesOpen.value || selectedFrame.value !== undefined)
watch([showPreviews, showFrames, videoUrl, marks], async ([open, panel, url, times], previous, onCleanup) => {
  if (url !== previous[2]) previews.value = {}

  if (!open || !panel || !url || !times.length || typeof OffscreenCanvas === 'undefined') return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const missing = times.filter((time) => !previews.value[time])
    if (!missing.length) return
    await previewVideoFrames(url, missing, controller.signal, (time, data) => {
      previews.value[time] = data
    })
  } catch {
    // 缩略图不可用时仍可按时间定位原视频。
  }
})
const previousMark = computed(() => marks.value.filter((t) => t < playTime.value - 0.05).at(-1))
const nextMark = computed(() => marks.value.find((t) => t > playTime.value + 0.05))
function jumpToMark(time?: number) {
  const player = videoPlayer.value
  if (!player || time === undefined) return
  player.pause()
  player.currentTime = time
  playTime.value = time
  if (videoExpanded.value && referencesOpen.value) {
    nextTick(() =>
      expandedVideo.value
        ?.querySelector('.reference-frame[aria-current=true]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
  }
}

function loadMetadata() {
  const player = playerEl.value
  if (!player) return
  playDuration.value = Number.isFinite(player.duration) ? player.duration : 0
  const start = mediaRange.value?.start ?? 0
  if ((start || organization.value) && start < playDuration.value) player.currentTime = start
  playTime.value = player.currentTime
  playbackFailed.value = false
  if (player instanceof HTMLVideoElement && player.videoHeight > 0)
    videoAspect.value = player.videoWidth / player.videoHeight
}
const playing = ref(false)
function frameLabel(caption: string) {
  return caption.replace(/^0(?=\d:\d{2}$)/, '')
}
function seekFrame(caption: string) {
  const parts = caption.match(/^(\d+):(\d{2})$/)
  if (parts && videoPlayer.value) {
    videoPlayer.value.currentTime = Number(parts[1]) * 60 + Number(parts[2])
    playTime.value = videoPlayer.value.currentTime
  }
}
function seekFromSlider(event: Event) {
  if (event.target instanceof HTMLInputElement && playerEl.value) {
    playerEl.value.currentTime = event.target.valueAsNumber
    playTime.value = playerEl.value.currentTime
    clearLink()
  }
}
function play(player: HTMLMediaElement) {
  void player.play().catch((error) => {
    if (!disposed && error?.name !== 'AbortError') {
      if (savedAudio.value) playbackFailed.value = true
      else videoToast(`无法播放${props.job.type}。`, true)
    }
  })
}
function replay(time: number) {
  const player = playerEl.value
  if (!player || time >= playDuration.value || playbackFailed.value) return
  clearLink()
  player.currentTime = Math.max(0, time - REPLAY_LEAD)
  playTime.value = player.currentTime
  play(player)
}
function togglePlayback() {
  const player = playerEl.value
  if (!player) return
  if (player.paused) play(player)
  else player.pause()
}
let disposed = false
const videoLoading = new AbortController()
let videoRead: Promise<Blob> | undefined

function releaseVideoPlayer() {
  const player = videoPlayer.value
  if (!isWindows || !player) return
  player.removeAttribute('src')
  player.load()
  playing.value = false
}

function switchFromVideo(compare: boolean) {
  oldTab.value = false
  if (!keepPlayer.value) releaseVideoPlayer()
  videoPanel.value = false
  setComparing(compare)
}

function confirmVideoSave() {
  askKeepVideo.value = false
  try {
    localStorage.setItem(KEEP_VIDEO, keepVideo.value ? '1' : '0')
  } catch {
    // 记不住时，下次按没有勾选处理。
  }
  void save(keepVideo.value)
}

function showVideo() {
  oldTab.value = false
  setComparing(false)
  videoPanel.value = true
  return loadSavedVideo()
}
async function loadSavedVideo() {
  const edit = props.edit
  if (edit && savedVideo.value && !videoUrl.value && !videoLoadError.value) {
    try {
      const path = resolveAttachment(edit.path, savedVideo.value)
      videoRead ??= readVideoAttachment(notesRoot(props.config), path, videoLoading.signal)
      const blob = await videoRead
      if (!disposed && !videoUrl.value) videoUrl.value = URL.createObjectURL(blob)
    } catch {
      if (!disposed) videoLoadError.value = true
    } finally {
      videoRead = undefined
    }
  }
}

async function captureVideoFrame(referenceTime?: number, related?: LocatedFrame) {
  const video = videoPlayer.value
  if (
    !video ||
    capturing.value ||
    saving.value ||
    (!related && referenceTime !== undefined && addedTimes.value.has(referenceTime))
  )
    return
  const before = related ? editor.value?.view.state.doc : undefined
  capturing.value = true
  try {
    if (referenceTime !== undefined) {
      await captureReference(videoUrl.value, referenceTime, videoLoading.signal, async (frame) => {
        const result = await readFrame(frame, video, referenceTime)
        if (!result) return
        if (!related) return addCapturedFrame(result)
        if (!props.active || saving.value) return
        if (before !== editor.value?.view.state.doc || !frameGroups.value.some((g) => g.items.includes(related))) {
          videoToast('正文已更改，请重新选择画面。', true)
          return
        }
        insertInlineImages([result.file], framePosition(related), related)
      })
      return
    }
    video.pause()
    const result = await readFrame(video, video)
    if (result) addCapturedFrame(result)
  } catch {
    if (!disposed) videoToast('无法截取当前画面，请重试。', true)
  } finally {
    capturing.value = false
  }
}

function addCapturedFrame(frame: RecoveryMedia['frames'][number]) {
  addVideoFrame(frame)
  videoToast('截取成功。')
}

async function readFrame(video: HTMLVideoElement, player: HTMLVideoElement, referenceTime?: number) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('未找到画布')
  const sourceTime = video.currentTime
  const deadline = Date.now() + 3000
  while (true) {
    if (disposed || videoPlayer.value !== player) return
    if (Math.abs(video.currentTime - (referenceTime ?? sourceTime)) > 0.05) {
      videoToast('视频位置已改变，请重新添加。', true)
      return
    }
    if (!video.seeking && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      context.drawImage(video, 0, 0)
      // WebKit 可能在 seeked 之后才交出解码画面。只看透明度，黑场也是有效画面。
      if (
        [0.5, 0.25, 0.75].some(
          (p) => context.getImageData(Math.floor(canvas.width * p), Math.floor(canvas.height * p), 1, 1).data[3],
        )
      )
        break
    }
    if (Date.now() >= deadline) {
      videoToast('视频还没定位完成，请重试。', true)
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('未生成画面')
  if (!disposed && videoPlayer.value === player) {
    const file = new File([blob], '画面.png', { type: 'image/png' })
    return {
      file,
      caption: cueTime(sourceTime),
      sourceTime: referenceTime ?? marks.value.find((time) => Math.abs(time - sourceTime) < 0.01) ?? sourceTime,
      width: canvas.width,
      height: canvas.height,
    }
  }
}

// 正文与侧栏复用同一张图片，添加时保留已有缩略图的节点和焦点。
const frameUrls = computed(() => {
  const byFile = new Map(pics.map((p, i) => [p.file, picUrls[i]]))
  return videoFrames.value.map((frame) => byFile.get(frame.file))
})
onBeforeUnmount(() => {
  disposed = true
  videoLoading.abort()
  releaseVideoPlayer()
  if (initialAudioUrl) URL.revokeObjectURL(initialAudioUrl)
  if (recordingUrl.value) URL.revokeObjectURL(recordingUrl.value)
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value)
  savedFrameUrls.forEach((url) => URL.revokeObjectURL(url))
})

const pics = reactive([...(props.job.images ?? [])])
let savedImages = props.edit?.images.map((img) => ({ ...img })) ?? []
let savedCrops = pics.map((p) => (p.crop ? { ...p.crop } : null))
let savedCover = props.edit?.meta.cover ?? ''
let savedTranscript = props.edit?.meta.transcript
const savedVideo = ref(props.edit?.meta.video)
const savedAudio = ref(props.edit?.meta.audio)
const savedMedia = computed(() => (props.job.type === '音频' ? savedAudio.value : savedVideo.value))
let savedFileContent = props.edit?.originalText ?? ''
let savedFrontmatterText = props.edit?.meta.originalText
let savedFrontmatterDraft = props.edit?.meta.originalDraft
const picUrls = pics.map((p) => URL.createObjectURL(p.file))
function pictureVisible(i: number) {
  const p = pics[i]
  if (removedDraftPictures.value.includes(i)) return false
  const index = p.noteImageIndex ?? i
  if (props.job.type !== '视频') return !props.edit || (index >= 0 && !removedFrames.value.includes(index))
  return index === -1
    ? videoFrames.value.some((frame) => frame.file === p.file)
    : !removedFrames.value.includes(index) && !!savedFrames.value[index]
}
const comparisonImages = computed(() =>
  props.job.type === '图片'
    ? pics.flatMap((p, i) =>
        pictureVisible(i)
          ? [
              {
                originalIndex: i,
                url: picUrls[i],
                name: p.file.name,
                region: p.region ?? null,
                text: imageTexts.value[i] ?? '',
              },
            ]
          : [],
      )
    : [],
)
const savedFrameUrls = reactive(
  new Map(
    pics.flatMap((pic, i) => {
      const path = savedImages[pic.noteImageIndex ?? i]?.path
      return path ? [[path, picUrls[i]] as const] : []
    }),
  ),
)
const savedFrames = ref(savedImages)
/** 读不到文件的已存图片：在原位置显示“图片文件不存在”，可一次删掉 */
const missingFrames = computed(() =>
  props.edit
    ? savedFrames.value.flatMap((_, i) =>
        pics.some((p) => p.noteImageIndex === i) || removedFrames.value.includes(i) ? [] : [i],
      )
    : [],
)
/** 正文里读不到文件的图片（按图片地址记），和顶部图片一起算失效图片 */
const missingInline = reactive(new Set<string>())
const missingCount = computed(() => missingFrames.value.length + missingInline.size)
const missingLabel = () =>
  props.edit?.attachmentsHome?.kind === 'moved'
    ? '附件文件夹不在原处'
    : props.edit?.attachmentsHome
      ? '附件文件夹不见了'
      : '图片文件不存在'
/** 附件文件夹不在原处时，打开笔记先弹窗说明；关掉后不再弹 */
const attachDialogClosed = ref(false)
function removeMissingFrames() {
  removedFrames.value.push(...missingFrames.value)
  const current = editor.value
  if (current && missingInline.size) {
    const spots: [number, number][] = []
    current.state.doc.descendants((node, pos) => {
      if (node.type.name === 'image' && missingInline.has(node.attrs.src)) spots.push([pos, node.nodeSize])
    })
    const tr = current.state.tr
    for (const [pos, size] of spots.reverse()) tr.delete(pos, pos + size)
    current.view.dispatch(tr)
    missingInline.clear()
  }
  attachDialogClosed.value = true
}
const frameCount = computed(() => savedFrames.value.length - removedFrames.value.length + videoFrames.value.length)
const naturals = ref(pics.map(() => ({ w: 0, h: 0 })))
function onPicLoad(i: number, e: Event) {
  const el = e.target as HTMLImageElement
  naturals.value[i] = { w: el.naturalWidth, h: el.naturalHeight }
}
const DEFAULT_PIC_WIDTH = 280
const DEFAULT_PIC_HEIGHT = 180
function defaultPicWidth({ w, h }: { w: number; h: number }): number | undefined {
  return w > 0 && h > 0 ? Math.max(1, Math.round(Math.min(DEFAULT_PIC_WIDTH, (DEFAULT_PIC_HEIGHT * w) / h))) : undefined
}
/** 用定位把图片裁成框里的那一块：容器按框的比例，图片按“整张 / 框”放大并移位 */
function cropView(i: number) {
  const n = naturals.value[i]
  const c: Rect = pics[i].crop ?? { x: 0, y: 0, w: n.w, h: n.h }
  if (!n.w || !c.w || !c.h) return { box: {}, fig: {}, img: { position: 'static' as const, width: '100%' } }
  return {
    box: { aspectRatio: `${c.w} / ${c.h}` },
    fig: {
      width:
        'min(100%, ' +
        (pics[i].zoom ? ((pics[i].width ?? c.w) * pics[i].zoom) / 100 : (pics[i].width ?? defaultPicWidth(c))) +
        'px)',
    },
    img: {
      width: `${(n.w / c.w) * 100}%`,
      height: `${(n.h / c.h) * 100}%`,
      left: `${(-c.x / c.w) * 100}%`,
      top: `${(-c.y / c.h) * 100}%`,
    },
  }
}
// 拖动只改变排版宽度；pointer capture 保证移出图片后仍可结束，不注册全局监听。
const MIN_PIC_WIDTH = 96
let resize:
  | {
      index: number
      pointerId: number
      x: number
      y: number
      ratio: number
      width: number
      original?: number
      zoom?: number
    }
  | undefined
function setPicWidth(i: number, element: HTMLElement, width: number) {
  const max = element.parentElement?.clientWidth ?? 0
  if (!max) return
  pics[i].width = Math.round(Math.min(max, Math.max(Math.min(MIN_PIC_WIDTH, max), width)))
  pics[i].zoom = undefined
  rememberEdits()
  void nextTick(updateLink)
}
function startResize(i: number, event: PointerEvent) {
  if (event.button !== 0 || !(event.currentTarget instanceof HTMLButtonElement)) return
  const button = event.currentTarget
  const figure = button.closest<HTMLElement>('.pic')
  if (!figure) return
  button.focus({ preventScroll: true })
  resize = {
    index: i,
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    ratio: (pics[i].crop?.w ?? naturals.value[i].w) / (pics[i].crop?.h ?? naturals.value[i].h) || 1,
    width: figure.getBoundingClientRect().width,
    original: pics[i].width,
    zoom: pics[i].zoom,
  }
  button.setPointerCapture(event.pointerId)
}
function moveResize(event: PointerEvent) {
  if (!resize || resize.pointerId !== event.pointerId || !(event.currentTarget instanceof HTMLElement)) return
  const figure = event.currentTarget.closest<HTMLElement>('.pic')
  const dx = event.clientX - resize.x
  const dy = (event.clientY - resize.y) * resize.ratio
  if (figure) setPicWidth(resize.index, figure, resize.width + (Math.abs(dx) >= Math.abs(dy) ? dx : dy))
}
function endResize(event: PointerEvent) {
  if (!resize || resize.pointerId !== event.pointerId) return
  if (event.type === 'pointercancel') resetPicWidth(resize.index, resize.original, resize.zoom)
  resize = undefined
}
function resetPicWidth(i: number, width?: number, zoom?: number) {
  pics[i].width = width
  pics[i].zoom = zoom
  rememberEdits()
  void nextTick(updateLink)
}
function resetPicture(i: number) {
  pics[i].crop = null
  resetPicWidth(i)
}
function resizeKey(i: number, event: KeyboardEvent) {
  if (event.isComposing || !(event.currentTarget instanceof HTMLElement)) return
  const figure = event.currentTarget.closest<HTMLElement>('.pic')
  if (!figure) return
  if (event.key === 'Escape' && resize) {
    event.preventDefault()
    event.stopPropagation()
    resetPicWidth(resize.index, resize.original, resize.zoom)
    resize = undefined
    return
  }
  const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
  if (!direction) return
  event.preventDefault()
  setPicWidth(i, figure, (pics[i].width ?? figure.getBoundingClientRect().width) + direction * 10)
}
const sameRect = (a?: Rect | null, b?: Rect | null) =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
const cropNote = computed(() => {
  const p = pics[0]
  if (!p?.autoCrop) return ''
  if (sameRect(p.crop, p.autoCrop)) return '已自动裁去截图状态栏和空白边缘'
  return p.crop ? '已应用手动裁剪' : '已恢复原图'
})
const cropping = ref<number | null>(null)
const pictureMenu = ref<number | null>(null)
const copyingPicture = ref(false)
function openPictureMenu(index: number, event: MouseEvent) {
  if (!(event.currentTarget instanceof HTMLElement)) return
  const figure = event.currentTarget
  const trigger = figure.querySelector<HTMLButtonElement>('.pic-menu')
  if (trigger && getComputedStyle(trigger).display !== 'none') trigger.focus({ preventScroll: true })
  else figure.querySelector<HTMLButtonElement>('.pic-tools button')?.focus({ preventScroll: true })
  pictureMenu.value = index
}

function leavePictureMenu(event: FocusEvent) {
  if (!(event.currentTarget instanceof HTMLElement)) return
  if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
    pictureMenu.value = null
  }
}

function closePictureMenu(event: Event) {
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.closest('.pic')?.querySelector<HTMLButtonElement>('.pic-menu')?.focus({ preventScroll: true })
  }
  pictureMenu.value = null
}

async function copyPicture(index: number) {
  const { file, crop } = pics[index]
  await copyImage(file, crop ?? null)
}
/** 顶部图片和正文图片共用的复制：按当前裁剪范围转成 PNG 放进剪贴板 */
async function copyImage(source: Blob, crop: Rect | null) {
  if (copyingPicture.value) return
  copyingPicture.value = true
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': cropForSave(source, crop, 'image/png') })])
    if (!disposed) toast('图片已复制。')
  } catch {
    if (!disposed) toast('无法复制图片，请重试。', { kind: 'error' })
  } finally {
    copyingPicture.value = false
  }
}
// 正文图片的裁剪：沿用同一个裁剪框；裁好的图当作新插入的正文图片，保存时写进附件
const bodyCrop = ref<{ url: string; blob: Blob; resolve: (src: string | null) => void } | null>(null)
function cropBodyImage(blob: Blob) {
  return new Promise<string | null>((resolve) => {
    bodyCrop.value = { url: URL.createObjectURL(blob), blob, resolve }
  })
}
async function finishBodyCrop(rect: Rect | null) {
  const current = bodyCrop.value
  if (!current) return
  bodyCrop.value = null
  URL.revokeObjectURL(current.url)
  if (!rect) return current.resolve(null)
  try {
    const type = current.blob.type || 'image/png'
    const cropped = await cropForSave(current.blob, rect)
    const ext = type === 'image/jpeg' ? '.jpg' : `.${type.split('/')[1] ?? 'png'}`
    const src = `附件/${INLINE_IMAGE_FILE_PREFIX}${crypto.randomUUID()}${ext}`
    const frame = Array.from(inlineImages.values()).find((image) => image.file === current.blob)?.frame
    inlineImages.set(src, { file: new File([cropped], `裁剪${ext}`, { type }), frame })
    current.resolve(src)
  } catch {
    toast('无法裁剪这张图片，请重试。', { kind: 'error' })
    current.resolve(null)
  }
}

function onCropDone(crops: (Rect | null)[]) {
  crops.forEach((c, i) => (pics[i].crop = c))
  cropping.value = null
  rememberEdits()
}

async function loadInlineImage(src: string, wiki = false) {
  const local = !wiki && inlineImages.get(src)
  if (local) return local.file
  if (!isLocalPath(src)) return
  if (!props.edit || /^[a-z]:[\\/]|^[/\\]/i.test(src)) {
    missingInline.add(src)
    throw new Error('图片未加载')
  }
  const root = notesRoot(props.config)
  const opened = resolveAttachment(openedPath, imageFilePath(src))
  const path = wiki ? src : opened.startsWith('附件/') ? opened : resolveAttachment(props.edit.path, imageFilePath(src))
  try {
    const blob =
      !wiki && path.startsWith('附件/')
        ? await readCover(root, path)
        : await readNotePicture(root, props.edit.path, path, wiki)
    missingInline.delete(src)
    return blob
  } catch (error) {
    missingInline.add(src)
    throw error
  }
}

// ---- 粘贴排版后的「仅粘贴文本，不排版 Markdown」：放在正文容器里贴着刚贴进来那段的末尾；
// 随着正文一起滚动、不会盖住顶部标题栏，靠右时自动折到下方右对齐，继续打字、点别处或 12 秒后消失 ----
const bodyWrap = ref<HTMLElement>()
const pasteUndoEl = ref<HTMLButtonElement>()
const pasteUndo = ref<{ x: number; y: number; atBlock: boolean; revert: () => boolean } | null>(null)
let pasteUndoTimer: number | undefined
let pasteUndoListenTimer: number | undefined
/** 按钮停留多久；鼠标放在上面时不计时，移开后重新计时 */
const PASTE_UNDO_MS = 12000
function holdPasteUndo() {
  window.clearTimeout(pasteUndoTimer)
}
function releasePasteUndo() {
  window.clearTimeout(pasteUndoTimer)
  if (pasteUndo.value) pasteUndoTimer = window.setTimeout(hidePasteUndo, PASTE_UNDO_MS)
}
/** 按当前位置重新摆按钮（窗口变窄重排、流程图画完块变高时调用） */
let placePasteUndo: (() => void) | undefined
let pasteUndoResize: ResizeObserver | undefined
function hidePasteUndo() {
  window.clearTimeout(pasteUndoTimer)
  window.clearTimeout(pasteUndoListenTimer)
  pasteUndoResize?.disconnect()
  pasteUndoResize = undefined
  editor.value?.off('update', hidePasteUndo)
  editor.value?.off('selectionUpdate', hidePasteUndo)
  placePasteUndo = undefined
  if (pasteUndo.value) pasteUndo.value = null
}
function showPasteUndo(revert: () => boolean, at: number, block: boolean) {
  const e = editor.value
  if (!e) return
  hidePasteUndo()
  // 坐标相对 .body-wrap 计算（按钮用 position: absolute 放进正文流里，滚出可视区时自然被纸面裁掉，不盖顶栏）。
  // 每次都按位置重新找那一块：流程图贴完会重建一次，旧的元素已经不在页面上
  placePasteUndo = () => {
    const wrap = bodyWrap.value?.getBoundingClientRect()
    if (!wrap) return
    const dom = block ? (e.view.nodeDOM(at) as HTMLElement | null) : null
    if (dom) {
      const r = dom.getBoundingClientRect()
      const x = Math.min(wrap.width, Math.max(0, r.right - wrap.left))
      pasteUndo.value = { x, y: r.bottom - wrap.top + 4, atBlock: true, revert }
    } else {
      const c = e.view.coordsAtPos(at)
      const width = pasteUndoEl.value?.offsetWidth || 236
      const rightX = c.right - wrap.left + 8
      if (rightX + width <= wrap.width) {
        pasteUndo.value = { x: Math.max(0, rightX), y: c.top - wrap.top - 2, atBlock: false, revert }
      } else {
        // 靠右放不下时落到当前行下方并右对齐正文容器，避免伸出右侧栏或窗口外
        pasteUndo.value = { x: wrap.width, y: c.bottom - wrap.top + 4, atBlock: true, revert }
      }
    }
  }
  // 贴得多时把贴进来的最后一块滚进视野，并给下面的按钮留出位置；
  // 流程图贴完才画出来、块会变高，所以刚贴完的一小会儿里块变大就再滚一次
  const revealUntil = Date.now() + 1500
  const reveal = () => {
    const last = block ? (e.view.nodeDOM(at) as HTMLElement | null) : null
    if (!last || Date.now() > revealUntil) return
    last.style.scrollMarginBottom = '48px'
    last.scrollIntoView({ block: 'nearest' })
    last.style.scrollMarginBottom = ''
  }
  placePasteUndo()
  reveal()
  if (typeof ResizeObserver !== 'undefined') {
    pasteUndoResize = new ResizeObserver(() => {
      reveal()
      placePasteUndo?.()
    })
    pasteUndoResize.observe(e.view.dom)
  }
  // 粘贴后编辑器还会自己补一两步整理，等它们过去再开始听「继续打字、点别处」
  pasteUndoListenTimer = window.setTimeout(() => {
    if (!pasteUndo.value || editor.value !== e) return
    e.on('update', hidePasteUndo)
    e.on('selectionUpdate', hidePasteUndo)
  })
  pasteUndoTimer = window.setTimeout(hidePasteUndo, PASTE_UNDO_MS)
}
function undoPasteFormat() {
  const current = pasteUndo.value
  hidePasteUndo()
  if (current && !current.revert()) toast('粘贴后正文又改过，没法改为原文。', { kind: 'error' })
}
onBeforeUnmount(hidePasteUndo)

let frameUndo: number | undefined
function hideFrameUndo() {
  if (frameUndo !== undefined) dismiss(frameUndo)
  frameUndo = undefined
}
onBeforeUnmount(hideFrameUndo)
watch(() => props.active, hideFrameUndo)

// 编辑已有音视频时，时间戳和画面可能在编辑器创建之后才到达。
const canLinkMedia =
  hasAssociations.value ||
  !!(mediaPreview.value && props.job.timing?.length) ||
  !!(props.edit && ['视频', '音频'].includes(props.job.type))
const editor = useEditor({
  extensions: [
    ...(canLinkMedia ? [HeadingReplay] : []),
    ...editorExtensions(
      loadInlineImage,
      {
        view: BodyImageView,
        open: openPreview,
        copy: (blob) => void copyImage(blob, null),
        crop: cropBodyImage,
        missingLabel,
        frameAt: canLinkMedia ? bodyFrameAt : undefined,
      },
      // 粘贴的 Markdown 排好版后，在这段末尾放「改为原文」
      (revert, at, block) => showPasteUndo(revert, at, block),
    ),
    // 官方文件处理扩展：拖入和粘贴的图片都插到对应位置；新笔记先放在内存里，保存时一起写进附件
    FileHandler.configure({
      consumePasteEvent: true,
      onDrop: (_editor, files, pos) => insertInlineImages(files, pos),
      onPaste: (_editor, files) => insertInlineImages(files),
    }),
  ],
  content: start.body,
  contentType: 'markdown',
  editorProps: {
    handleDOMEvents: {
      keydown: (_view, event) => {
        if (event.key !== 'Escape') return false
        onKey(event)
        return event.defaultPrevented
      },
      dragover: (_view, event) => {
        if (!event.dataTransfer?.types.includes('Files')) return false
        event.preventDefault()
        event.dataTransfer.dropEffect = saving.value ? 'none' : 'copy'
        return false
      },
    },
  },
  onUpdate: () => {
    hideFrameUndo()
    bodyTick.value++
    rememberEdits()
  },
})

function insertInlineImages(files: File[], position = editor.value?.state.selection.to, related?: LocatedFrame) {
  const current = editor.value
  if (saving.value || !current?.isEditable || position === undefined || !files.length) return
  const { accepted, rejected } = checkImages(0, files)
  if (rejected.length) toast(`${rejected[0].name}：${rejected[0].reason}`, { kind: 'error' })
  if (!accepted.length) return
  const blocks = accepted.map((file) => {
    const ext = /\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? ''
    const src = `附件/${INLINE_IMAGE_FILE_PREFIX}${crypto.randomUUID()}${ext}`
    const alt = file.name.slice(0, file.name.length - ext.length).replace(/[[\]\\\r\n]/g, '')
    inlineImages.set(src, { file, frame: related?.frame })
    return { type: 'paragraph', content: [{ type: 'image', attrs: { src, alt, source: `![${alt}](${src})` } }] }
  })
  if (related) {
    // 独立的撤销步骤，不能连同上一段打字或另一张图片一起撤销。
    const { state, view } = current
    const paragraph = state.schema.nodeFromJSON(blocks[0])
    const tr = closeHistory(state.tr).insert(position, paragraph)
    if (tr.docChanged) {
      view.dispatch(tr)
      view.dispatch(closeHistory(view.state.tr))
      showInserted(related.frame)
      const doc = view.state.doc
      frameUndo = toast('已插入正文。', {
        action: {
          label: '撤销',
          run: () => {
            if (!current.isDestroyed && props.active && !saving.value && current.view.state.doc === doc)
              current.commands.undo()
          },
        },
      })
      return
    }
  } else if (current.chain().insertContentAt(position, blocks).focus().run()) return
  for (const block of blocks) inlineImages.delete(block.content[0].attrs.src)
  toast('无法在此处插入图片。', { kind: 'error' })
}

function pickInlineImages(event: Event) {
  if (!(event.currentTarget instanceof HTMLInputElement)) return
  insertInlineImages(Array.from(event.currentTarget.files ?? []))
  event.currentTarget.value = ''
}

function inlineImageLinks(body: string, linkFor: (path: string) => string) {
  const prefix = attachmentPrefix(folderOf(props.edit?.path ?? ''))
  return rebaseBodyAttachments(body, (path) => {
    const stored = inlineImages.get(path)?.stored
    return stored ? `${prefix}${stored}` : linkFor(path)
  })
}

// ---------------- 打开已有笔记：有没有改动 ----------------
const bodyTick = ref(0)
const showNoSpeech = computed(() => {
  void bodyTick.value
  return videoWithoutText && !props.edit && editor.value?.isEmpty
})
/** 文件名正在输入的原文：输入期间照原样显示，末尾空格也不吃掉 */
const nameInput = ref<string | null>(null)
/** 标题没变，但在文件名一栏改了名（比如「笔记（2）」改回「笔记」） */
const renamed = ref(false)
const fileName = computed(
  () =>
    nameInput.value ??
    (props.edit && form.title.trim() === savedTitle.value && !renamed.value ? props.edit.stem : form.title),
)
/** 文件有外部改动或读取问题时不能删，点了说明原因，不只是把按钮变灰 */
function requestRemove() {
  if (props.fileBlocked) {
    toast('文件有改动还没处理，暂时不能删除。', { kind: 'error' })
    return
  }
  if (props.recoveryPaused) emit('acceptVersion')
  emit('remove')
}
function typeFileName(event: Event) {
  const value = (event.target as HTMLInputElement).value
  nameInput.value = value
  const original = !!props.edit && value.trim() === props.edit.stem
  renamed.value = !!props.edit && !original
  form.title = original ? savedTitle.value : value
}
const snapshotFields = (includePendingFrames = true, attachments = savedAttachments.value) => [
  form.title.trim(),
  form.domainId,
  form.tags,
  form.keywords,
  form.collectionThought,
  form.summary,
  sourceLink.value,
  sourceCredit.value,
  attachments,
  includePendingFrames ? pendingAttachments.value.map((file) => file.name) : [],
  pics.map((p) => [p.crop ?? null, p.width ?? null]),
  includePendingFrames ? videoFrames.value.map((f) => [f.caption, f.crop]) : [],
  includePendingFrames ? removedFrames.value : [],
  renamed.value,
]
const snapshot = () => JSON.stringify(snapshotFields()) + editorBody()
const baseline = ref<string | null>(null)
// 只改属性时不让编辑器的格式规范化或不支持节点改写原文。
let originalBody = start.body
let originalEditorBody: string | undefined
let blockBaseline: BlockBaseline | null = null
const sourceMode = ref(false)
const sourceBody = ref(start.body)
// 正文转 Markdown 要遍历整篇，改标签、关键词这些属性时正文没变，沿用上次结果，免得每次操作都卡一下。
// 编辑器的文档不可变：同一个文档对象，转出来的 Markdown 一定相同
let lastBody: { doc: unknown; markdown: string } | undefined
function editorBody() {
  if (sourceMode.value) return sourceBody.value
  const current = editor.value
  if (!current) return ''
  if (lastBody?.doc !== current.state.doc)
    lastBody = { doc: current.state.doc, markdown: serializePreservingBlocks(current, blockBaseline) }
  return lastBody.markdown
}
/** 附件在收藏库最外层，链接要按笔记所在的层级写；别处的文件和还没存的新图不动 */
function attachmentLink(notePath: string, path: string, prefix: string) {
  if (inlineImages.has(path)) return path
  const asset = resolveAttachment(notePath, path)
  return asset.startsWith('附件/') ? `${prefix}${asset}` : path
}
/** 编辑器里的附件链接一直按打开时的位置写，保存后换了层级，导出时要改成现在的写法 */
const openedPath = props.edit?.path ?? ''
function bodyToSave() {
  const current = editorBody()
  if (current === originalEditorBody) return originalBody
  const prefix = attachmentPrefix(folderOf(props.edit?.path ?? ''))
  if (prefix === attachmentPrefix(folderOf(openedPath))) return current
  return rebaseBodyAttachments(current, (path) => attachmentLink(openedPath, path, prefix))
}
function onSourceInput() {
  bodyTick.value++
  rememberEdits()
}
function needsSource(body: string) {
  let source = false
  const parser = editor.value?.markdown?.instance
  parser?.walkTokens(parser.lexer(body), (token) => {
    if (token.type === 'html' && !readImageHtml(token.raw)) source = true
  })
  return source
}
// 整理始终使用独立任务。原文、附件和属性不从模型生成的正文反推。
const localFile = computed(() =>
  !props.edit && props.job.mode === '本地收藏' ? (props.audioFile ?? props.videoFile) : undefined,
)
const cachedSpeech = shallowRef<Speech>()
const isMedia = computed(() => props.job.type === '视频' || props.job.type === '音频')
const retainedPath = computed(() => {
  const e = props.edit
  if (!e || !isMedia.value || e.mediaSize === null || e.mediaSize === 0) return ''
  const rel = savedMedia.value
  if (props.job.type === '音频' && !/\.(?:mp3|wav|m4a)$/i.test(rel ?? '')) return ''
  const path = rel ? resolveAttachment(e.path, rel) : ''
  return path.startsWith('附件/') && !path.split(/[\\/]/).includes('..') ? path : ''
})
let recordingRead: Promise<Blob> | undefined
const loadingAudio = ref(false)
let playbackRequest = 0
function readRecording() {
  return (recordingRead ??= readVideoAttachment(notesRoot(props.config), retainedPath.value, videoLoading.signal).catch(
    (error) => {
      recordingRead = undefined
      throw error
    },
  ))
}
async function toggleRecording() {
  const player = audioPlayer.value
  if (!player || !retainedPath.value || loadingAudio.value || !props.active) return
  if (!recordingUrl.value) {
    const request = ++playbackRequest
    loadingAudio.value = true
    try {
      const blob = await readRecording()
      if (disposed || request !== playbackRequest || player !== audioPlayer.value || !props.active) return
      recordingUrl.value = URL.createObjectURL(blob)
      recordingRead = undefined
      // 仅让模板设置一次地址。重复写 src 会打断刚开始的播放。
      await nextTick()
      if (disposed || request !== playbackRequest || player !== audioPlayer.value || !props.active) return
    } catch {
      if (!disposed && request === playbackRequest) playbackFailed.value = true
      return
    } finally {
      loadingAudio.value = false
    }
  }
  togglePlayback()
}
const mediaName = computed(() => localFile.value?.name ?? retainedPath.value.split('/').at(-1))
const preview = shallowRef<{ poster?: string; wave?: ReturnType<typeof waveformOutline>; seconds?: number }>({})
const mediaInfo = computed(() => ({
  name: mediaName.value,
  size: localFile.value?.size ?? props.edit?.mediaSize,
  video: props.job.type === '视频',
  seconds: props.job.duration ?? preview.value.seconds,
  ...preview.value,
}))
// 预览只在本地生成。打开笔记时不为缩略图整段载入大附件，也不重新转写。
onMounted(async () => {
  const file = localFile.value
  const { size, video } = mediaInfo.value
  if (!size || !mediaName.value || (!file && (!props.edit?.appNote || size > 30 * 1024 ** 2))) return
  if (!video && (size > 10 * 1024 ** 2 || (props.job.duration ?? 0) > 600)) return
  const signal = videoLoading.signal
  try {
    const blob =
      file ??
      (await (video ? readVideoAttachment(notesRoot(props.config), retainedPath.value, signal) : readRecording()))
    signal.throwIfAborted()
    if (video) {
      const url = URL.createObjectURL(blob)
      try {
        const time = props.job.mediaRange?.start ?? 0.1
        await previewVideoFrames(url, [time], signal, (_, poster) => {
          preview.value = { poster }
        })
      } finally {
        URL.revokeObjectURL(url)
      }
    } else {
      const { samples, duration } = await decodeTo16kMono(await blob.arrayBuffer(), signal)
      const wave = waveformOutline(await waveformEnvelope(samples, signal, 1200), 600)
      if (!signal.aborted) preview.value = { wave, seconds: duration }
    }
  } catch {
    // 解不开时保留文件名、大小和原文件，不阻止整理或保存。
  }
})
// 新增页已整理过的图文把原帖存成独立的原文附件。附件缺失时也不能用 AI 正文冒充原帖。
const hasImagePost = computed(() => props.job.type === '图片' && !!(savedOriginal.value || props.edit?.meta.transcript))
const noteSupplement = computed(() => {
  if (hasImagePost.value || (!isMedia.value && props.job.type !== '图片')) return
  void bodyTick.value
  const body = bodyToSave()
  return noteMode.value === '本地收藏' ? { text: body, remainder: body } : savedSupplement(body)
})
const organizeSource = computed<OrganizeSource>(() => {
  const type = props.job.type
  const local = noteMode.value === '本地收藏'
  const e = props.edit
  const trusted = e?.appNote !== false
  void bodyTick.value
  const original = trusted && type !== '图片' ? savedOriginal.value : ''
  const body = local && !original && (type === '文字' || type === '文档') ? bodyToSave() : ''
  return {
    type,
    local,
    original,
    body,
    // 普通打字时只更新素材状态，打开整理选项后才解析旧稿的补充章节。
    get supplement() {
      if (!trusted) return undefined
      return hasImagePost.value ? savedOriginal.value : noteSupplement.value?.text
    },
    images: type === '图片' && trusted ? pics.filter((_, i) => pictureVisible(i)).map((p) => p.file) : [],
    media: trusted ? retainedPath.value : '',
    range: savedRange.value,
    cached: trusted && isMedia.value ? cachedSpeech.value : undefined,
  }
})
const oldEditor = shallowRef<Editor>()
watch(
  () => organization.value?.before,
  (before, _, cleanup) => {
    if (!before || needsSource(before.body)) return
    const preview = new Editor({
      extensions: editorExtensions(loadInlineImage),
      content: before.body,
      contentType: 'markdown',
      editable: false,
    })
    oldEditor.value = preview
    cleanup(() => {
      oldEditor.value = undefined
      preview.destroy()
    })
  },
)
const revertQuestion = ref(false)
let generatedSnapshot = ''
function rememberOrganizationState() {
  return {
    editor: editor.value?.view.state,
    sourceMode: sourceMode.value,
    blockBaseline,
    originalBody,
    originalEditorBody,
    renamed: renamed.value,
    name: nameInput.value,
  }
}
let priorState: ReturnType<typeof rememberOrganizationState> | undefined
// 前后两稿共用恢复目录，同一个 File 只写一次。数组尾部另记原稿引用，撤销时才恢复。
let priorFiles: RecoveryMedia | undefined
function frameSnapshot() {
  return videoFrames.value.map((frame) => {
    const pic = pics.find((picture) => picture.file === frame.file)
    return { ...frame, crop: pic?.crop ? { ...pic.crop } : null, displayWidth: pic?.width }
  })
}
function showOldNote() {
  switchFromVideo(false)
  oldTab.value = true
}
function setDraft(draft: NoteDraft, restore?: typeof priorState) {
  const e = editor.value
  if (!e) return
  hidePasteUndo()
  hideFrameUndo()
  const { title, domainId, tags, keywords, summary, body } = draft
  Object.assign(form, {
    title,
    domainId,
    tags: [...tags],
    keywords: [...keywords],
    summary,
    collectionThought: draft.collectionThought ?? '',
  })
  nameInput.value = restore?.name ?? null
  renamed.value = restore?.renamed ?? false
  sourceMode.value = restore?.sourceMode ?? needsSource(body)
  sourceBody.value = body
  // 分开编辑历史，正文的撤销不能跨过「应用」把旧文塞进新稿。恢复原稿时连同原先的撤销历史一起还原。
  if (!sourceMode.value) {
    if (!restore?.editor)
      e.chain().setMeta('addToHistory', false).setContent(body, { contentType: 'markdown', emitUpdate: false }).run()
    const view = e.view
    const state = restore?.editor ?? EditorState.create({ doc: view.state.doc, plugins: view.state.plugins })
    // Tiptap 的 Vue 适配层在 beforeTransaction 里同步工具栏使用的状态。
    e.emit('beforeTransaction', { editor: e, transaction: state.tr, nextState: state })
    view.updateState(state)
  }
  e.setEditable(!sourceMode.value, false)
  blockBaseline = restore ? restore.blockBaseline : sourceMode.value ? null : buildBlockBaseline(e, body)
  lastBody = undefined
  originalBody = restore?.originalBody ?? body
  originalEditorBody = restore?.originalEditorBody ?? editorBody()
  bodyTick.value++
  saveError.value = null
  if (paperEl.value) paperEl.value.scrollTop = 0
}
// 服务只看到当前未删除的图。按发出时的 File 找回原槽位，不按旧笔记里的序号猜测。
function organizedImages(result: Job): Organization['imageResults'] {
  const images = result.images
  if (!images?.length || !result.draft) return
  const { image_captions: captions, image_texts: texts } = result.draft
  const visible = pics.flatMap((pic, i) => (pictureVisible(i) ? [{ pic, index: pic.noteImageIndex ?? i }] : []))
  if (images.length !== visible.length || images.some((image, i) => image.file !== visible[i].pic.file)) return
  return visible.map(({ pic, index }, i) => ({
    index,
    caption: captions.length === visible.length ? captions[i] : undefined,
    text: texts?.length === visible.length ? texts[i] : undefined,
    autoCrop:
      !pic.crop &&
      !savedImages[index]?.crop &&
      !savedCrops[pics.indexOf(pic)] &&
      !savedImages[index]?.markup &&
      !savedImages[index]?.wiki
        ? images[i].autoCrop
        : undefined,
  }))
}
function applyImageResults(restored = false) {
  for (const [i, pic] of pics.entries()) {
    const crop = imageResults.value.get(pic.noteImageIndex ?? i)?.autoCrop
    if (!crop) continue
    pic.autoCrop = { ...crop }
    if (!restored) pic.crop = { ...crop }
  }
}
function prepareMediaReview(file?: File, restored = false) {
  const result = organization.value
  if (!result || !isMedia.value) return
  selectedFrame.value = undefined
  seeAllFrames.value = false
  referencesOpen.value = !!result.frameTimes?.length
  if (result.original && (restored || !cachedSpeech.value))
    cachedSpeech.value = { transcript: result.original, mediaRange: mediaRange.value, timing: result.timing }
  if (!retainedPath.value) return
  const e = editor.value
  if (e && !sourceMode.value && hasAssociations.value) {
    const matches = locateFrames(e.view.state.doc, frameLinks.value, frameTimes.value ?? [])
    // 恢复时仍须核对原段落，不能把入口转给后来写入的相似文字。
    if (restored)
      originalFrames.value = matches.filter((item) =>
        result.frameParagraphs?.some((p) => p.frame === item.frame && p.text === item.text),
      )
    else {
      originalFrames.value = matches
      result.frameParagraphs = matches.map(({ frame, text }) => ({ frame, text }))
    }
  }
  if (!keepPlayer.value) return
  playbackRequest++
  playbackFailed.value = false
  playDuration.value = playTime.value = 0
  if (props.job.type === '视频') {
    if (file && !videoUrl.value) videoUrl.value = URL.createObjectURL(file)
    if (!videoUrl.value) void loadSavedVideo()
    // 同一视频已经加载完成时，切换对照不会再次触发 loadedmetadata。
    else if (videoPlayer.value?.duration) loadMetadata()
  } else if (!recordingUrl.value) {
    if (file) recordingUrl.value = URL.createObjectURL(file)
    else
      void readRecording()
        .then((blob) => {
          recordingRead = undefined
          if (!disposed && organization.value === result && !recordingUrl.value)
            recordingUrl.value = URL.createObjectURL(blob)
        })
        .catch(() => {
          if (!disposed && organization.value === result) playbackFailed.value = true
        })
  }
}
function previewOrganization(result: Job, original: string, file?: File) {
  if (!props.edit || !result.draft || props.fileBlocked || result.mode === '导入笔记' || result.mode === '本地收藏')
    return
  applySourceLink()
  const before = { ...d, ...form, tags: [...form.tags], keywords: [...form.keywords], body: bodyToSave() }
  priorState = rememberOrganizationState()
  priorFiles = { attachments: [...pendingAttachments.value], frames: frameSnapshot() }
  const draft = result.draft
  const supplement = noteSupplement.value?.remainder ?? ''
  // 精修已经在文末放了本次选中的文字。换回完整的小节，保留后面的私人手记。
  const appended =
    result.supplement?.trim() && result.mode === '原文精修' ? supplementSection(result.supplement.trim()) : ''
  const body =
    appended && supplement.trim() && draft.body.endsWith(appended)
      ? draft.body.slice(0, -appended.length).trimEnd()
      : draft.body
  organization.value = {
    mode: result.mode,
    original,
    mediaRange: result.mediaRange ?? null,
    timing: result.timing,
    frameTimes: result.frameTimes,
    frameLinks: result.frameLinks,
    imageResults: organizedImages(result),
    mediaSource: jobMediaSource(result),
    imageOnly: result.type === '图片' ? !result.transcript?.trim() : undefined,
    before,
    sourceLink: sourceLink.value,
    sourceCredit: sourceCredit.value,
    applied: false,
    previous: {
      attachments: [...savedAttachments.value],
      removed: [...removedFrames.value],
      pictures: pics.flatMap((p, i) => {
        const index = p.noteImageIndex ?? i
        return index < 0 ? [] : [{ index, width: p.width, crop: p.crop ? { ...p.crop } : null, autoCrop: p.autoCrop }]
      }),
      name: priorState.name,
      renamed: priorState.renamed,
      pendingCount: priorFiles.attachments.length,
      frameCount: priorFiles.frames.length,
    },
  }
  setDraft({
    ...draft,
    domainId: before.domainId,
    collectionThought: before.collectionThought,
    tags: before.tags.length ? before.tags : draft.tags,
    keywords: before.keywords.length ? before.keywords : draft.keywords,
    body: keepBodyAttachments(
      before.body,
      supplement.trim() ? [body, supplementSection(supplement)].filter(Boolean).join('\n\n') : body,
    ),
  })
  applyImageResults()
  prepareMediaReview(file)
  generatedSnapshot = snapshot()
  showOldNote()
}
function applyOrganization() {
  if (!organization.value || titleMissing.value) return
  organization.value.applied = true
  switchFromVideo(false)
}
function askRevert() {
  if (snapshot() !== generatedSnapshot) revertQuestion.value = true
  else revertOrganization()
}
function revertOrganization() {
  const prior = organization.value
  if (!prior) return
  revertQuestion.value = false
  switchFromVideo(false)
  sourceEdit.value = null
  sourceLink.value = prior.sourceLink
  sourceCredit.value = prior.sourceCredit ?? originalCredit
  originalFrames.value = []
  selectedFrame.value = undefined
  organization.value = undefined
  setDraft(prior.before, priorState)
  const previous = prior.previous
  if (previous && priorFiles) {
    nameInput.value = previous.name
    renamed.value = previous.renamed
    removedFrames.value = [...previous.removed]
    savedAttachments.value = [...previous.attachments]
    pendingAttachments.value = priorFiles.attachments
    for (const [i, p] of pics.entries()) {
      const saved = previous.pictures.find((item) => item.index === (p.noteImageIndex ?? i))
      if (saved) {
        p.width = saved.width
        p.autoCrop = saved.autoCrop
        p.crop = saved.crop
      }
    }
    videoFrames.value = []
    for (const frame of priorFiles.frames) {
      const pic = pics.find((p) => p.file === frame.file)
      if (!pic) addVideoFrame(frame)
      else {
        pic.crop = frame.crop
        pic.width = frame.displayWidth
        videoFrames.value.push(frame)
      }
    }
  }
  priorState = undefined
  priorFiles = undefined
  toast('已恢复整理前的笔记')
}
// 编辑器读进去再导出的 Markdown 可能和文件里写的有细微差别，所以以刚读好时的为准
watch(
  editor,
  (e) => {
    if (!e || originalEditorBody !== undefined) return
    // 先完成插件的末尾段落/表格结构整理，避免首次移动光标才补节点而误报修改。
    e.view.dispatch(e.state.tr.setMeta('addToHistory', false))
    // 用现有 Markdown 词法器识别未安装对应节点的格式，不自行解析 Markdown。
    sourceMode.value = needsSource(start.body)
    if (hasAssociations.value && !sourceMode.value) {
      // 恢复草稿时要核对最初的整理结果，不能把已经改写的段落当成原文。
      try {
        const original =
          start.body === d.body ? e.view.state.doc : e.markdown && e.schema.nodeFromJSON(e.markdown.parse(d.body))
        if (original) originalFrames.value = locateFrames(original, frameLinks.value, frameTimes.value ?? [])
      } catch {
        // 无法核对原段落时仍可照常编辑，使用全部画面手动选图。
        originalFrames.value = []
      }
    }
    blockBaseline = sourceMode.value ? null : buildBlockBaseline(e, start.body)
    lastBody = undefined
    originalEditorBody = editorBody()
    e.setEditable(!sourceMode.value, false)
    if (props.recovery) {
      for (const [index, p] of pics.entries()) {
        const saved = props.recovery.images.find((image) => image.index === (p.noteImageIndex ?? index))
        if (saved) p.crop = saved.savedCrop ? { ...saved.savedCrop } : null
      }
    }
    if (!props.edit) for (const frame of props.job.draftMedia?.frames ?? []) addVideoFrame(frame)
    if (props.edit) baseline.value = snapshot()
    if (props.recovery) {
      const recovery = props.recovery
      const { title, domainId, tags, keywords, summary } = recovery.draft
      Object.assign(form, { title, domainId, tags: [...tags], keywords: [...keywords], summary })
      if (recovery.draft.collectionThought !== undefined) form.collectionThought = recovery.draft.collectionThought
      if (recovery.sourceLink !== undefined) sourceLink.value = recovery.sourceLink
      if (recovery.sourceCredit) sourceCredit.value = recovery.sourceCredit
      if (recovery.savedAttachments) savedAttachments.value = [...recovery.savedAttachments]
      if (recovery.removedFrames) removedFrames.value = [...recovery.removedFrames]
      const attachments = [...(props.recoveryMedia?.attachments ?? [])]
      const frames = [...(props.recoveryMedia?.frames ?? [])]
      const previous = recovery.organization?.previous
      if (previous)
        priorFiles = {
          attachments: attachments.splice(attachments.length - previous.pendingCount),
          frames: frames.splice(frames.length - previous.frameCount),
        }
      pendingAttachments.value = attachments
      for (const frame of frames) addVideoFrame(frame)
      sourceMode.value = needsSource(recovery.draft.body)
      sourceBody.value = recovery.draft.body
      e.setEditable(!sourceMode.value, false)
      if (!sourceMode.value) e.commands.setContent(recovery.draft.body, { contentType: 'markdown' })
      for (const [index, p] of pics.entries()) {
        const saved = recovery.images.find((image) => image.index === (p.noteImageIndex ?? index))
        if (saved) {
          savedCrops[index] = saved.savedCrop ? { ...saved.savedCrop } : null
          p.crop = saved.crop
          p.width = saved.width
        }
      }
      // 外部修改时仍使用恢复副本原先的基线，保存沿用原有冲突拒绝保护。
      savedFileContent = recovery.originalText
      organization.value = recovery.organization ? { ...recovery.organization } : undefined
      if (organization.value) {
        oldTab.value = reviewing.value
        applyImageResults(true)
        prepareMediaReview(undefined, true)
      }
      bodyTick.value++
    }
  },
  { immediate: true },
)
// 正文每改一次 bodyTick 加一，让这里重新比对（编辑器里的内容本身不是响应式的）
const dirty = computed(
  () =>
    !!props.edit &&
    baseline.value !== null &&
    bodyTick.value >= 0 &&
    (!!organization.value || snapshot() !== baseline.value),
)
watch(
  () => dirty.value || (!!props.edit && sourceChanged.value),
  (v) => emit('dirty', v),
)

const recoveryError = ref('')
let recoveryPath = props.recovery?.path ?? props.edit?.path ?? ''
const RECOVERY_INTERVAL_MS = 800
let recoveryTimer: number | undefined
let recoveryDiscarded = false
let recoveryWrite: Promise<void> | undefined
function reportRecoveryError(error: unknown) {
  recoveryError.value = `本地恢复副本未能更新：${String(error)}。请检查磁盘空间或权限。`
}
function currentMedia() {
  const pending: NonNullable<RecoveryMedia['inlineImages']> = []
  const body = inlineImageLinks(bodyToSave(), (src) => {
    const image = inlineImages.get(src)
    if (image && !pending.some((item) => item.src === src)) pending.push({ src, file: image.file, frame: image.frame })
    return src
  })
  // 原笔记里的未保存插图也要跟着对照稿恢复。
  if (organization.value)
    inlineImageLinks(organization.value.before.body, (src) => {
      const image = inlineImages.get(src)
      if (image && !pending.some((item) => item.src === src))
        pending.push({ src, file: image.file, frame: image.frame })
      return src
    })
  return {
    body,
    media: {
      inlineImages: pending.length ? pending : undefined,
      frames: frameSnapshot(),
    },
  }
}
function draftMedia() {
  return { ...currentMedia().media, removed: [...removedDraftPictures.value] }
}
function persistRecovery(): Promise<void> {
  if (!props.edit || props.recoveryPaused || recoveryDiscarded || saving.value || baseline.value === null)
    return Promise.resolve()
  const root = notesRoot(props.config)
  const { body, media } = currentMedia()
  const operation = dirty.value
    ? saveEditRecovery(
        {
          version: 1,
          root,
          path: recoveryPath,
          savedAt: Date.now(),
          originalText: savedFileContent,
          fileId: props.edit.fileId,
          draft: { ...d, ...form, tags: [...form.tags], keywords: [...form.keywords], body },
          organization: organization.value,
          domainName: domainName.value,
          sourceLink: sourceLink.value,
          sourceCredit: sourceCredit.value,
          savedAttachments: [...savedAttachments.value],
          removedFrames: [...removedFrames.value],
          images: pics.flatMap((p, index) => {
            const originalIndex = p.noteImageIndex ?? index
            if (originalIndex < 0) return []
            return [
              {
                index: originalIndex,
                source: savedImages[originalIndex]?.original ?? savedImages[originalIndex]?.path,
                savedCrop: savedCrops[index] ? { ...savedCrops[index] } : null,
                crop: p.crop ? { ...p.crop } : null,
                width: p.width,
              },
            ]
          }),
        },
        {
          ...media,
          attachments: [...pendingAttachments.value, ...(priorFiles?.attachments ?? [])],
          frames: [...media.frames, ...(priorFiles?.frames ?? [])],
        },
      )
    : clearEditRecovery(root, recoveryPath)
  const write = operation.then(() => {
    recoveryError.value = ''
  }, reportRecoveryError)
  recoveryWrite = write
  return write.finally(() => {
    if (recoveryWrite === write) recoveryWrite = undefined
  })
}
watch(
  () => [bodyTick.value, snapshot(), organization.value?.applied],
  () => {
    if (!props.edit || recoveryDiscarded || saving.value || recoveryTimer !== undefined) return
    // 连续输入也定期写检查点，不因每次按键重置计时而一直推迟。
    recoveryTimer = window.setTimeout(() => {
      recoveryTimer = undefined
      void persistRecovery()
    }, RECOVERY_INTERVAL_MS)
  },
)
watch(
  () => props.recoveryPaused,
  (paused) => {
    if (!paused && dirty.value) void persistRecovery()
  },
)
async function discardRecovery(): Promise<boolean> {
  if (props.recoveryPaused) return true
  window.clearTimeout(recoveryTimer)
  recoveryTimer = undefined
  recoveryDiscarded = true
  try {
    await clearEditRecovery(notesRoot(props.config), recoveryPath)
    return true
  } catch (error) {
    recoveryDiscarded = false
    reportRecoveryError(error)
    return false
  }
}

// 与已有笔记一样，连续输入时也按首次改动计时。
let draftTimer: number | undefined
function rememberEdits() {
  if (props.edit || draftTimer !== undefined) return
  draftTimer = window.setTimeout(flushDraft, RECOVERY_INTERVAL_MS)
}
function flushDraft() {
  if (draftTimer === undefined || !editor.value) return
  clearTimeout(draftTimer)
  draftTimer = undefined
  emit('edited', {
    ...d,
    ...form,
    tags: [...form.tags],
    keywords: [...form.keywords],
    body: bodyToSave(),
  })
}
watch([form, videoFrames, removedDraftPictures], rememberEdits, { deep: true })

const duration = computed(() => {
  if (mediaRange.value) return rangeLabel(mediaRange.value)
  const seconds = props.job.duration ?? 0
  return seconds >= 0.5 ? formatDuration(seconds) : ''
})

// ---------------- 对照原文 ----------------
// 右栏两个标签页：「属性信息」（默认，所有修改在这里做）和「原文对照」。
// 对照原文时，标题下多出一行属性（只看不改），点它回到属性信息。
const comparing = ref(mediaPreview.value)
const showPlayer = computed(() => videoPanel.value || (mediaPreview.value && comparing.value))
watch(
  () => props.active && (showPlayer.value || (!!savedAudio.value && !mediaPreview.value)),
  (visible) => {
    if (!visible) playbackRequest++
    if (!visible && !playerEl.value?.paused) playerEl.value?.pause()
  },
)
watch(rows, () => {
  matchedTick = -1
  if (activeMatch.value) clearLink()
})
const sourceIcon = computed(() =>
  props.job.type === '音频'
    ? AudioLines
    : props.job.type === '视频'
      ? Video
      : props.job.type === '图片'
        ? ImageIcon
        : FileText,
)
const activeImage = ref<number | null>(null)
watch(imageCompare, (enabled) => {
  if (!enabled) setComparing(false)
})
function setComparing(on: boolean) {
  if (on === comparing.value) return
  // 对照时标题下多一行属性：滚动跟着补上，正在读的正文留在原来的高度
  const paper = paperEl.value
  const body = paper?.querySelector('.tiptap')
  const top = body?.getBoundingClientRect().top
  comparing.value = on
  if (paper && body && top !== undefined)
    void nextTick(() => (paper.scrollTop += body.getBoundingClientRect().top - top))
  activeImage.value = null
  if (!on) clearLink()
  else if (textCompare.value && !mediaPreview.value) refreshCoverage(bodyBlocks())
}

/** 正文里参与比对的段落：段落、列表项、引用里的段落，按出现顺序 */
function bodyBlocks(): HTMLElement[] {
  const root = paperEl.value?.querySelector('.tiptap')
  if (!root) return []
  return [
    ...root.querySelectorAll<HTMLElement>(':scope > p, :scope > ul > li, :scope > ol > li, :scope > blockquote > p'),
  ]
}

const matcher = computed(() => createSourceMatcher(contrastText.value, mediaPreview.value ? rows.value : undefined))
// 没有播放器时，笔记内查找在打开对照之前也需要原句。
const coverage = shallowRef(mediaPreview.value ? matchToSource([], '') : matcher.value([]))
let matchedTick = -1
let lastMatcher: typeof matcher.value | undefined
function refreshCoverage(blocks: HTMLElement[]) {
  if (matchedTick === bodyTick.value && lastMatcher === matcher.value) return
  matchedTick = bodyTick.value
  lastMatcher = matcher.value
  coverage.value = lastMatcher(blocks.map((el) => el.textContent ?? ''))
}

const activeMatch = ref<{ from: number; to: number } | 'none' | null>(null)

// 正文编辑不改变原片或转写稿，避免每敲一个字都遍历长视频的转写稿。
const playableLinks = computed(() => {
  const times = frameTimes.value ?? []
  return frameLinks.value.filter(
    (link) => marks.value.includes(times[link.frame - 1]) && compatibleTime(link, rows.value),
  )
})
const frameGroups = computed(() => {
  void bodyTick.value
  const instance = editor.value
  if (
    !hasAssociations.value ||
    !instance ||
    instance.isDestroyed ||
    sourceMode.value ||
    playbackFailed.value ||
    !playDuration.value
  )
    return []
  const items = locateFrames(instance.view.state.doc, playableLinks.value, frameTimes.value ?? [])
  return groupFrames(items, originalFrames.value)
})
const selectedGroup = computed(() =>
  frameGroups.value.find((group) => group.items.some((item) => item.frame === selectedFrame.value)),
)
const relatedGroup = computed(() =>
  videoPanel.value && !videoExpanded.value && !seeAllFrames.value ? selectedGroup.value : undefined,
)
const insertedFrames = computed(() => {
  void bodyTick.value
  const positions = new Map<number, number>()
  if (hasAssociations.value && inlineImages.size)
    editor.value?.view.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'image') return
      const frame = inlineImages.get(node.attrs.original?.src ?? node.attrs.src)?.frame
      if (frame !== undefined) positions.set(frame, pos)
    })
  return positions
})
/** 同一段多张图按正文短语、截图时间排列，手动移动过的图不重排。 */
function framePosition(item: LocatedFrame) {
  const group = frameGroups.value.find((group) => group.items.includes(item))
  const doc = editor.value?.view.state.doc
  let pos = item.after
  if (!group || !doc) return pos
  for (const before of group.items) {
    if (before === item) break
    if (before.after !== item.after || insertedFrames.value.get(before.frame) !== pos + 1) continue
    const block = doc.nodeAt(pos)
    if (block?.type.name === 'paragraph' && block.childCount === 1) pos += block.nodeSize
  }
  return pos
}
function bodyFrameAt(src: string) {
  const frame = inlineImages.get(src)?.frame
  if (frame === undefined || playbackFailed.value) return
  const time = frameTimes.value?.[frame - 1]
  if (time === undefined || !marks.value.includes(time)) return
  return { time, show: () => showRelatedFrame(frame), aspect: videoAspect.value }
}
function revealInPaper(element: Element | null | undefined) {
  const paper = paperEl.value
  if (!element || !paper) return
  const rect = element.getBoundingClientRect()
  const viewport = paper.getBoundingClientRect()
  const top = viewport.top
  if (rect.top < top) paper.scrollTop += rect.top - top
  else if (rect.bottom > viewport.bottom) paper.scrollTop += Math.min(rect.top - top, rect.bottom - viewport.bottom)
}
function showInserted(frame: number) {
  void nextTick(() => {
    const pos = insertedFrames.value.get(frame)
    if (pos === undefined || !editor.value) return
    const node = editor.value.view.nodeDOM(pos)
    if (node instanceof HTMLElement) revealInPaper(node)
  })
}
function showRelatedFrame(frame: number) {
  const time = frameTimes.value?.[frame - 1]
  if (time === undefined || !marks.value.includes(time) || !videoPlayer.value || playbackFailed.value) return
  const previous = relatedGroup.value
  selectedFrame.value = frame
  seeAllFrames.value = false
  void showVideo()
  jumpToMark(time)
  void nextTick(() => {
    if (frameDetails.value && previous !== relatedGroup.value) frameDetails.value.scrollTop = 0
    revealInPaper(paperEl.value?.querySelector('.frame-quote'))
  })
}
function insertFrame(item: LocatedFrame) {
  if (capturing.value || saving.value || !relatedGroup.value?.items.includes(item)) return
  showRelatedFrame(item.frame)
  if (insertedFrames.value.has(item.frame)) showInserted(item.frame)
  else void captureVideoFrame(item.time, item)
}
function allFrames() {
  seeAllFrames.value = true
  referencesOpen.value = true
  if (frameDetails.value) frameDetails.value.scrollTop = 0
}

// 用原文对照已有的段落匹配结果。正文改写后只在停笔时重算，未匹配的标题不显示时间。
function updateHeadingTimes() {
  const instance = editor.value
  if (!instance || instance.isDestroyed) return
  const headings = new Map<HTMLElement, number>()
  if (timed.value.length && instance.view.dom.querySelector(':scope > h3')) {
    const blocks = bodyBlocks()
    refreshCoverage(blocks)
    let heading: HTMLElement | null = null
    let index = 0
    for (const child of instance.view.dom.children) {
      if (child.tagName === 'H3') heading = child.querySelector<HTMLElement>('.heading-text')
      else if (/^H[1-6]$/.test(child.tagName)) heading = null
      while (index < blocks.length && child.contains(blocks[index])) {
        const match = coverage.value.matches[index++]
        if (!heading || !match) continue
        const cue = rows.value[match.from]?.cue
        if (cue) headings.set(heading, cue.start)
        heading = null
      }
    }
  }
  showHeadingTimes(
    instance,
    headings,
    (time) => {
      if (!comparing.value) switchFromVideo(true)
      replay(time)
      void nextTick(() => transcription.value?.resume())
    },
    hasAssociations.value
      ? {
          groups: frameGroups.value,
          selected: relatedGroup.value ? selectedFrame.value : undefined,
          show: showRelatedFrame,
        }
      : undefined,
  )
}
if (canLinkMedia) {
  // 只在是否展示关联发生切换时马上更新。输入中的段落对象会不断变化，沿用下方停笔重算。
  const showingRelated = computed(() => !!relatedGroup.value)
  watch(
    [editor, rows, frameLinks, originalFrames, playDuration, playbackFailed, showingRelated, selectedFrame],
    updateHeadingTimes,
    {
      flush: 'post',
    },
  )
  watch(
    [bodyTick, () => insertedFrames.value.size],
    ([, count], [, previous], onCleanup) => {
      // 插图或撤销后立即恢复小节入口，打字仍然等到停笔后才重算。
      if (!hasAssociations.value && !timed.value.length) return
      if (count !== previous) return updateHeadingTimes()
      const timer = window.setTimeout(updateHeadingTimes, 300)
      onCleanup(() => window.clearTimeout(timer))
    },
    { flush: 'post' },
  )
}

/** 在编辑器里标出点中的段落（用编辑器的装饰，见 linkedBlock.ts）；pos 为 null 时清除 */
function markBlock(pos: number | null) {
  const view = editor.value?.view
  if (view) view.dispatch(view.state.tr.setMeta(linkedBlockKey, pos))
}
const linkedEl = () => paperEl.value?.querySelector<HTMLElement>('.is-linked') ?? null

/** 图片提取：正文段落属于哪张图——往上找最近的“### 第 N 张”，没有对应序号时保持手动选择 */
function imageIndexAtBlock(block: HTMLElement): number {
  if ((props.edit?.images.length ?? pics.length) <= 1) return 0
  const root = paperEl.value?.querySelector('.tiptap')
  let el: Element | null = block
  while (el && el !== root) {
    if (el instanceof HTMLElement && el.tagName === 'H3') {
      const heading = props.edit ? (el.querySelector('.heading-text') ?? el) : el
      const m = /^第\s*(\d+)\s*张/.exec(heading.textContent ?? '')
      if (m)
        return props.edit ? pics.findIndex((p, i) => (p.noteImageIndex ?? i) === Number(m[1]) - 1) : Number(m[1]) - 1
    }
    el = el.previousElementSibling ?? el.parentElement
  }
  return -1
}

/** 对照时点击正文的一段：原文里对应的句子高亮，并画一条连线（F30）；图片提取时高亮对应的原图 */
function onBodyClick(e: MouseEvent) {
  if (!comparing.value) return
  // 列表项里面还包着一层段落，点到的通常是里面那层，所以先找列表项
  const target = e.target as HTMLElement
  const block = target.closest<HTMLElement>('li') ?? target.closest<HTMLElement>('p')
  if (imageCompare.value) {
    const index = block ? imageIndexAtBlock(block) : -1
    if (comparisonImages.value.some((item) => item.originalIndex === index)) activeImage.value = index
    return
  }
  const blocks = bodyBlocks()
  const idx = block ? blocks.indexOf(block) : -1
  if (idx < 0 || !editor.value) {
    clearLink()
    return
  }
  refreshCoverage(blocks) // 正文可能刚改过
  // 段落或列表项在编辑器里的起点：元素内部的位置减一
  markBlock(editor.value.view.posAtDOM(blocks[idx], 0) - 1)
  // 同文段落复用匹配结果，但每次点击都要让右栏重新定位。
  const hit = coverage.value.matches[idx]
  activeMatch.value = hit ? { from: hit.from, to: hit.to } : 'none'
  void nextTick(() => setTimeout(updateLink, 350)) // 等原文滚动到位
}

function clearLink() {
  markBlock(null)
  activeMatch.value = null
  link.value = null
}

// 连线：从正文段落右边连到原文句子左边；任何一头滚出可视区就不画
const confirmEl = ref<HTMLElement>()
const paperEl = ref<HTMLElement>()
const panel = ref<InstanceType<typeof SourcePanel>>()
const link = ref<string | null>(null)
function updateLink() {
  if (imageCompare.value) {
    link.value = null
    return
  }
  const source = transcription.value ?? panel.value
  const target = source?.activeRect()
  const view = source?.viewportRect()
  const host = confirmEl.value?.getBoundingClientRect()
  const paper = paperEl.value?.getBoundingClientRect()
  const el = linkedEl()
  if (!el || !target || !view || !host || !paper) {
    link.value = null
    return
  }
  const a = el.getBoundingClientRect()
  const ay = a.top + Math.min(a.height, 30) / 2
  const by = target.top + Math.min(target.height, 30) / 2
  const visible = ay > paper.top && ay < paper.bottom && by > view.top && by < view.bottom
  if (!visible) {
    link.value = null
    return
  }
  const x1 = a.right - host.left + 4
  const y1 = ay - host.top
  const x2 = target.left - host.left - 4
  const y2 = by - host.top
  const mid = (x1 + x2) / 2
  link.value = `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`
}

// ---------------- 保存 ----------------
const saving = ref(false)
defineExpose({
  selectedCollection: () => collection.value,
  draftMedia,
  flushDraft,
  discardRecovery,
  saving,
  organizing,
  saveChanges: () => save(),
  overwriteFile: (expected: string, fileId?: string | null) => save(undefined, false, { expected, fileId }),
  currentDraft: () => ({
    title: form.title.trim(),
    domain: domainName.value,
    tags: form.tags,
    keywords: form.keywords,
    collectionThought: form.collectionThought,
    summary: form.summary,
    source: sourceLink.value,
    body: bodyToSave(),
  }),
  saveCopy: (domainId?: number, onlyIfUnchanged = false) => {
    if (domainId !== undefined && (!onlyIfUnchanged || form.domainId === start.domainId)) form.domainId = domainId
    return save(undefined, true)
  },
  currentDomainId: () => form.domainId,
  hasUnfinishedInput: () => sourceEdit.value !== null || cropping.value !== null || capturing.value,
  scrollPosition: () => paperEl.value?.scrollTop ?? 0,
  restoreScrollPosition: (top: number) => {
    if (paperEl.value) paperEl.value.scrollTop = top
  },
})
/** 保存失败：先弹提示框；关掉后按钮上方留一行提醒（设计稿 设计稿/确认页/定稿-保存失败*.webp） */
const saveError = ref<SaveFailure | null>(null)
const failDialog = ref(false)
const titleMissing = computed(() => !form.title.trim())
// ---- 新增领域（US4）：存进设置，再选上它 ----
const newDomain = reactive({ open: false, name: '', error: '' })
const newDomainInput = ref<HTMLInputElement>()
const suggestedDomain = computed(() => {
  const name = d.suggestedDomain
  return !props.edit &&
    form.domainId === OTHER_DOMAIN_ID &&
    name &&
    name.length >= 2 &&
    name.length <= 6 &&
    !checkDomainName(name, props.config.domains)
    ? name
    : undefined
})
async function startNewDomain(name = '') {
  Object.assign(newDomain, { open: true, name, error: '' })
  await nextTick()
  newDomainInput.value?.focus()
}
async function confirmNewDomain() {
  const r = addDomain(props.config, newDomain.name)
  if (typeof r === 'string') return (newDomain.error = r)
  try {
    await ensureSubfolder(notesRoot(props.config), r.domain.name)
    await saveConfig(r.config)
  } catch (e) {
    return (newDomain.error = `领域保存失败：${String(e)}`)
  }
  emit('configChanged', r.config)
  chooseDomain(r.domain.id, r.config)
  newDomain.open = false
  toast(`已新增领域「${r.domain.name}」。`)
}

const collection = ref(props.job.collection ?? collectionSnapshot(props.config))
const availableDomains = computed(() =>
  props.edit
    ? props.config.domains
    : props.config.domains.filter((d) => !d.folderIssue && !d.missing && !checkDomainName(d.name, [])),
)
const selectedDomain = computed(() => availableDomains.value.find((x) => x.id === form.domainId))
const needsDomain = computed(() => {
  if (props.edit) return false
  const domain = selectedDomain.value
  return (
    !domain ||
    collection.value.root !== notesRoot(props.config) ||
    !collection.value.domains.some((d) => d.id === domain.id && d.name === domain.name)
  )
})
function chooseDomain(id: number, config = props.config) {
  form.domainId = id
  collection.value = collectionSnapshot(config)
  rememberEdits()
}
const domainName = computed(() => (needsDomain.value ? '请重新选择领域' : (selectedDomain.value?.name ?? '其他')))
// 改领域后、保存前，定位的仍是磁盘上的原文件。
const currentFolder = computed(() => props.edit?.path.split('/').slice(0, -1).join(' / ') ?? '')
/** 笔记现在算哪个领域：看最外层文件夹，直接放在收藏库最外层的算“其他” */
const domainOf = (path: string) => topFolder(path) || '其他'
// 没换领域就留在原处，包括领域里的子文件夹。
const saveFolder = computed(() =>
  props.edit && domainName.value === domainOf(props.edit.path) ? currentFolder.value : domainName.value,
)

function writeImage(title: string, root: string, picture: { file: File; crop: Rect | null }, index: number) {
  return storeImage(created, title, root, picture, index)
}

const duplicateNotice = (title: string) => `已有同名笔记，已存为「${title}」。`

/** 打开已有笔记再保存：改原来的文件；领域或文件名变了，外壳会把它挪到新位置（不覆盖别的笔记） */
async function saveEdit(e: EditInfo, copy = false, overwrite?: { expected: string; fileId?: string | null }) {
  if (!editor.value) return
  const title = form.title.trim()
  const domain = domainName.value
  const attachments = [...savedAttachments.value]
  const changedRange = !!organization.value && isMedia.value && !sameRange(savedRange.value, mediaRange.value)
  // 原稿可能属于另一段。只增加指向原文件的链接，不能覆盖、删除或再拿来核对这次的转写。
  if (changedRange && savedTranscript && !attachments.includes(savedTranscript)) attachments.push(savedTranscript)
  const submittedFields = snapshotFields(false, attachments)
  const submittedEditorBody = editorBody()
  const submittedBody = bodyToSave()
  const root = notesRoot(props.config)
  const submitted: NoteDraft = {
    title: copy ? `${title}（副本）` : title,
    domainId: form.domainId,
    tags: [...form.tags],
    keywords: [...form.keywords],
    collectionThought: form.collectionThought,
    summary: form.summary.trim(),
    body: submittedBody,
    image_captions: [],
  }
  const images = savedImages.map((img) => ({ ...img }))
  const submittedCrops = pics.map((p) => (p.crop ? { ...p.crop } : null))
  const pictures = pics.map((p, i) => ({
    file: p.file,
    crop: submittedCrops[i],
    width: p.width,
    zoom: p.zoom,
    fallbackWidth: defaultPicWidth(submittedCrops[i] ?? naturals.value[i]),
    index: p.noteImageIndex ?? i,
    changed: JSON.stringify(submittedCrops[i]) !== JSON.stringify(savedCrops[i]),
  }))
  const meta = {
    ...e.meta,
    ...(activeOrganization.value
      ? {
          mode: activeOrganization.value.mode,
          rawMode: undefined,
          mediaSource: activeOrganization.value.mediaSource,
          imageOnly: activeOrganization.value.imageOnly,
          legacySpeechNote: false,
        }
      : {}),
    domain,
    cover: savedCover,
    video: savedVideo.value,
    audio: savedAudio.value,
    mediaRange: mediaRange.value,
    transcript: changedRange ? undefined : savedTranscript,
    source: sourceLink.value,
    ...sourceCredit.value,
    originalText: savedFrontmatterText,
    originalDraft: savedFrontmatterDraft,
  }
  // 音视频提取只留确认后的正文，用户删掉的原话不能另存成新附件。
  let newOriginal =
    organization.value?.original && !(isMedia.value && extracting.value) && (changedRange || !savedOriginal.value)
      ? organization.value.original
      : ''
  const written: string[] = []
  const folder = folderOf(e.path)
  const oldPrefix = attachmentPrefix(folder)
  // 笔记换了层级时，图片的新写法对应原来的写法
  const rebasedImages = new Map<string, string>()
  try {
    for (const p of pictures) {
      if (removedFrames.value.includes(p.index) || !images[p.index]) continue
      const original = images[p.index]
      const sameSize = original.width === p.width && original.zoom === p.zoom
      const caption = pictureCaption(p.index)
      const markup = sameSize && !p.changed ? original.markup : undefined
      images[p.index] = {
        ...original,
        caption,
        width: p.width ?? (p.zoom || (original.markup && sameSize) ? undefined : p.fallbackWidth),
        zoom: p.zoom,
        markup: markup && caption && !original.caption ? addImageCaption(markup, caption) : markup,
      }
      if (!p.changed) continue
      const previous = images[p.index]
      let path = !p.crop ? previous.original : undefined
      if (!path) {
        const rel = await writeImage(title, root, p, p.index)
        written.push(rel)
        path = oldPrefix + rel
      }
      const originalPath = previous.original ?? (props.job.type === '图片' && p.crop ? previous.path : undefined)
      images[p.index] = {
        ...previous,
        path,
        wiki: undefined,
        markup: undefined,
        original: p.crop ? originalPath : undefined,
        crop: originalPath && p.crop ? p.crop : undefined,
      }
      if (props.job.type === '视频') savedFrameUrls.set(path, picUrls[pictures.indexOf(p)])
      if (meta.cover === previous.path) meta.cover = path
    }
    for (const index of [...removedFrames.value].sort((a, b) => b - a)) {
      if (meta.cover === images[index]?.path) meta.cover = ''
      images.splice(index, 1)
    }
    if (!meta.cover && !images[0]?.wiki) meta.cover = images[0]?.path ?? ''
    if (props.job.type === '视频') {
      if (videoFrames.value.length) await appendVideoFrames(root, title, images, written, oldPrefix)
      meta.cover = images[0]?.path ?? ''
    }
    const pending = [...pendingAttachments.value]
    for (const file of pending) {
      const rel = await writeAttachment(root, today().slice(0, 7), file.name, file)
      written.push(rel)
      attachments.push(oldPrefix + rel)
    }
    const destination =
      folder && domain === domainOf(e.path) ? folder : await noteDestination(root, domain, !folder && !copy)
    const prefix = attachmentPrefix(destination)
    if (!folder || prefix !== oldPrefix) {
      // 另存或移动后，软件管理的附件路径随笔记的目录层级调整。
      const link = (relative: string) => attachmentLink(e.path, relative, prefix)
      meta.cover = link(meta.cover)
      if (meta.video) meta.video = link(meta.video)
      if (meta.audio) meta.audio = link(meta.audio)
      if (meta.transcript) meta.transcript = link(meta.transcript)
      images.forEach((image) => {
        if (!image.wiki) {
          const before = image.path
          image.path = link(before)
          if (image.path !== before) rebasedImages.set(image.path, before)
          if (image.markup) image.markup = rebaseImageHtml(image.markup, link)
        }
        if (image.original) image.original = link(image.original)
      })
      submitted.body = rebaseBodyAttachments(submitted.body, link)
      attachments.forEach((path, index) => (attachments[index] = link(path)))
    }
    const newInlineImages = new Map<string, string>()
    // 正文里实际还在用的新图（Markdown 图片和调整过大小写成 <img> 的都算）
    const usedInBody = new Set<string>()
    rebaseBodyAttachments(submitted.body, (path) => (usedInBody.add(path), path))
    for (const [src, image] of inlineImages) {
      if (image.stored || !usedInBody.has(src)) continue
      const rel = await writeAttachment(root, today().slice(0, 7), src.slice('附件/'.length), image.file)
      written.push(rel)
      newInlineImages.set(src, rel)
    }
    const storedLink = (src: string) => {
      const stored = inlineImages.get(src)?.stored ?? newInlineImages.get(src)
      return stored ? `${prefix}${stored}` : src
    }
    submitted.body = rebaseBodyAttachments(submitted.body, storedLink)
    if (newOriginal) {
      newOriginal = rebaseBodyAttachments(newOriginal, storedLink)
      const rel = await writeOriginal(root, today(), title, newOriginal)
      written.push(rel)
      meta.transcript = prefix + rel
    }
    let md = buildMarkdown(submitted, meta, images, attachments)
    // 文件名跟着标题走；标题没改过就不动文件名（笔记可能重名时加过日期，或在 Obsidian 里改过名）
    const keepStem = title === savedTitle.value && !renamed.value
    const stem =
      copy && (!keepStem || e.meta.presentKeys?.includes('schema'))
        ? safeFileTitle(submitted.title)
        : keepStem
          ? e.stem + (copy ? '（副本）' : '')
          : safeFileTitle(title)
    if (recoveryWrite) await recoveryWrite
    const result = copy
      ? await writeNote(root, destination, stem, md)
      : await saveNote(
          root,
          e.path,
          destination,
          stem,
          md,
          overwrite?.expected ?? savedFileContent,
          overwrite ? overwrite.fileId : e.fileId,
        )
    const rel = typeof result === 'string' ? result : result.path
    const numbered = numberedNote(md, submitted.title, stem, rel)
    if (numbered) {
      md = numbered.md
      submitted.title = numbered.title
    }
    for (const [src, stored] of newInlineImages) {
      const image = inlineImages.get(src)
      if (image) image.stored = stored
    }
    savedFileContent = md
    savedFrontmatterText = md
    savedFrontmatterDraft = {
      title: submitted.title,
      domain,
      tags: [...submitted.tags],
      keywords: [...submitted.keywords],
      collectionThought: submitted.collectionThought,
      source: meta.source,
      platform: meta.platform,
      author: meta.author,
      cover: meta.cover,
      video: meta.video ?? '',
      mode: meta.mode,
      audio: meta.audio,
      mediaRange: meta.mediaRange,
      transcript: meta.transcript ?? '',
    }
    const previousRecoveryPath = recoveryPath
    recoveryPath = rel
    await clearEditRecovery(root, previousRecoveryPath).catch(reportRecoveryError)
    if (props.job.type === '视频') {
      const added = images.slice(images.length - videoFrames.value.length)
      for (const [i, frame] of videoFrames.value.entries())
        savedFrameUrls.set(added[i].path, URL.createObjectURL(frame.file))
      for (const [path, before] of rebasedImages) {
        const url = savedFrameUrls.get(before)
        if (!url) continue
        savedFrameUrls.set(path, url)
        savedFrameUrls.delete(before)
      }
      const paths = new Set(images.map((image) => image.path))
      for (const [path, url] of savedFrameUrls) {
        if (!paths.has(path)) {
          if (!picUrls.includes(url)) URL.revokeObjectURL(url)
          savedFrameUrls.delete(path)
        }
      }
    }
    {
      const removed = new Set(removedFrames.value)
      for (const [i, picture] of pics.entries()) {
        const oldIndex = picture.noteImageIndex ?? i
        if (oldIndex === -1) {
          const addedIndex = videoFrames.value.findIndex((frame) => frame.file === picture.file)
          picture.noteImageIndex = addedIndex < 0 ? -2 : images.length - videoFrames.value.length + addedIndex
        } else if (oldIndex >= 0) {
          picture.noteImageIndex = removed.has(oldIndex)
            ? -2
            : oldIndex - [...removed].filter((index) => index < oldIndex).length
        }
      }
      savedFrames.value = images
      videoFrames.value = []
      removedFrames.value = []
    }
    savedImages = images
    savedCrops = submittedCrops
    savedCover = meta.cover
    savedVideo.value = meta.video
    savedAudio.value = meta.audio
    savedTranscript = meta.transcript
    if (form.title.trim() === title) form.title = submitted.title
    savedTitle.value = submitted.title
    renamed.value = false
    savedAttachments.value = attachments
    pendingAttachments.value = []
    baseline.value = JSON.stringify([submitted.title, ...submittedFields.slice(1, -1), false]) + submittedEditorBody
    originalBody = submitted.body
    if (!sourceMode.value && editor.value && editorBody() === submittedEditorBody) {
      // 用编辑器里的写法对照：附件链接换了层级也对得上，没动过的段落才能原样写回
      blockBaseline = buildBlockBaseline(editor.value, submittedEditorBody)
      lastBody = undefined
      originalEditorBody = editorBody()
      baseline.value = JSON.stringify([submitted.title, ...submittedFields.slice(1, -1), false]) + originalEditorBody
    } else {
      originalEditorBody = submittedEditorBody
    }
    if (organization.value) {
      const { mode, mediaSource, imageOnly } = organization.value
      savedOrganization.value = {
        mode,
        mediaSource,
        imageOnly,
        mediaRange: meta.mediaRange ?? null,
        original: newOriginal || (changedRange ? '' : savedOriginal.value),
      }
      organization.value = undefined
      priorState = undefined
      priorFiles = undefined
      if (!dirty.value && !copy && typeof result === 'string') {
        emit('updated', rel, md)
        emit('organized', rel)
        return true
      }
    }
    // 点完保存告诉用户结果：改了领域就说移到了哪里，改了文件名就说新名字
    toast(
      typeof result !== 'string'
        ? result.notice
        : copy
          ? `已另存并打开「${rel.split('/').at(-1)}」。`
          : numbered
            ? duplicateNotice(numbered.title)
            : domainOf(rel) !== domainOf(e.path)
              ? `已保存，并移至“${domain}”。`
              : stem !== e.stem
                ? `已保存，文件名改为“${stem}”。`
                : '已保存。',
    )
    emit('updated', rel, md)
    return true
  } catch (err) {
    // 只清理本次新建的副本，旧附件可能还被其他笔记引用。
    for (const rel of written) await removeAttachment(root, rel).catch(() => {})
    saveError.value = saveFailure(String(err))
    if (!copy && !saveError.value.toSettings && /已被其他程序修改|可能已经被移走或删除/.test(String(err))) {
      saveError.value = null
      emit('fileConflict')
    } else failDialog.value = true
  }
}

async function appendVideoFrames(root: string, title: string, images: NoteImage[], written: string[], prefix = '../') {
  for (const frame of videoFrames.value) {
    const picture = pics.find((pic) => pic.file === frame.file)
    const rel = await writeImage(title, root, { file: frame.file, crop: picture?.crop ?? null }, images.length)
    written.push(rel)
    images.push({
      path: prefix + rel,
      caption: frame.caption,
      width: picture?.width ?? defaultPicWidth(picture?.crop ?? { w: frame.width, h: frame.height }),
    })
  }
}

async function writeOriginal(root: string, date: string, title: string, text: string) {
  return writeAttachment(
    root,
    date.slice(0, 7),
    `${date}-${cutText(safeFileTitle(title), 20)}-原文.txt`,
    new Blob([text], { type: 'text/plain' }),
  )
}
async function save(videoChoice?: boolean, copy = false, overwrite?: { expected: string; fileId?: string | null }) {
  if (organizing.value || saving.value || capturing.value || titleMissing.value || !editor.value) return
  if (reviewing.value) {
    toast('请先应用整理结果，再保存笔记。')
    return
  }
  hideFrameUndo()
  if (needsDomain.value) {
    toast('保存位置已变更，请重新选择领域。', { kind: 'error' })
    return
  }
  applySourceLink()
  if (props.edit && !dirty.value && !copy) return
  if (props.recoveryPaused) emit('acceptVersion')
  if (props.fileBlocked && !copy && !overwrite) {
    emit('fileConflict')
    return
  }
  if (!props.edit && props.job.mode === '本地收藏' && (props.job.type === '视频' || props.job.type === '音频')) {
    if (!props.videoFile && !props.audioFile) {
      toast('请重新导入原文件。', { kind: 'error' })
      return
    }
    videoChoice = !!props.videoFile
  }
  if (!props.edit && props.videoFile && videoChoice === undefined) {
    if (!videoPlayer.value?.paused) videoPlayer.value?.pause()
    askKeepVideo.value = true
    return
  }
  if (!props.edit && videoWithoutText && !videoChoice && !pics.length && !bodyToSave().trim()) {
    toast('请至少保留原视频、截取一张画面，或填写正文。')
    return
  }
  saving.value = true
  saveError.value = null
  if (props.edit) {
    window.clearTimeout(recoveryTimer)
    recoveryTimer = undefined
    try {
      return await saveEdit(props.edit, copy, overwrite)
    } finally {
      saving.value = false
      if (dirty.value) void persistRecovery()
    }
  }
  const title = form.title.trim()
  const root = notesRoot(props.config)
  const domain = domainName.value
  const source = sourceLink.value
  const { platform = '', author = '' } = props.job
  const text = sourceMode.value ? sourceBody.value : editor.value.getText({ blockSeparator: '\n' })
  const submitted: NoteDraft = {
    ...d,
    ...form,
    title,
    summary: form.summary.trim(),
    tags: [...form.tags],
    keywords: [...form.keywords],
    body: bodyToSave(),
    image_captions: [...d.image_captions],
  }
  const pictures = pics.flatMap((p, i) =>
    p.noteImageIndex === -1 || removedDraftPictures.value.includes(i)
      ? []
      : [
          {
            index: i,
            file: p.file,
            crop: p.crop ? { ...p.crop } : null,
            width: p.width ?? defaultPicWidth(p.crop ?? naturals.value[i]),
            caption: d.image_captions[i] ?? '',
            // AI 估的范围偶尔会裁掉正文，留一份原图，以后能恢复。
            retainOriginal: props.job.mode === '本地收藏' || !!p.region || !!p.autoCrop || imageCompare.value,
          },
        ],
  )
  const { images, written, failed, slots } = await writeImages(created, title, root, pictures)
  try {
    if (videoFrames.value.length) await appendVideoFrames(root, title, images, written)
    let transcriptPath = ''
    if (keepTranscript.value) {
      const rel = await writeOriginal(root, created, title, transcript)
      written.push(rel)
      transcriptPath = `../${rel}`
    }
    let video = ''
    let audio = ''
    const retained = videoChoice ? props.videoFile : props.job.mode === '本地收藏' ? props.audioFile : undefined
    if (retained) {
      const ext = /[^.]([.][^.]+)$/.exec(retained.name)?.[1] ?? ''
      const rel = await writeAttachment(
        root,
        created.slice(0, 7),
        `${created}-${cutText(safeFileTitle(title), 20)}-原${props.job.type}${ext}`,
        retained,
      )
      written.push(rel)
      if (props.audioFile) audio = `../${rel}`
      else video = `../${rel}`
    }
    const destination = await noteDestination(root, domain)
    // 正文里粘贴、拖入的新图：只写还在用的，链接按笔记所在层级改成真实路径
    const usedInBody = new Set<string>()
    rebaseBodyAttachments(submitted.body, (path) => (usedInBody.add(path), path))
    const storedInline = new Map<string, string>()
    for (const [src, image] of inlineImages) {
      if (!usedInBody.has(src)) continue
      const rel = await writeAttachment(root, created.slice(0, 7), src.slice('附件/'.length), image.file)
      written.push(rel)
      storedInline.set(src, rel)
    }
    submitted.body = rebaseBodyAttachments(submitted.body, (src) => {
      const stored = storedInline.get(src)
      return stored ? `${destination ? '../' : ''}${stored}` : src
    })
    if (!destination) {
      const atRoot = (relative: string) => relative.replace(/^\.\.\//, '')
      video = atRoot(video)
      audio = atRoot(audio)
      transcriptPath = atRoot(transcriptPath)
      for (const img of images) {
        img.path = atRoot(img.path)
        if (img.original) img.original = atRoot(img.original)
      }
    }
    const meta: NoteMeta = {
      domain,
      type: props.job.type,
      mode: props.job.mode,
      source,
      platform,
      author,
      created,
      collectedAt: new Date().toISOString(),
      cover: images[0]?.path ?? '',
      mediaSource: mediaSource.value,
      video,
      audio,
      mediaRange: props.job.mediaRange,
      transcript: transcriptPath,
    }
    const md = buildMarkdown(submitted, meta, images)
    const stem = safeFileTitle(title)
    const rel = await writeNote(root, destination, stem, md)
    const numbered = numberedNote(md, title, stem, rel)
    if (numbered) toast(duplicateNotice(numbered.title))
    emit('saved', {
      path: rel,
      failedImages: failed,
      ...(failed.length
        ? {
            partial: {
              root,
              path: rel,
              expected: numbered?.md ?? md,
              meta,
              draft: { ...submitted, title: numbered?.title ?? title },
              slots,
            },
          }
        : {}),
      title: numbered?.title ?? title,
      summary: submitted.summary,
      text,
    })
  } catch (e) {
    // 保存失败时编辑中的内容保留（方案第 7 节）；刚写进去的图片删掉，不留没人引用的文件
    for (const rel of written) await removeAttachment(root, rel).catch(() => {})
    saveError.value = saveFailure(String(e))
    failDialog.value = true
  } finally {
    saving.value = false
  }
}

const finder = ref<InstanceType<typeof NoteFind>>()
function showMatch(item: NoteMatch) {
  if (item.area === '转写稿' || item.area === '原文') {
    if (!comparing.value || videoPanel.value) switchFromVideo(true)
  } else if (item.area === '图片文字' && imageCompare.value) {
    const index = item.image
      ? pics.findIndex((p, i) => (p.noteImageIndex ?? i) + 1 === item.image)
      : imageIndexAtBlock(item.element)
    if (comparisonImages.value.some((img) => img.originalIndex === index)) {
      if (!comparing.value || videoPanel.value) switchFromVideo(true)
      activeImage.value = index
    } else if (comparing.value) setComparing(false)
  } else if (item.element.closest('.props-area') && (comparing.value || videoPanel.value)) switchFromVideo(false)
}
const confirmingDiscard = ref(false)

// Esc 优先收起局部状态，笔记编辑模式再复用返回入口。
function onKey(e: KeyboardEvent) {
  if (!props.active || organizing.value || videoExpanded.value || e.defaultPrevented || e.isComposing) return
  if (finder.value && hasPrimaryModifier(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    void finder.value.open()
    return
  }
  if (hasPrimaryModifier(e) && !e.shiftKey && !e.altKey && !(e.metaKey && e.ctrlKey) && e.key.toLowerCase() === 's') {
    if (askKeepVideo.value || zoomFrame.value) return
    e.preventDefault()
    save()
  } else if (e.key === 'Escape') {
    if (e.repeat || failDialog.value) return
    e.preventDefault()
    if (finder.value?.close()) return
    if (oldTab.value) oldTab.value = false
    else if (comparing.value) setComparing(false)
    else if (confirmingDiscard.value) confirmingDiscard.value = false
    else if (props.edit) emit('back')
  }
}
onMounted(() => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('resize', updateLink)
})
onBeforeUnmount(() => {
  window.clearTimeout(recoveryTimer)
  // 先写好恢复副本，清理时才知道哪些图片还在用
  const recovered = persistRecovery()
  if (props.edit) void recovered.then(() => cleanReplacedAttachments()).catch(() => {})
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', updateLink)
  clearTimeout(draftTimer)
  editor.value?.destroy()
  picUrls.forEach((u) => URL.revokeObjectURL(u))
})
</script>

<template>
  <main
    ref="confirmEl"
    class="confirm"
    :class="{ comparing }"
    :data-highlight-color="config.highlightColor"
    :data-annotation-style="config.annotationStyle"
    :style="annotationCss(config)"
    :inert="saving && (!edit || !!organization)"
    :aria-busy="saving"
  >
    <article ref="paperEl" class="paper" @scroll="updateLink">
      <div class="paper-inner" :class="{ organizing }">
        <NoteFind
          v-if="edit"
          ref="finder"
          :inert="organizing"
          :root="confirmEl"
          :target="searchTarget"
          :ready="!!editor"
          :title="form.title"
          :extracted="extracting && job.type === '图片'"
          :revision="bodyTick"
          @reveal="showMatch"
        >
          <button v-press class="back" @click="emit('back')">
            <ChevronLeft :size="18" aria-hidden="true" />收藏库
          </button>
          <template #status>
            <span v-if="organization || dirty" class="draft-label" role="status">{{
              reviewing ? '整理结果可编辑' : organization ? '已应用，尚未保存' : '尚未保存'
            }}</span>
          </template>
        </NoteFind>
        <label class="editable title-line" :inert="organizing" style="view-transition-name: note-title">
          <textarea
            v-model="form.title"
            class="title"
            rows="1"
            maxlength="30"
            aria-label="标题"
            placeholder="标题"
            spellcheck="false"
            @keydown.enter.prevent
          />
          <Pencil class="edit-hint" :size="20" duotone aria-hidden="true" />
        </label>
        <p v-if="titleMissing" class="field-error">请填写标题。</p>

        <label
          v-if="!extracting"
          class="editable summary"
          :inert="organizing"
          style="view-transition-name: note-summary"
        >
          <textarea v-model="form.summary" rows="1" aria-label="这条讲什么" placeholder="用一句话概括内容" />
          <Pencil class="edit-hint" :size="16" duotone aria-hidden="true" />
        </label>

        <!-- 对照原文时才出现：右栏属性的只读摘要，点一下回到属性信息去修改 -->
        <button
          v-if="comparing && !mediaPreview"
          v-press
          class="meta-row"
          style="view-transition-name: meta-row"
          title="在右侧属性栏修改"
          @click="setComparing(false)"
        >
          <span class="meta"><Folder :size="14" aria-hidden="true" />{{ domainName }}</span>
          <span v-for="t in form.tags" :key="t" class="meta-chip">{{ t }}</span>
          <span class="meta-sep" aria-hidden="true" />
          <span class="meta meta-source"
            ><component :is="sourceIcon" :size="14" aria-hidden="true" /><span class="meta-source-parts"
              ><span v-for="(part, idx) in [job.fileName, duration, mediaSource, created].filter(Boolean)" :key="idx">{{
                part
              }}</span></span
            ></span
          >
        </button>

        <div v-if="pics.length" class="pics" :inert="organizing">
          <figure
            v-for="(p, i) in pics"
            v-show="pictureVisible(i)"
            :key="picUrls[i]"
            class="pic"
            :data-picture="(p.noteImageIndex ?? i) + 1"
            :class="{ 'pic-menu-open': pictureMenu === i, 'pic-sized': naturals[i].w }"
            :style="cropView(i).fig"
            @contextmenu.prevent.stop="openPictureMenu(i, $event)"
            @focusout="leavePictureMenu"
          >
            <button
              type="button"
              class="pic-crop"
              aria-label="查看大图"
              :style="cropView(i).box"
              @click="openPreview(picUrls[i], $event)"
            >
              <img
                :src="picUrls[i]"
                :alt="pictureCaption(p.noteImageIndex ?? i)"
                :style="cropView(i).img"
                @load="onPicLoad(i, $event)"
              />
            </button>
            <button
              class="pic-resize"
              aria-label="调整图片大小"
              title="拖动这个角，放大或缩小图片"
              data-focus-title="按右箭头放大，按左箭头缩小"
              aria-description="按右箭头放大，按左箭头缩小"
              @pointerdown.stop.prevent="startResize(i, $event)"
              @pointermove="moveResize"
              @pointerup="endResize"
              @pointercancel="endResize"
              @lostpointercapture="endResize"
              @keydown="resizeKey(i, $event)"
            >
              <span aria-hidden="true"></span>
            </button>
            <button
              type="button"
              class="frame-remove"
              aria-label="删除图片"
              title="删除图片"
              :disabled="saving"
              @click="askPictureDelete(i)"
            >
              <X :size="12" aria-hidden="true" data-ai-no-spin />
            </button>
            <button
              v-press="'icon'"
              type="button"
              class="pic-menu"
              aria-label="图片操作"
              :aria-expanded="pictureMenu === i"
              @click.stop="pictureMenu = pictureMenu === i ? null : i"
              @keydown.esc.stop="closePictureMenu"
            >
              ⋯
            </button>
            <div
              class="pic-tools"
              :class="{ 'pic-tools-open': pictureMenu === i }"
              @click="closePictureMenu"
              @keydown.esc.stop="closePictureMenu"
            >
              <button v-press title="复制图片" :disabled="copyingPicture" @click="copyPicture(i)">复制</button>
              <button v-press aria-label="调整裁剪" title="调整裁剪" @click="cropping = i">裁剪</button>
              <button
                v-if="p.crop || p.width !== undefined"
                v-press
                :title="p.crop ? (p.width !== undefined ? '恢复原图和默认尺寸' : '恢复原图') : '恢复默认尺寸'"
                @click="resetPicture(i)"
              >
                恢复
              </button>
            </div>
          </figure>
          <p v-if="cropNote && (!edit || organization)" class="pic-note">{{ cropNote }}</p>
        </div>
        <p v-if="missingImagesText" class="body-notice" role="status">{{ missingImagesText }}</p>
        <div v-if="missingFrames.length" class="pics">
          <div v-for="n in missingFrames" :key="n" class="missing-item">
            <div class="pic-missing"><ImageOff :size="22" aria-hidden="true" />{{ missingLabel() }}</div>
            <button v-if="!saving" v-press type="button" class="link danger" @click="removedFrames.push(n)">
              删除图片
            </button>
          </div>
        </div>
        <div v-if="edit?.attachmentsHome?.kind === 'moved' && missingCount" class="missing-actions">
          <button
            v-if="edit.attachmentsHome.kind === 'moved'"
            v-press
            type="button"
            class="link"
            @click="emit('restoreAttachments', edit.attachmentsHome.folder!)"
          >
            移回原处
          </button>
        </div>

        <p v-if="recoveryError" class="body-notice" role="alert">{{ recoveryError }}</p>
        <div class="toolbar-row" :class="{ canOrganize: !!edit }">
          <EditorToolbar
            v-if="editor && !sourceMode"
            :editor="editor"
            :inert="organizing"
            :can-insert-image="true"
            @insert-image="inlineImagePicker?.click()"
          />
          <OrganizeMenu
            v-if="edit && !organization"
            :config="config"
            :prompts="prompts"
            :tags="existingTags"
            :source="organizeSource"
            :current="noteMode"
            :active="active"
            :blocked="saving || fileBlocked || capturing"
            @configure="emit('goSettings', $event)"
            @transcribed="cachedSpeech = $event"
            @preview="playerEl?.pause()"
            @busy="organizing = $event"
            @result="previewOrganization"
          />
          <input ref="inlineImagePicker" type="file" accept="image/*" multiple hidden @change="pickInlineImages" />
        </div>

        <p v-if="sourceMode" class="body-notice">正文含暂不支持的 HTML，可在下方编辑 Markdown 源码。</p>
        <div ref="bodyWrap" class="body-wrap" :inert="organizing" style="view-transition-name: note-body">
          <MediaSummary v-if="mediaName && (noteMode === '本地收藏' || savedAudio)" v-bind="mediaInfo">
            <template v-if="savedAudio && retainedPath && !mediaPreview" #default>
              <audio
                ref="audioPlayer"
                :src="recordingUrl || undefined"
                @loadedmetadata="loadMetadata"
                @timeupdate="playTime = audioPlayer?.currentTime ?? 0"
                @play="playing = true"
                @pause="playing = false"
                @ended="playing = false"
                @error="playbackFailed = true"
              />
              <div class="video-controls recording-controls">
                <button
                  v-press="'icon'"
                  type="button"
                  class="video-icon"
                  :aria-label="loadingAudio ? '读取声音…' : playing ? '暂停' : '播放'"
                  :disabled="loadingAudio"
                  @click="toggleRecording"
                >
                  <component
                    :is="loadingAudio ? LoaderCircle : playing ? Pause : Play"
                    :class="{ 'pause-icon': playing }"
                    :size="16"
                  />
                </button>
                <input
                  class="video-progress"
                  :style="{ '--played': playbackPercent }"
                  aria-label="音频进度"
                  type="range"
                  min="0"
                  :max="playDuration"
                  :disabled="!playDuration"
                  step="0.01"
                  :value="playTime"
                  @input="seekFromSlider"
                />
                <span class="video-clock"
                  >{{ cueTime(playTime) }} / {{ cueTime(clockDuration || mediaInfo.seconds || 0) }}</span
                >
              </div>
              <p v-if="playbackFailed" role="status" class="video-status">无法播放原文件，请在附件中打开原音频。</p>
            </template>
          </MediaSummary>
          <p v-if="showNoSpeech" class="body-notice body-notice-video">没识别到视频里的说话内容。</p>
          <textarea
            v-if="sourceMode"
            v-model="sourceBody"
            class="body-raw"
            aria-label="Markdown 正文源码"
            spellcheck="false"
            autocorrect="off"
            autocapitalize="off"
            @input="onSourceInput"
          />
          <EditorContent v-else :editor="editor" class="body" @click="onBodyClick" />
          <MediaSummary v-if="mediaName && noteMode !== '本地收藏' && !savedAudio" v-bind="mediaInfo" />
          <Transition name="paste-undo">
            <button
              v-if="pasteUndo"
              ref="pasteUndoEl"
              v-press
              type="button"
              class="primary paste-undo"
              :class="{ 'at-block': pasteUndo.atBlock }"
              :style="{ left: `${pasteUndo.x}px`, top: `${pasteUndo.y}px` }"
              title="改为粘贴原文本，# 和 ``` 等符号原样保留"
              @mousedown.prevent
              @mouseenter="holdPasteUndo"
              @mouseleave="releasePasteUndo"
              @click="undoPasteFormat"
            >
              <Undo2 :size="16" aria-hidden="true" />仅粘贴文本，不排版 Markdown
            </button>
          </Transition>
        </div>
      </div>
    </article>

    <aside class="side" :inert="organizing">
      <div class="tabs" role="tablist" aria-label="右栏">
        <button v-if="organization" v-press role="tab" class="tab" :aria-selected="oldTab" @click="showOldNote">
          原笔记
        </button>
        <button
          v-if="imageCompare"
          v-press
          role="tab"
          class="tab"
          :aria-selected="comparing"
          @click="switchFromVideo(true)"
        >
          原图对照
        </button>
        <button
          v-else-if="textCompare"
          role="tab"
          class="tab"
          :aria-selected="comparing"
          @click="switchFromVideo(true)"
        >
          {{ mediaPreview || (edit && originalArea(job.type) === '转写稿') ? '转写稿' : '原文对照' }}
        </button>
        <button
          v-press
          role="tab"
          class="tab"
          :aria-selected="!oldTab && !comparing && !videoPanel"
          @click="switchFromVideo(false)"
        >
          属性信息
        </button>
        <button
          v-if="job.type === '视频' && (videoFile || savedVideo || savedImages.length)"
          role="tab"
          class="tab"
          :aria-selected="videoPanel"
          @click="showVideo()"
        >
          视频画面
        </button>
        <span class="tab-indicator" aria-hidden="true"></span>
      </div>

      <div class="tab-panels">
        <section v-if="oldTab && organization" class="side-main old-note">
          <h3>{{ organization.before.title }}</h3>
          <p v-if="organization.before.summary">{{ organization.before.summary }}</p>
          <button
            v-for="image in comparisonImages"
            :key="image.url"
            class="old-image"
            @click="openPreview(image.url, $event)"
          >
            <img :src="image.url" :alt="image.name" />
          </button>
          <MediaSummary v-if="retainedPath" v-bind="mediaInfo" />
          <EditorContent v-if="oldEditor" :editor="oldEditor" class="body" />
          <div v-else class="old-source">{{ organization.before.body }}</div>
        </section>
        <Transition name="sidebar-tab">
          <div v-if="keepPlayer || videoPanel" v-show="showPlayer" class="side-main video-panel" :inert="!showPlayer">
            <dialog
              id="expanded-note-video"
              ref="expandedVideo"
              class="expanded-video"
              aria-label="视频画面"
              @close="closeExpandedVideo"
              @cancel="isWindows && dismissVideo($event)"
            >
              <header class="expanded-video-header">
                <strong>视频画面</strong>
                <button
                  v-press="'icon'"
                  class="dialog-close"
                  type="button"
                  aria-label="关闭放大视频"
                  @click="dismissVideo"
                >
                  <X :size="16" aria-hidden="true" />
                </button>
              </header>
            </dialog>
            <Teleport defer to="#expanded-note-video" :disabled="!videoExpanded">
              <div
                class="video-unit"
                :class="{ synced: mediaPreview && !videoExpanded }"
                :style="{ '--video-aspect': videoAspect }"
              >
                <audio
                  v-if="audioUrl"
                  ref="audioPlayer"
                  :src="audioUrl"
                  :muted="muted"
                  :volume.prop="volume"
                  :playbackRate.prop="speed"
                  preload="metadata"
                  @loadedmetadata="loadMetadata"
                  @timeupdate="playTime = audioPlayer?.currentTime ?? 0"
                  @play="playing = true"
                  @pause="playing = false"
                  @ended="playing = false"
                  @error="playbackFailed = true"
                />
                <div v-if="audioUrl" class="audio-preview">
                  <span class="audio-title"
                    ><AudioLines :size="16" /><span>{{ mediaName || job.fileName }}</span></span
                  >
                  <div v-if="job.waveform?.length" class="waveform">
                    <span
                      v-for="(peak, i) in job.waveform"
                      :key="i"
                      :class="{ played: i * playDuration < playTime * job.waveform.length }"
                      :style="{ height: peak * 100 + '%' }"
                    ></span>
                    <input
                      type="range"
                      aria-label="音频进度"
                      min="0"
                      step="0.01"
                      :max="playDuration"
                      :value="playTime"
                      @input="seekFromSlider"
                    />
                  </div>
                </div>
                <video
                  v-if="videoUrl"
                  ref="videoPlayer"
                  :playbackRate.prop="speed"
                  playsinline
                  :src="keepPlayer || mediaRange ? videoUrl : `${videoUrl}#t=0.1`"
                  :muted="muted"
                  :volume.prop="volume"
                  preload="metadata"
                  class="video-player"
                  @click="mediaPreview && togglePlayback()"
                  @error="playbackFailed = true"
                  @loadedmetadata="loadMetadata"
                  @timeupdate="playTime = videoPlayer?.currentTime ?? 0"
                  @play="playing = true"
                  @pause="playing = false"
                  @ended="playing = false"
                />
                <div v-if="videoUrl || audioUrl" class="video-controls">
                  <button
                    v-press="'icon'"
                    type="button"
                    class="video-icon"
                    :aria-label="playing ? '暂停' : '播放'"
                    :title="playing ? '暂停' : '播放'"
                    @click="togglePlayback"
                  >
                    <component :is="playing ? Pause : Play" :class="{ 'pause-icon': playing }" :size="16" />
                  </button>
                  <div v-if="!audioUrl || !job.waveform?.length" class="video-track">
                    <input
                      class="video-progress"
                      :style="{ '--played': playbackPercent }"
                      :aria-label="audioUrl ? '音频进度' : '视频进度'"
                      type="range"
                      min="0"
                      :max="playDuration"
                      step="0.01"
                      :value="playTime"
                      @input="seekFromSlider"
                    />
                  </div>
                  <span v-if="mediaPreview" class="video-clock"
                    ><span>{{ cueTime(playTime) }}</span> / {{ cueTime(clockDuration) }}</span
                  >
                  <span v-else class="video-clock"
                    >{{ playbackTime(playTime) }} / {{ playbackTime(clockDuration) }}</span
                  >
                  <label v-if="mediaPreview" class="playback-rate">
                    {{ speed }}×
                    <select v-model.number="speed" aria-label="播放速度">
                      <option v-for="rate in RATES" :key="rate" :value="rate">{{ rate }}×</option>
                    </select>
                  </label>
                  <div class="video-sound">
                    <button
                      v-press="'icon'"
                      type="button"
                      class="video-icon"
                      :aria-label="muted ? '取消静音' : '静音'"
                      :title="muted ? '取消静音' : '静音'"
                      @click="muted = !muted"
                    >
                      <component :is="muted ? VolumeMute : Volume" :size="16" />
                    </button>
                    <div class="video-volume-popup">
                      <input
                        class="video-volume"
                        aria-label="音量"
                        type="range"
                        min="0"
                        max="1"
                        step="0.05"
                        :value="volume"
                        @input="changeVolume"
                      />
                    </div>
                  </div>
                  <button
                    v-if="!audioUrl && !videoExpanded"
                    type="button"
                    class="video-icon"
                    title="放大视频"
                    aria-label="放大视频"
                    @click="expandVideo"
                  >
                    <Expand :size="16" />
                  </button>
                  <button
                    v-if="!mediaPreview && !videoExpanded"
                    v-press="'icon'"
                    type="button"
                    class="video-icon video-capture-compact"
                    aria-label="截取当前画面"
                    title="截取当前画面"
                    :disabled="capturing || saving"
                    @click="captureVideoFrame()"
                  >
                    <Camera :size="16" aria-hidden="true" />
                  </button>
                </div>
                <Transition name="sidebar-tab">
                  <div
                    v-if="!audioUrl"
                    v-show="showFrames"
                    ref="frameDetails"
                    class="frame-details"
                    :inert="!showFrames"
                  >
                    <template v-if="relatedGroup">
                      <div class="video-heading-row">
                        <h3 class="video-heading">
                          <span v-if="relatedGroup.number" class="reference-count"
                            >第 {{ relatedGroup.number }} 节</span
                          >
                          关联画面
                        </h3>
                        <button v-press type="button" class="link related-all" @click="allFrames">
                          全部画面<ChevronRight :size="14" />
                        </button>
                      </div>
                      <div v-for="item in relatedGroup.items" :key="item.frame" class="related-frame">
                        <div class="reference-item" :style="{ '--video-aspect': videoAspect }">
                          <button
                            type="button"
                            class="reference-frame zoom-thumb"
                            :aria-current="selectedFrame === item.frame"
                            :aria-label="'定位到 ' + cueTime(item.time) + '，' + item.evidence"
                            @click="showRelatedFrame(item.frame)"
                          >
                            <img v-if="previews[item.time]" :src="previews[item.time]" alt="" />
                            <span class="frame-time">{{ cueTime(item.time) }}</span>
                          </button>
                        </div>
                        <button v-press type="button" class="related-label" @click="showRelatedFrame(item.frame)">
                          {{ item.evidence }}
                        </button>
                        <button
                          v-press
                          type="button"
                          class="link related-insert"
                          :class="{ inserted: insertedFrames.has(item.frame) }"
                          :aria-disabled="capturing || saving"
                          :title="insertedFrames.has(item.frame) ? '在正文中查看' : '插到对应段落下方'"
                          @mousedown.prevent
                          @click="insertFrame(item)"
                        >
                          <component :is="insertedFrames.has(item.frame) ? Check : Plus" :size="16" />
                          {{ insertedFrames.has(item.frame) ? '已插入' : '插入正文' }}
                        </button>
                      </div>
                    </template>
                    <template v-else>
                      <template v-if="!videoExpanded">
                        <button
                          v-if="selectedGroup && selectedFrame"
                          v-press
                          type="button"
                          class="link related-back"
                          @click="showRelatedFrame(selectedFrame)"
                        >
                          <ChevronLeft :size="14" />返回本节画面
                        </button>
                        <p v-if="!videoUrl" class="video-status">
                          {{
                            videoLoadError
                              ? '无法读取原视频。'
                              : savedVideo
                                ? '正在读取原视频。'
                                : '未保留原视频，只可查看已截取的画面。'
                          }}
                        </p>
                        <p v-if="frameTimes?.length === 0" class="video-status">
                          未选到可用画面。{{ contrastText ? '已按语音整理。' : '可手动截取画面。' }}
                        </p>
                        <p v-else-if="frameTimes?.length && !contrastText" class="video-status">
                          {{
                            (edit ? mediaSource === MEDIA_SOURCE.framesExtra : job.supplement?.trim())
                              ? '本次分析了视频画面和补充文字，未生成转写稿。'
                              : '本次仅分析视频画面，未生成转写稿。'
                          }}
                        </p>
                        <p v-else-if="videoWithoutText && videoFile && !edit" class="video-status">
                          可以截取喜欢的画面，也可以保留原视频。
                        </p>
                        <div class="video-heading-row">
                          <h3 class="video-heading">
                            已截取画面
                            <span class="frame-count">{{ frameCount }} 张</span>
                          </h3>
                          <button
                            v-if="videoUrl && !videoExpanded"
                            v-press
                            class="btn btn-secondary video-capture-button"
                            :disabled="capturing || saving"
                            @click="captureVideoFrame()"
                          >
                            <Camera :size="16" aria-hidden="true" />
                            截取当前画面
                          </button>
                        </div>
                        <div class="video-frames" :style="{ '--video-aspect': videoAspect }">
                          <template v-for="(frame, i) in savedFrames" :key="frame.path">
                            <div v-if="!removedFrames.includes(i)" class="video-frame">
                              <button
                                type="button"
                                class="video-thumb zoom-thumb"
                                :aria-label="'放大 ' + frame.caption"
                                @click="openPreview(savedFrameUrls.get(frame.path) ?? '', $event)"
                              >
                                <img
                                  v-if="savedFrameUrls.get(frame.path)"
                                  :src="savedFrameUrls.get(frame.path)"
                                  :alt="frame.caption"
                                />
                              </button>
                              <button
                                v-if="videoUrl"
                                type="button"
                                class="frame-time"
                                :aria-label="'跳到 ' + frame.caption"
                                @click="seekFrame(frame.caption)"
                              >
                                {{ frameLabel(frame.caption) }}
                              </button>
                              <span v-else class="frame-time">{{ frameLabel(frame.caption) }}</span>
                              <button
                                v-press
                                type="button"
                                class="frame-remove"
                                :disabled="saving"
                                aria-label="移除截图"
                                title="移除截图"
                                @click="frameToDelete = { saved: true, index: i }"
                              >
                                <X :size="12" aria-hidden="true" data-ai-no-spin />
                              </button>
                            </div>
                          </template>
                          <div v-for="(frame, i) in videoFrames" :key="frameUrls[i]" class="video-frame">
                            <button
                              type="button"
                              class="video-thumb zoom-thumb"
                              :aria-label="'放大 ' + frame.caption"
                              @click="openPreview(frameUrls[i] ?? '', $event)"
                            >
                              <img v-if="frameUrls[i]" :src="frameUrls[i]" :alt="frame.caption" />
                            </button>
                            <button
                              v-if="videoUrl"
                              type="button"
                              class="frame-time"
                              :aria-label="'跳到 ' + frame.caption"
                              @click="seekFrame(frame.caption)"
                            >
                              {{ frameLabel(frame.caption) }}
                            </button>
                            <span v-else class="frame-time">{{ frameLabel(frame.caption) }}</span>
                            <button
                              v-press
                              type="button"
                              class="frame-remove"
                              :disabled="saving"
                              aria-label="移除截图"
                              title="移除截图"
                              @click="frameToDelete = { saved: false, index: i }"
                            >
                              <X :size="12" aria-hidden="true" data-ai-no-spin />
                            </button>
                          </div>
                        </div>
                      </template>
                      <div v-if="marks.length" class="frame-navigation">
                        <button
                          type="button"
                          class="reference-toggle"
                          :aria-expanded="referencesOpen"
                          title="从视频中自动选取，供 AI 整理内容时参考。"
                          @click="toggleReferences"
                        >
                          <ChevronRight :size="16" aria-hidden="true" />AI 参考画面
                          <span class="reference-count">{{ marks.length }} 张</span>
                        </button>
                        <div
                          v-if="marks.length > 1 && (referencesOpen || leaving)"
                          class="reference-actions"
                          :inert="leaving"
                        >
                          <button
                            v-press="'icon'"
                            type="button"
                            class="video-icon"
                            aria-label="上一个关键画面"
                            title="上一张参考画面"
                            :disabled="previousMark === undefined"
                            @click="jumpToMark(previousMark)"
                          >
                            <ChevronRight class="previous-mark" :size="16" />
                          </button>

                          <button
                            v-press="'icon'"
                            type="button"
                            class="video-icon"
                            aria-label="下一个关键画面"
                            title="下一张参考画面"
                            :disabled="nextMark === undefined"
                            @click="jumpToMark(nextMark)"
                          >
                            <ChevronRight :size="16" />
                          </button>
                        </div>
                      </div>
                      <div
                        v-if="(referencesOpen || leaving) && marks.length"
                        class="reference-grid"
                        :class="{ 'strip-leaving': leaving }"
                        :inert="leaving"
                      >
                        <div v-for="time in marks" :key="time" class="reference-item">
                          <button
                            type="button"
                            class="reference-frame zoom-thumb"
                            title="点击跳转到视频中的对应位置。"
                            :aria-current="Math.abs(time - playTime) < 0.05"
                            :aria-label="`定位到 ${frameSeconds(time)} 秒`"
                            @click="jumpToMark(time)"
                          >
                            <img v-if="previews[time]" :src="previews[time]" alt="" />
                            <span class="frame-time">{{ playbackTime(time) }}</span>
                          </button>
                          <button
                            class="reference-add"
                            type="button"
                            :class="{ added: addedTimes.has(time) }"
                            :aria-disabled="capturing || saving || addedTimes.has(time)"
                            :aria-label="
                              addedTimes.has(time)
                                ? `${frameSeconds(time)} 秒的画面已添加到笔记`
                                : `添加 ${frameSeconds(time)} 秒的画面`
                            "
                            :title="addedTimes.has(time) ? '已添加到笔记。' : '将软件自动截取的画面保存到笔记。'"
                            @mousedown.prevent
                            @click="captureVideoFrame(time)"
                          >
                            <Transition name="status-swap"
                              ><component :is="addedTimes.has(time) ? Check : Plus" :size="16"
                            /></Transition>
                          </button>
                        </div>
                      </div>
                    </template>
                  </div>
                </Transition>
                <Transition name="sidebar-tab">
                  <TranscriptPanel
                    v-if="mediaPreview"
                    v-show="comparing && !videoExpanded"
                    ref="transcription"
                    :inert="!comparing || videoExpanded"
                    :visible="comparing && !videoExpanded"
                    :rows="rows"
                    :current="current"
                    :active="activeMatch"
                    :failed="playbackFailed || videoLoadError"
                    :ready="playDuration > 0"
                    @seek="replay"
                    @scroll="updateLink"
                  />
                </Transition>
                <div v-if="videoExpanded" class="video-capture">
                  <span class="frame-count">已截取 {{ frameCount }} 张</span>
                  <button
                    v-press
                    class="btn btn-secondary video-capture-button"
                    :disabled="capturing || saving"
                    @click="captureVideoFrame()"
                  >
                    <Camera :size="16" aria-hidden="true" />
                    截取当前画面
                  </button>
                </div>
              </div>
            </Teleport>
          </div>
        </Transition>
        <Transition name="sidebar-tab">
          <div
            v-show="!oldTab && !videoPanel && !comparing"
            :inert="oldTab || videoPanel || comparing"
            class="side-main props-area"
          >
            <!-- 文件名就是标题：两边改的是同一个东西（文件名里不允许的字符保存时换成“-”） -->
            <label class="file-field">
              <h3>文件名</h3>
              <span class="name-input">
                <input
                  :value="fileName"
                  spellcheck="false"
                  aria-label="文件名"
                  @input="typeFileName"
                  @blur="nameInput = null"
                />
                <span class="ext">.md</span>
              </span>
            </label>

            <p v-if="needsDomain" class="field-error">保存位置已变更，请重新选择领域。</p>
            <NoteProps
              v-model:tags="form.tags"
              v-model:keywords="form.keywords"
              v-model:collection-thought="form.collectionThought"
              :domain-id="needsDomain ? -2 : form.domainId"
              :domains="availableDomains"
              :existing-tags="existingTags"
              :domain-fallback="job.domainFallback"
              :preserved-labels="edit?.meta.preservedLabels"
              :suggested-domain="suggestedDomain"
              @update:domain-id="chooseDomain($event)"
              @new-domain="startNewDomain"
            />

            <div class="source">
              <h3>来源信息</h3>
              <dl class="facts">
                <div v-if="pics.length" class="fact">
                  <dt><ImageIcon :size="16" />图片</dt>
                  <dd>{{ pics.length }} 张</dd>
                </div>
                <div v-else-if="!edit" class="fact">
                  <dt><component :is="sourceIcon" :size="16" />{{ job.type }}文件</dt>
                  <dd class="file">{{ job.fileName }}</dd>
                </div>
                <div v-if="edit && sourceCredit.platform" class="fact">
                  <dt><Globe :size="16" />平台</dt>
                  <dd data-note-field="平台">{{ sourceCredit.platform }}</dd>
                </div>
                <div v-if="edit && sourceCredit.author" class="fact">
                  <dt><User :size="16" />作者</dt>
                  <dd class="file" data-note-field="作者">{{ sourceCredit.author }}</dd>
                </div>
                <div v-if="edit && retainedPath" class="fact">
                  <dt><component :is="sourceIcon" :size="16" />{{ job.type }}文件</dt>
                  <dd class="file" :title="retainedPath.split('/').at(-1)">{{ retainedPath.split('/').at(-1) }}</dd>
                </div>
                <div v-if="duration" class="fact">
                  <dt><Clock :size="16" />{{ mediaRange ? '所选片段' : '时长' }}</dt>
                  <dd>{{ duration }}</dd>
                </div>
                <div v-if="!edit?.meta.presentKeys || edit.meta.presentKeys.includes('mode')" class="fact">
                  <dt><FileText :size="16" />整理方式</dt>
                  <dd>{{ noteMode }}</dd>
                </div>
                <div v-if="mediaSource" class="fact">
                  <dt><Mic :size="16" />分析依据</dt>
                  <dd>{{ mediaSource }}</dd>
                </div>
                <div class="fact" :class="{ 'editing-source': sourceEdit !== null }">
                  <dt><Link2 :size="16" />来源链接</dt>
                  <dd class="file link-text">
                    <template v-if="sourceEdit !== null">
                      <input
                        ref="sourceInput"
                        v-model="sourceEdit"
                        type="text"
                        aria-label="来源链接"
                        spellcheck="false"
                        autocorrect="off"
                        autocapitalize="off"
                        @paste="pasteSource"
                        @input="pastedShare = undefined"
                        @keydown.enter.stop.prevent="applySourceLink"
                        @keydown.esc.stop.prevent="sourceEdit = null"
                      />
                      <button v-press type="button" class="link" @mousedown.prevent @click="applySourceLink">
                        确定
                      </button>
                    </template>
                    <template v-else>
                      <a
                        v-if="/^https?:\/\//i.test(sourceLink)"
                        data-note-field="来源"
                        :href="sourceLink"
                        @click.prevent="openSourceLink"
                      >
                        {{ sourceLink }}
                      </a>
                      <span v-else-if="sourceLink" data-note-field="来源">{{ sourceLink }}</span>
                      <button v-if="sourceLink" v-press type="button" class="link" @click="copySourceLink">复制</button>
                      <button v-press type="button" class="link" @click="editSourceLink">
                        {{ sourceLink ? '编辑' : '添加来源链接' }}
                      </button>
                    </template>
                  </dd>
                </div>
                <div class="fact">
                  <dt><CalendarDays :size="16" />收藏日期</dt>
                  <dd data-note-field="收藏日期">{{ created }}</dd>
                </div>
              </dl>
              <template v-if="edit">
                <div class="attachment-heading">
                  <h3>附件 <InfoTip text="可添加相关文件。保存修改后，附件会复制到收藏库。" /></h3>
                  <button
                    v-press="'icon'"
                    type="button"
                    class="link attachment-add"
                    :disabled="saving"
                    @click="attachmentPicker?.click()"
                  >
                    <Plus :size="14" aria-hidden="true" /><span>添加附件</span>
                  </button>
                  <input ref="attachmentPicker" type="file" multiple hidden @change="pickAttachments" />
                </div>
                <ul
                  v-if="savedMedia || savedAttachments.length || pendingAttachments.length"
                  class="facts note-attachments"
                >
                  <li v-if="savedMedia">
                    <component :is="job.type === '音频' ? Mic : Video" :size="16" aria-hidden="true" />
                    <button
                      class="attachment-name attachment-open"
                      :title="savedMedia.split('/').pop()"
                      :disabled="job.type === '音频' && !retainedPath"
                      @click="openNoteAttachment(savedMedia)"
                    >
                      {{ savedMedia.split('/').pop() }}
                    </button>
                    <span class="attachment-status">{{
                      job.type === '音频' ? (retainedPath ? '原音频' : '找不到原文件') : '原视频'
                    }}</span>
                  </li>
                  <li v-for="(path, i) in savedAttachments" :key="path">
                    <FileText :size="16" aria-hidden="true" />
                    <button
                      class="attachment-name attachment-open"
                      :title="path.split('/').pop()"
                      @click="openNoteAttachment(path)"
                    >
                      {{ path.split('/').pop() }}
                    </button>
                    <button
                      v-press
                      class="link"
                      :disabled="saving"
                      @click="attachmentToRemove = { index: i, pending: false }"
                    >
                      移除
                    </button>
                  </li>
                  <li v-for="(file, i) in pendingAttachments" :key="i">
                    <FileText :size="16" aria-hidden="true" />
                    <span class="attachment-name" :title="file.name">{{ file.name }}</span>
                    <span class="attachment-status">待保存</span>
                    <button
                      v-press
                      class="link"
                      :disabled="saving"
                      @click="attachmentToRemove = { index: i, pending: true }"
                    >
                      移除
                    </button>
                  </li>
                </ul>
                <p v-else class="attachment-empty">无</p>
              </template>
            </div>
          </div>
        </Transition>
        <Transition name="sidebar-tab">
          <OriginalImagePanel
            v-if="imageCompare"
            v-show="comparing && !videoPanel"
            v-model:active="activeImage"
            :inert="!comparing || videoPanel"
            class="side-main"
            :images="comparisonImages"
            :show-text="alignedImages"
            @preview="openPreview"
          />
          <SourcePanel
            v-else-if="textCompare && !mediaPreview"
            v-show="comparing && !videoPanel"
            ref="panel"
            :inert="!comparing || videoPanel"
            class="side-main"
            :area="originalArea(job.type)"
            :missing-media="originalArea(job.type) === '转写稿' && !audioFile && !videoFile && !retainedPath"
            :original="edit ? contrastText : undefined"
            :sentences="coverage.sentences"
            :unused="coverage.unused"
            :active="activeMatch"
            @scroll="updateLink"
          />
        </Transition>
      </div>

      <footer class="actions">
        <p v-if="!fileBlocked && saveError && !failDialog" class="save-fail">
          <CircleAlert :size="14" aria-hidden="true" />
          <span><b>保存失败：</b>{{ saveError.reason }}</span>
          <button v-if="saveError.toSettings" v-press class="link" @click="emit('goSettings')">去设置</button>
        </p>
        <p v-else-if="reviewing" class="save-to" role="status">应用后仍可撤销，保存后才会更新笔记</p>
        <p v-else-if="localFile && !confirmingDiscard" class="save-to">
          <Folder :size="14" />保留完整原{{ job.type }} {{ mediaSize(localFile.size) }}
        </p>
        <!-- 保存前就知道会存到哪：跟着领域变 -->
        <component
          :is="edit ? 'button' : 'p'"
          v-else-if="!confirmingDiscard"
          class="save-to"
          :class="{ 'reveal-note': edit }"
          :type="edit ? 'button' : undefined"
          :title="edit ? `在${systemFileManagerName}中显示这篇笔记` : `${storeLabel(config)} / ${saveFolder}`"
          :aria-label="
            edit ? `在${systemFileManagerName}中显示这篇笔记，${storeLabel(config)} / ${edit.path}` : undefined
          "
          :disabled="edit ? saving : undefined"
          @click="edit && revealMarkdown()"
        >
          <span v-if="edit" class="roll-icon" aria-hidden="true"><Folder :size="14" /><ExternalLink :size="14" /></span>
          <Folder v-else :size="14" aria-hidden="true" />
          <span class="save-location">
            <span v-if="edit" class="roll-label" aria-hidden="true"><span>存到</span><span>定位</span></span>
            <span v-else>存到</span><span>：</span>
            <span class="store-name">{{ storeLabel(config) }}</span>
          </span>
          <span
            v-if="saveFolder || currentFolder"
            class="save-folders"
            :class="{ moving: edit && currentFolder !== saveFolder }"
          >
            <span class="save-domain">{{ saveFolder ? '/ ' + saveFolder : '' }}</span>
            <span v-if="edit && currentFolder !== saveFolder" class="reveal-domain">{{
              currentFolder ? '/ ' + currentFolder : ''
            }}</span>
          </span>
        </component>
        <div v-if="reviewing" class="action-row">
          <button v-press class="btn btn-secondary" @click="askRevert">放弃整理</button>
          <button v-press class="btn btn-primary" :disabled="titleMissing" @click="applyOrganization">
            应用整理结果
          </button>
        </div>
        <div v-else-if="edit" class="action-row">
          <button v-if="organization" v-press class="btn btn-secondary" :disabled="saving" @click="askRevert">
            <Undo2 :size="16" />撤销整理
          </button>
          <button
            v-else
            v-press="'tactile'"
            class="btn btn-secondary btn-delete"
            :disabled="saving"
            @click="requestRemove"
          >
            <Trash2 :size="16" aria-hidden="true" />删除
          </button>
          <button
            v-press="'tactile'"
            class="btn btn-primary"
            :disabled="saving || titleMissing || (!dirty && !sourceChanged)"
            @click="save()"
          >
            {{ saving ? '保存中…' : saveError ? '重新保存' : '保存修改' }}<span class="kbd">{{ saveShortcut }}</span>
          </button>
        </div>
        <template v-else-if="confirmingDiscard">
          <p class="discard-ask">放弃本次整理结果并返回？未保存的内容将丢失。</p>
          <div class="action-row">
            <button v-press class="btn btn-secondary" @click="confirmingDiscard = false">继续编辑</button>
            <button v-press="'tactile'" class="btn btn-danger" @click="emit('discard')">放弃并返回</button>
          </div>
        </template>
        <div v-else class="action-row">
          <button v-press class="btn btn-secondary" :disabled="saving" @click="confirmingDiscard = true">
            {{ job.mode === '本地收藏' ? '返回修改' : '放弃' }}
          </button>
          <button
            v-press="'tactile'"
            class="btn btn-primary"
            :disabled="saving || titleMissing || needsDomain"
            @click="save()"
          >
            {{ saving ? '保存中…' : saveError ? '重新保存' : job.mode === '本地收藏' ? '保存到收藏库' : '保存'
            }}<span class="kbd">{{ saveShortcut }}</span>
          </button>
        </div>
      </footer>
    </aside>

    <NoticeDialog
      v-if="edit?.attachmentsHome?.kind === 'moved' && !attachDialogClosed"
      title="附件文件夹被移动了"
      cancel-text="暂不处理"
      ok-text="移回原处"
      @cancel="attachDialogClosed = true"
      @ok="((attachDialogClosed = true), emit('restoreAttachments', edit.attachmentsHome.folder!))"
    >
      <p>附件文件夹被移到了「{{ edit.attachmentsHome.folder }}」里。移回原处后，图片会恢复显示。</p>
    </NoticeDialog>
    <NoticeDialog
      v-else-if="edit?.attachmentsHome?.kind === 'missing' && !attachDialogClosed"
      title="找不到附件文件夹"
      dismiss-to-neutral
      :cancel-text="'知道了'"
      :ok-text="missingCount ? '删除失效图片' : undefined"
      danger
      @neutral="attachDialogClosed = true"
      @cancel="attachDialogClosed = true"
      @ok="removeMissingFrames"
    >
      <p>
        附件文件夹可能已被移动或删除。移回原位或从{{
          trashName
        }}还原后，图片会恢复显示。也可以不处理，之后保存图片时会自动新建。
      </p>
    </NoticeDialog>
    <NoticeDialog
      v-if="frameToDelete"
      :title="frameToDelete.picture ? '删除图片' : '删除截图'"
      cancel-text="取消"
      ok-text="删除"
      danger
      @cancel="frameToDelete = null"
      @ok="confirmFrameDelete"
    >
      <p>这张{{ frameToDelete.picture ? '图片' : '截图' }}将从当前笔记中移除。确定删除吗？</p>
    </NoticeDialog>
    <NoticeDialog
      v-if="attachmentToRemove"
      title="移除附件"
      cancel-text="取消"
      ok-text="移除"
      danger
      @cancel="attachmentToRemove = null"
      @ok="removeNoteAttachment"
    >
      <p>确定从这篇笔记移除附件吗？</p>
    </NoticeDialog>
    <ImagePreviewDialog
      v-if="zoomFrame"
      :key="zoomFrame"
      :src="zoomFrame"
      :origin="previewOrigin"
      @close="zoomFrame = ''"
    />
    <NoticeDialog
      v-if="askKeepVideo && videoFile"
      title="保存视频笔记"
      cancel-text="取消"
      ok-text="保存"
      @cancel="askKeepVideo = false"
      @ok="confirmVideoSave"
    >
      <p>已截取的画面会随笔记保存。保留原视频后，重开笔记可继续截取。</p>
      <label class="keep-video-option">
        <input v-model="keepVideo" type="checkbox" />
        <span>{{ job.mediaRange ? '保留完整原视频' : '保留原视频' }}</span>
        <span class="video-size">（{{ (videoFile.size / 1024 / 1024).toFixed(1) }} MB）</span>
      </label>
    </NoticeDialog>
    <NoticeDialog
      v-if="failDialog && saveError"
      title="保存失败"
      tone="error"
      cancel-text="继续编辑"
      ok-text="重新保存"
      focus-ok
      @cancel="failDialog = false"
      @ok="save()"
    >
      <p>{{ saveError.reason }}</p>
      <p v-if="saveError.toSettings">
        请到<button v-press class="link" @click="emit('goSettings')">设置</button
        >{{ saveError.next.replace(/^请到设置/, '') }}
      </p>
      <p v-else>{{ saveError.next }}</p>
      <p v-if="saveError.backup">{{ saveError.backup }}</p>
    </NoticeDialog>

    <NoticeDialog
      v-if="revertQuestion"
      :title="reviewing ? '放弃整理？' : '撤销整理？'"
      :ok-text="reviewing ? '放弃整理' : '撤销整理'"
      cancel-text="继续编辑"
      danger
      @cancel="revertQuestion = false"
      @ok="revertOrganization"
      >对整理结果所做的修改也会一并放弃。</NoticeDialog
    >
    <NoticeDialog
      v-if="newDomain.open"
      title="新增领域"
      cancel-text="取消"
      ok-text="新增并选择"
      @cancel="newDomain.open = false"
      @ok="confirmNewDomain"
    >
      <p>新增后立即生效，笔记仍需单独保存。</p>
      <label class="new-domain">
        <input
          ref="newDomainInput"
          v-model="newDomain.name"
          maxlength="20"
          placeholder="例如：健身"
          aria-label="新领域的名字"
          @input="newDomain.error = ''"
          @keydown.enter.prevent="confirmNewDomain"
        />
      </label>
      <div v-if="newDomain.error" class="new-domain-error">{{ newDomain.error }}</div>
    </NoticeDialog>

    <CropDialog
      v-if="cropping !== null"
      :images="pics.map((p, i) => ({ url: picUrls[i], crop: p.crop ?? null }))"
      :start="cropping"
      @done="onCropDone"
      @cancel="cropping = null"
    />
    <CropDialog
      v-if="bodyCrop"
      :images="[{ url: bodyCrop.url, crop: null }]"
      :start="0"
      @done="finishBodyCrop($event[0] ?? null)"
      @cancel="finishBodyCrop(null)"
    />

    <svg v-if="link" class="link-layer" aria-hidden="true">
      <path :d="link" />
      <!-- 两端各一个空心圆点 -->
      <circle :cx="link.split(' ')[1]" :cy="link.split(' ')[2]" r="3.5" />
      <circle :cx="link.split(' ').at(-2)" :cy="link.split(' ').at(-1)" r="3.5" />
    </svg>
  </main>
</template>

<style scoped>
.confirm {
  position: relative;
  height: calc(100vh - var(--titlebar-h));
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(300px, 30vw, 460px);
  gap: var(--panel-gap);
  padding: var(--window-pad);
  padding-top: 0;
}

/* 纸面和右栏共用的面板外观：由“层次”令牌决定是平铺还是卡片 */
.paper,
.side {
  background: var(--card);
  border: 1px solid var(--panel-border);
  border-radius: var(--panel-radius);
  box-shadow: var(--shadow-card);
}

.body :deep(a) {
  color: var(--accent);
}
.body :deep(.inline-note-image img) {
  max-width: 100%;
  height: auto;
  border-radius: var(--radius-md);
  vertical-align: middle;
}
.body :deep(.tableWrapper) {
  overflow-x: auto;
  margin-block: var(--sp-4);
}
.body :deep(table) {
  border-collapse: collapse;
  width: 100%;
}
/* 表格紧凑：格子里的段落不留正文段距，行高用界面文字的 1.5（同 Typora 的观感） */
.body :deep(th),
.body :deep(td) {
  border: 1px solid var(--line);
  padding: var(--sp-1) var(--sp-4);
  line-height: 1.5;
  vertical-align: top;
}
.body :deep(th p),
.body :deep(td p) {
  margin: 0;
}
.body :deep(th) {
  background: var(--card-muted);
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
  text-align: left;
}
.body :deep(tr:nth-child(even) td) {
  background: var(--hover-soft);
}
/* 粘贴排版后贴在那段末尾的「改为原文」（相对正文容器定位，随正文自然滚动并被纸面裁剪，不盖顶栏） */
.paste-undo {
  position: absolute;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  white-space: nowrap;
  box-shadow: var(--shadow-pop);
}
/* 整块粘贴时按钮右边对齐那一块（用 translate，transform 留给浮出动画） */
.paste-undo.at-block {
  translate: -100% 0;
}
/* 浮出：从下面 8px 处淡入上浮；消失时淡出。只动 transform 和 opacity（《动画经验》第四节） */
.paste-undo-enter-active {
  transition:
    opacity 180ms ease-out,
    transform 240ms cubic-bezier(0.2, 0, 0, 1);
}
.paste-undo-leave-active {
  transition: opacity 150ms ease-in;
}
.paste-undo-enter-from {
  opacity: 0;
  transform: translateY(8px);
}
.paste-undo-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .paste-undo-enter-active,
  .paste-undo-leave-active {
    transition: none;
  }
}
/* 行内代码和代码块：方案 A 轻盈细边框，和无边框的输入框明确区分 */
.body :deep(code) {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.9em;
  padding: 1px var(--sp-1);
  border-radius: var(--sp-1);
  background: var(--card-muted);
}
.body :deep(.code-block) {
  position: relative;
  margin: var(--sp-2) 0;
}
.body :deep(.code-block[data-lang]:not([data-lang='']))::after {
  content: attr(data-lang);
  position: absolute;
  top: var(--sp-2);
  right: var(--sp-3);
  font-size: var(--fs-xs);
  line-height: 1;
  color: var(--faint);
  pointer-events: none;
  user-select: none;
}
.body :deep(pre) {
  tab-size: 4;
  margin: var(--sp-2) 0;
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--hover-soft);
  font-size: var(--fs-md);
  line-height: 1.6;
  overflow-x: auto;
}
.body :deep(.code-block > pre) {
  margin: 0;
}
.body :deep(.code-block[data-lang]:not([data-lang='']) > pre) {
  padding-right: calc(var(--sp-6) + var(--sp-4));
}
.body :deep(pre code) {
  padding: 0;
  background: none;
  font-size: inherit;
}
.body :deep(hr) {
  border: 0;
  border-top: 1px solid var(--line);
  margin: var(--sp-5) 0;
}
/* 一、二级标题（导入的笔记常有）：都比小标题（三级）大，不编号 */
.body :deep(h1),
.body :deep(h2) {
  margin: var(--sp-5) 0 var(--sp-2);
  font-weight: var(--fw-heading);
  line-height: 1.4;
  color: var(--fg-strong);
}
.body :deep(h2) {
  font-size: calc(var(--reading-heading) + var(--sp-1) / 2);
}
.body :deep(h1) {
  font-size: calc(var(--reading-heading) + var(--sp-1));
}
.body :deep(h4) {
  margin: var(--sp-4) 0 var(--sp-1);
  font-size: var(--fs-reading);
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
}
.body :deep(ul[data-type='taskList']) {
  padding-left: 0;
}
.body :deep(ul[data-type='taskList'] > li) {
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
  padding-left: 0;
}
.body :deep(ul[data-type='taskList'] > li)::before {
  content: none;
}
.body :deep(ul[data-type='taskList'] > li > label) {
  flex: none;
}
.body :deep(ul[data-type='taskList'] > li > div) {
  min-width: 0;
  flex: 1;
}
.body-raw {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: var(--note-preview-height);
  field-sizing: content;
  resize: vertical;
  padding: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--card);
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: inherit;
}
.body-notice {
  margin: 0 0 var(--sp-4);
  color: var(--muted);
  font-size: var(--fs-sm);
}
.body-notice-video,
.body-notice[role='status'],
.body-notice[role='alert'] {
  color: var(--warn);
}

/* ---------------- 左：纸面 ---------------- */
.paper {
  overflow-y: auto;
  view-transition-name: paper;
}
.paper-inner {
  /* 正文一行约 41 个中文字（作者 2026-12-08 对照后选定，比原来窄 10%）；窗口再宽也只加两边留白 */
  max-width: 692px;
  margin: 0 auto;
  /* 窄窗口时留白跟着收小 */
  padding: var(--sp-5) clamp(var(--sp-5), 3.2vw, var(--sp-7)) var(--sp-7);
}

/* 可直接修改的标题和摘要：悬停时铅笔变深，点进去后出现编辑底色和焦点框 */
.editable {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  margin: 0 calc(-1 * var(--sp-3));
  padding: var(--sp-1) var(--sp-3);
  border-radius: var(--radius-md);
  cursor: text;
  transition:
    background var(--ease),
    box-shadow var(--ease);
}
.editable:hover {
  background: var(--hover-soft);
}
.editable:focus-within {
  background: var(--card);
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 4px var(--accent-soft);
}
.editable textarea {
  /* 输入框按内容自动变宽变高，铅笔图标紧跟在文字后面 */
  field-sizing: content;
  overflow: hidden; /* 换行时不出现滚动条 */
  max-width: 100%;
  min-width: 2em;
  border: 0;
  padding: 0;
  background: none;
  resize: none;
  font: inherit;
  color: inherit;
  outline: none;
}
.edit-hint {
  flex: none;
  color: var(--faint);
  transition: color var(--ease);
}
.editable:hover .edit-hint {
  color: var(--muted);
}
.editable:focus-within .edit-hint {
  color: var(--accent);
}
/* 字号字重写在外层，输入框用 font: inherit 继承（写在输入框上会被 .editable textarea 覆盖） */
.title-line {
  /* 每行排满再换行（不用 balance：它把字平分到两行，第一行右边会空出一大块） */
  font-size: var(--fs-2xl);
  font-weight: var(--fw-title);
  line-height: 1.35;
  letter-spacing: 0.01em;
  color: var(--fg-strong);
}
.summary {
  margin-top: var(--sp-2);
  font-size: max(var(--fs-lg), var(--fs-reading));
  line-height: 1.7;
  color: var(--muted);
}
.meta-row {
  /* 只读的一行：浅灰小字，和摘要一样低调 */
  width: 100%;
  height: auto;
  margin-top: var(--sp-2);
  padding: var(--sp-1) 0;
  /* 始终一行：窗口窄时来源信息末尾省略，不折行 */
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  overflow: hidden;
  white-space: nowrap;
  border: 0;
  border-radius: 0;
  background: none;
  color: var(--muted);
  font-size: var(--fs-sm);
  text-align: left;
}
.meta-row:hover:not(:disabled) {
  background: none;
  color: var(--fg-strong);
}
.meta {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
}
.meta svg {
  flex: none;
  color: var(--faint);
}
.meta-source {
  min-width: 0;
}
.meta-source-parts {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.meta-chip {
  flex: none;
}
.meta-chip {
  padding: 0 var(--sp-2);
  border-radius: var(--radius-chip);
  background: var(--chip-bg);
  line-height: 1.8;
}
.meta-sep {
  flex: none;
  width: 1px;
  height: 12px;
  margin: 0 var(--sp-1);
  background: var(--line);
}
.pics {
  margin-top: var(--sp-4);
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: var(--sp-3);
}
.pic-note {
  width: 100%;
}
.pic-note {
  margin: 0;
  font-size: var(--fs-xs);
  color: var(--faint);
}
.toolbar-row.canOrganize {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.draft-label {
  font-size: var(--fs-sm);
  color: var(--accent);
  white-space: nowrap;
}
.old-note {
  padding: var(--sp-5);
  overflow: auto;
  overflow-wrap: anywhere;
}
.old-note > h3 {
  font-size: max(var(--fs-lg), var(--fs-reading));
  margin: 0 0 var(--sp-3);
}
.old-note > p {
  font-size: max(var(--fs-lg), var(--fs-reading));
  color: var(--muted);
  line-height: 1.6;
}
.old-source {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.old-image {
  width: 45%;
  height: auto;
  vertical-align: middle;
  overflow: hidden;
  padding: 0;
  margin: var(--sp-1);
}
.old-image img {
  width: 100%;
  display: block;
}
.toolbar-row {
  margin-top: var(--sp-4);
  padding: var(--sp-2) 0;
  border-top: 1px solid var(--line);
}
.body-wrap {
  position: relative;
  padding-top: var(--sp-1);
}

/* ---------------- 正文：所见即所得编辑器里的排版 ---------------- */
.body-raw,
.old-source,
.body {
  --reading-heading: calc(var(--fs-reading) + var(--fs-xl) - var(--fs-lg));
  font-size: var(--fs-reading);
  line-height: var(--reading-line);
  color: var(--fg);
  /* 普通换行，每行排满再换（同 Obsidian、Typora）。不用 text-wrap: pretty：Mac 的 WebKit 会调整整段，中文每行长短差很多 */
}
.body :deep(.tiptap) {
  outline: none;
  counter-reset: section;
}
/* 小标题：左边序号圆圈，右边文字区占满整行。
   圆圈是编辑器生成的不可编辑元素（numberedHeading.ts），不用 ::before：
   空小标题里只有伪元素时，Mac 的 WebKit 光标画错位置、点不进标题 */
.body :deep(h3) {
  counter-increment: section;
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  /* 小标题属于下文：上方空得多、下方空得少 */
  margin: calc(var(--sp-6) + var(--sp-1)) 0 var(--sp-2);
  font-size: var(--reading-heading);
  font-weight: var(--fw-heading);
  line-height: 1.4;
  color: var(--fg-strong);
}
.body :deep(h3:first-child) {
  margin-top: var(--sp-2);
}
.body :deep(h3 > .heading-text) {
  flex: 1;
  min-width: 0;
}
.body :deep(h3:has(.heading-replay, .heading-frames)) {
  --replay-width: calc(2 * var(--sp-7));
  position: relative;
  padding-right: calc(var(--frame-offset, 0px) + var(--frame-width, 0px));
}
.body :deep(h3:has(.heading-replay)) {
  --frame-offset: var(--replay-width);
}
.body :deep(h3:has(.heading-frames)) {
  --frame-width: calc(2 * var(--h-dialog));
}
.body :deep(h3 :is(.heading-replay, .heading-frames)) {
  position: absolute;
  top: 0;
}
.body :deep(h3 .heading-frames) {
  right: var(--frame-offset, 0);
}
.body :deep(h3 .heading-replay) {
  right: 0;
}
.body :deep(:is(.heading-replay, .heading-frames)) {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  height: var(--h-dialog);
  padding: 0 var(--sp-1);
  border: 0;
  color: var(--muted);
  background: transparent;
  font-size: var(--fs-sm);
  font-weight: var(--fw-label);
  font-variant-numeric: tabular-nums;
}
.body :deep(:is(.heading-replay, .heading-frames):hover),
.body :deep(.heading-frames[aria-pressed='true']),
.body :deep(.frame-quote) {
  color: var(--accent);
}
.body :deep(.frame-quote) {
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--accent) 48%, transparent);
  text-underline-offset: var(--sp-1);
}
.body :deep(h3 > .heading-num) {
  flex: none;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: var(--radius-num);
  background: var(--num-bg);
  color: var(--num-fg);
  font-size: var(--fs-md);
  font-weight: 600;
  user-select: none;
}
.body :deep(h3 > .heading-num)::before {
  content: counter(section);
}
/* “原文金句”这类后面紧跟引用的小标题：不编号，圆圈里放引号 */
.body :deep(h3:has(+ blockquote)) {
  counter-increment: none;
}
.body :deep(h3:has(+ blockquote) > .heading-num) {
  font-family: Georgia, 'Times New Roman', serif;
  font-size: var(--fs-deco);
  line-height: 1;
  padding-top: 12px;
  box-sizing: border-box;
}
.body :deep(h3:has(+ blockquote) > .heading-num)::before {
  content: '“';
}
/* 小标题下面的内容和小标题文字对齐（让出序号的宽度）；第一个小标题之前的开头段落不缩进 */
.body :deep(.tiptap > h3 ~ p),
.body :deep(.tiptap > h3 ~ ul),
.body :deep(.tiptap > h3 ~ ol),
.body :deep(.tiptap > h3 ~ blockquote),
.body :deep(.tiptap > h3 ~ .code-block),
.body :deep(.tiptap > h3 ~ .mermaid-block),
.body :deep(.tiptap > h3 ~ .tableWrapper),
.body :deep(.tiptap > h3 ~ hr) {
  margin-left: 48px;
}
.body :deep(p) {
  margin-top: var(--sp-1);
  margin-bottom: var(--sp-1);
}
.body :deep(ul) {
  list-style: none;
  margin-top: var(--sp-1);
  margin-bottom: var(--sp-1);
  padding: 0;
}
.body :deep(ul > li) {
  position: relative;
  padding-left: 20px;
  margin: var(--sp-1) 0;
}
.body :deep(ul > li)::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 0.8em;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--bullet);
}
.body :deep(ol) {
  padding-left: 20px;
}
.body :deep(li p) {
  margin: 0;
}
.body :deep(strong) {
  font-weight: 700;
  color: var(--fg-strong);
}
.body :deep(blockquote) {
  margin-top: var(--sp-2);
  margin-bottom: var(--sp-2);
  padding: var(--sp-3) var(--sp-4);
  background: var(--card-muted);
  border-radius: var(--radius-md);
}
.body :deep(blockquote p) {
  margin: 0;
}
/* 提示框（> [!info]- 图片中的文字）：藏起标记，标题加粗，整块用强调色浅底（见 editor/callout.ts） */
.body :deep(blockquote.callout) {
  background: var(--accent-soft);
}
.body :deep(.callout-mark) {
  display: none;
}
.body :deep(.callout-title) {
  font-weight: 600;
  color: var(--accent);
}
/* 对照时可点击的段落和当前点中的段落 */
.comparing .body :deep(li),
.comparing .body :deep(.tiptap > p),
.comparing .body :deep(blockquote p) {
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background var(--ease);
}
.comparing .body :deep(li:hover),
.comparing .body :deep(.tiptap > p:hover) {
  background: var(--hover-soft);
}
.comparing .body :deep(li.is-linked),
.comparing .body :deep(p.is-linked) {
  background: var(--accent-soft);
}

/* ---------------- 右栏 ---------------- */
.side {
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.video-panel:not(:has(.synced)) {
  overflow-y: scroll;
  scrollbar-gutter: stable;
  overflow-anchor: none;
  padding: var(--sp-5);
}
.video-panel:has(.synced) {
  padding: 0;
  overflow: hidden;
}
.synced {
  box-sizing: border-box;
  height: 100%;
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  padding-top: var(--px-md);
}
.synced > :is(.video-player, .audio-preview, .video-controls) {
  margin-inline: var(--sp-5);
}
.synced > .video-player {
  cursor: pointer;
  width: calc(100% - 2 * var(--sp-5));
  border-radius: var(--radius-md);
}
.synced > .video-controls {
  padding-bottom: var(--sp-1);
  border-bottom: 1px solid var(--line);
  column-gap: var(--sp-1);
}
.synced > :is(.frame-details, .transcription) {
  grid-area: 3/1;
}
.synced > .frame-details {
  --frame-columns: 2;
  min-height: 0;
  overflow-y: auto;
  overflow-anchor: none;
  padding: var(--sp-2) var(--sp-5) var(--sp-5);
}
.frame-details {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.frame-details > * {
  flex: none;
}
.expanded-video .frame-details {
  display: contents;
}
.audio-preview {
  padding: var(--sp-4) var(--px-md);
  background: var(--card-muted);
  border-radius: var(--radius-md);
}
.audio-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  color: var(--muted);
}
.audio-title svg {
  flex: none;
  color: var(--accent);
}
.audio-title span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.waveform {
  position: relative;
  display: flex;
  align-items: center;
  height: calc(2 * var(--sp-6));
  gap: calc(var(--sp-1) / 2);
  margin-top: var(--sp-2);
}
.waveform span {
  flex: 1;
  min-height: var(--sp-1);
  background: color-mix(in srgb, var(--muted) 45%, var(--line));
  border-radius: var(--radius-pill);
}
.waveform .played {
  background: var(--accent);
}
.waveform input,
.playback-rate select {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.waveform:focus-within,
.playback-rate:focus-within {
  outline: calc(var(--sp-1) / 2) solid var(--accent);
  outline-offset: var(--sp-1);
}
.playback-rate {
  position: relative;
  min-width: var(--sp-7);
  min-height: var(--h-xs);
  display: grid;
  place-items: center;
  font-variant-numeric: tabular-nums;
  color: var(--fg);
}
.video-clock span {
  color: var(--fg-strong);
  font-weight: var(--fw-label);
}
.video-player {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: contain;
  border-radius: var(--panel-radius);
  background: var(--primary);
}
.video-capture {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-3);
  padding-top: var(--sp-2);
}
.video-unit {
  container-type: inline-size;
  min-width: 0;
}
.video-controls button.video-icon {
  min-width: var(--h-md);
  border-radius: var(--radius-md);
}
.expanded-video {
  box-sizing: border-box;
  width: min(85vw, 960px);
  height: min(90vh, 800px);
  max-height: calc(100vh - 32px);
  padding: var(--sp-4);
  border: 1px solid var(--line);
  border-radius: var(--panel-radius);
  background: var(--card);
  color: var(--fg);
}
.expanded-video::backdrop {
  background: rgb(15 18 25 / 28%);
}
.expanded-video-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--sp-2);
}
html.mac .expanded-video {
  max-height: calc(100vh - 80px);
}
.expanded-video[open] {
  display: flex;
  flex-direction: column;
}
.expanded-video .video-unit {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  margin-inline: auto;
}
.expanded-video .video-player {
  transform-origin: center top;
  flex: 1 1 0;
  min-height: 80px;
  object-position: center top;
  background: transparent;
}
.expanded-video .video-unit > :not(.video-player) {
  flex-shrink: 0;
}
.video-sound {
  position: relative;
  flex: none;
}
.video-volume-popup {
  position: absolute;
  z-index: 2;
  bottom: 100%;
  left: 50%;
  translate: -50% 0;
  display: grid;
  place-items: center;
  padding: var(--sp-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--card);
  opacity: 0;
  pointer-events: none;
}
.video-sound:hover .video-volume-popup,
.video-sound:focus-within .video-volume-popup {
  opacity: 1;
  pointer-events: auto;
}
.video-controls input.video-volume {
  appearance: none;
  writing-mode: vertical-lr;
  direction: rtl;
  width: var(--sp-3);
  height: calc(var(--sp-7) * 2);
  margin: 0;
  background: transparent;
}
.video-volume::-webkit-slider-runnable-track {
  width: calc(var(--sp-1) / 2);
  border-radius: var(--radius-pill);
  background: var(--line-strong);
}
.video-volume::-webkit-slider-thumb {
  appearance: none;
  width: var(--sp-2);
  height: var(--sp-2);
  margin-inline: 0;
  margin-block-start: calc((var(--sp-1) / 2 - var(--sp-2)) / 2);
  border-radius: var(--radius-pill);
  background: var(--accent);
}
.video-icon {
  display: grid;
  place-items: center;
  flex: none;
  padding: 0 var(--sp-1);
  border: 0;
  background: transparent;
}

.video-heading-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.reference-count,
.frame-count {
  color: var(--muted);
  font-size: var(--fs-sm);
  font-weight: normal;
}
.frame-count {
  margin-inline-start: var(--sp-1);
}
.video-heading {
  margin: 0;
  padding-inline-start: calc(var(--sp-1) + 1.5px);
  font-size: inherit;
}
.video-heading .reference-count {
  margin-inline-end: var(--sp-1);
}
.related-frame {
  display: grid;
  grid-template-columns: minmax(0, 46%) minmax(0, 1fr);
  align-items: center;
  column-gap: var(--sp-4);
  padding: var(--sp-1);
}
.related-frame .reference-item {
  grid-row: 1 / 3;
}
.related-frame .reference-frame[aria-current='true'] {
  outline-width: calc(var(--sp-1) / 2);
  outline-offset: calc(var(--sp-1) / 2);
}
.related-label {
  min-width: 0;
  align-self: end;
  justify-self: start;
  border: 0;
  background: transparent;
  text-align: left;
  overflow-wrap: anywhere;
  color: var(--fg-strong);
  padding: 0;
  min-height: var(--h-xs);
  font-size: var(--fs-md);
  font-weight: var(--fw-label);
}
.related-label:hover {
  color: var(--accent);
}
.related-insert,
.related-all,
.related-back {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: var(--sp-1);
  font-size: var(--fs-sm);
  min-height: var(--h-xs);
}
.related-insert {
  align-self: start;
}
.related-back {
  align-self: flex-start;
}
.related-insert.inserted {
  color: var(--muted);
}
.video-heading-row .video-capture-button,
.video-capture .video-capture-button {
  flex: none;
  width: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
}

.video-controls .video-capture-compact {
  display: none;
}
@container (max-width:340px) {
  .video-unit:not(.synced) .video-heading-row .video-capture-button {
    display: none;
  }
  .video-controls .video-capture-compact {
    display: inline-grid;
  }
}

.keep-video-option {
  display: flex;
  align-items: center;
  margin-top: var(--sp-3);
}
.keep-video-option input {
  margin: 0 var(--sp-2) 0 0;
  accent-color: var(--accent);
}
.video-size,
.video-status {
  color: var(--muted);
  font-size: var(--fs-sm);
}
.video-status {
  margin: 0;
}
button.video-thumb {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  overflow: hidden;
  border-radius: var(--radius-md);
  background: var(--card-muted);
}
.video-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.reference-frame .frame-time,
.video-frame .frame-time {
  position: absolute;
  right: var(--sp-1);
  bottom: var(--sp-1);
  height: auto;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--sp-1);
  background: var(--primary);
  color: var(--card);
  font-size: var(--fs-xs);
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.video-frame button.frame-time:hover:not(:disabled) {
  background: var(--primary-hover);
}
.video-frame button.frame-remove {
  position: absolute;
  top: 0;
  right: 0;
  margin: 4px;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--err);
  color: #fff;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--ease);
}
.frame-remove:hover:not(:disabled) {
  background: var(--err);
}
.frame-remove svg {
  transition: transform var(--ease);
}
@media (prefers-reduced-motion: no-preference) {
  .frame-remove:hover:not(:disabled) svg {
    transform: rotate(90deg);
  }
}
.video-frame:hover .frame-remove,
.video-frame:focus-within .frame-remove {
  opacity: 1;
  pointer-events: auto;
}

.video-track {
  order: -1;
  flex: 0 0 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.video-controls > button.video-icon:first-child,
.reference-toggle {
  margin-left: -8px;
}
.reference-toggle {
  padding: 0 var(--sp-4);
  border: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  margin-right: auto;
  color: var(--fg);
  font-weight: 600;
  white-space: nowrap;
  background: transparent;
  font-size: inherit;
}
/* 16px 图标的路径留白不同，按播放三角的可见左边缘校正。 */
.pause-icon {
  translate: 1px 0;
}
.reference-toggle svg {
  transform: translateX(-3px);
  margin-right: var(--sp-1);
}

.video-panel .video-controls,
.video-panel .frame-navigation {
  min-height: var(--h-xs);
}
.video-panel :is(.video-icon, .reference-toggle) {
  height: var(--h-xs);
}
.video-panel .video-controls {
  margin-top: var(--sp-1);
}
.video-panel .video-progress[type='range'] {
  height: 16px;
}

.reference-toggle[aria-expanded='true'] svg {
  transform: translateX(-1px) rotate(90deg);
}
.video-frames,
.reference-grid {
  display: grid;
  grid-template-columns: repeat(var(--frame-columns, 3), minmax(0, 1fr));
  gap: var(--sp-2);
  padding: 2px;
}
.video-panel .reference-grid {
  padding-top: var(--sp-1);
}
.video-frame,
.reference-item {
  position: relative;
  min-width: 0;
  aspect-ratio: var(--video-aspect);
  width: 100%;
  min-height: 44px;
  max-height: 118px;
}
.reference-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  overflow: hidden;
  border-radius: var(--radius-md);
  background: var(--card-muted);
}
.reference-frame img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.reference-frame .frame-time {
  pointer-events: none;
}
.reference-add {
  position: absolute;
  top: 0;
  right: 0;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  border-radius: 50%;
}
button.reference-add:hover:not(:disabled) {
  background: transparent;
}
.reference-add svg {
  grid-area: 1/1;
  background: var(--card);
  border-radius: 50%;
  padding: 1px;
  box-sizing: border-box;
}
.reference-add.added {
  color: var(--ok);
  cursor: default;
}
@media (hover: hover) {
  .reference-item:not(:hover):not(:focus-within) .reference-add:not(.added) {
    opacity: 0;
    pointer-events: none;
  }
}
.reference-frame[aria-current='true'],
.reference-item:is(:hover, :focus-within) .reference-frame,
.video-frame:is(:hover, :focus-within) .video-thumb {
  outline: 1px solid var(--accent);
}
.expanded-video .reference-grid.strip-leaving {
  position: absolute;
  inset: auto 0 calc(var(--h-md) + var(--sp-2));
  pointer-events: none;
}
.expanded-video .reference-grid {
  display: flex;
  overflow-x: auto;
  overflow-y: hidden;
  box-sizing: border-box;
  height: 82px;
  align-items: flex-start;
}
.expanded-video .reference-item {
  flex: none;
  width: clamp(64px, calc(68px * var(--video-aspect)), 148px);
  height: 68px;
}
@media (prefers-reduced-motion: no-preference) {
  .reference-add {
    transition: opacity 150ms ease;
  }
  .reference-toggle svg {
    transition: transform 260ms var(--motion-ease-out);
  }
  .status-swap-enter-active,
  .status-swap-leave-active {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }
  .status-swap-enter-from,
  .status-swap-leave-to {
    opacity: 0;
    transform: scale(0.8);
  }
}
.previous-mark {
  transform: rotate(180deg);
}
.frame-navigation {
  margin-block-start: var(--sp-1);
}
.frame-navigation,
.reference-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  color: var(--muted);
}
.video-progress::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: var(--radius-md);
  background: linear-gradient(to right, var(--accent) var(--played), var(--line-strong) var(--played));
}
.video-progress::-webkit-slider-thumb {
  appearance: none;
  width: 12px;
  height: 12px;
  margin-top: -4px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid var(--card);
}
.video-controls input.video-progress {
  appearance: none;
  height: var(--sp-5);
  cursor: pointer;
  background: transparent;
  flex: none;
  width: 100%;
  margin: 0;
}
@media (prefers-reduced-motion: reduce) {
  button.frame-remove {
    transition: none;
  }
}

.tab-panels {
  position: relative;
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  isolation: isolate;
}
.tab-panels > .side-main {
  grid-area: 1 / 1;
}
@media (prefers-reduced-motion: no-preference) {
  .sidebar-tab-enter-active,
  .sidebar-tab-leave-active {
    transition: opacity 75ms ease;
  }
  .sidebar-tab-enter-active {
    transition-delay: 75ms;
  }
  .sidebar-tab-enter-from,
  .sidebar-tab-leave-to {
    opacity: 0;
  }
  .sidebar-tab-leave-active {
    pointer-events: none;
  }
}

.side-main {
  flex: 1;
  min-height: 0;
}
.props-area {
  overflow-y: auto;
  padding: var(--sp-5);
}
/* 右栏顶部的两个标签页：当前那个深色字、下面一条强调色细线 */
.tabs {
  --tab-gap: var(--sp-5);
  position: relative;
  flex: none;
  display: flex;
  gap: var(--tab-gap);
  margin: 0 var(--sp-5);
  padding-top: var(--sp-3);
  border-bottom: 1px solid var(--line);
}
.tab {
  height: var(--h-md);
  padding: 0;
  border: 0;
  border-radius: 0;
  background: none;
  color: var(--faint);
  white-space: nowrap;
}
.tab:focus:not(:focus-visible),
.tab:active:not(:disabled) {
  background: transparent;
  outline: none;
}
.pending-video-image {
  display: block;
  width: min(100%, calc(var(--sp-7) * 9));
}
.video-clock {
  margin-inline-end: auto;
  color: var(--muted);
  font-size: var(--fs-sm);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.video-controls:not(.recording-controls) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  row-gap: 0;
}
.recording-controls {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--sp-2);
}
.video-unit:not(.synced) .video-controls {
  column-gap: var(--sp-2);
}
/* 联动时保留整行进度条，放大视频等原有宽播放器仍用单行。 */
@container (width > 340px) {
  .video-unit:not(.synced) .video-controls {
    flex-wrap: nowrap;
  }
  .video-unit:not(.synced) .video-track {
    order: 0;
    flex: 1;
  }
}
.expanded-video .video-controls {
  margin-top: var(--sp-3);
}
.video-controls input {
  flex: 1;
  min-width: 0;
  accent-color: var(--accent);
}
.video-progress:focus-visible {
  outline: none;
}
.video-progress:focus-visible::-webkit-slider-thumb {
  outline: 1px solid var(--accent);
  outline-offset: 2px;
}
.tab:hover:not(:disabled) {
  background: none;
  color: var(--fg-strong);
}
.tab[aria-selected='true'] {
  color: var(--fg-strong);
  font-weight: var(--fw-label);
}
.tab {
  font-size: inherit;
  width: 4em;
}
.tab-indicator {
  position: absolute;
  bottom: -1px;
  left: 0;
  width: 4em;
  height: 2px;
  background: var(--accent);
  pointer-events: none;
}
.tabs:has(.tab:nth-child(4)) {
  --tab-gap: var(--sp-3);
}
.tabs:has(.tab:nth-child(4)[aria-selected='true']) .tab-indicator {
  transform: translateX(calc(300% + var(--tab-gap) * 3));
}
.tabs:has(.tab:nth-child(2)[aria-selected='true']) .tab-indicator {
  transform: translateX(calc(100% + var(--tab-gap)));
}
.tabs:has(.tab:nth-child(3)[aria-selected='true']) .tab-indicator {
  transform: translateX(calc(200% + var(--tab-gap) * 2));
}
@media (prefers-reduced-motion: no-preference) {
  .tab-indicator {
    transition: transform 150ms cubic-bezier(0.2, 0, 0, 1);
  }
}
/* 文件名（右栏第一行）：和下面的属性一样的小标题，下面一个输入框，后缀 .md 淡色 */
.file-field {
  display: block;
  margin-bottom: var(--sp-5);
}
.name-input {
  display: flex;
  align-items: center;
  height: var(--h-md);
  padding: 0 var(--px-sm);
  border: 0;
  border-radius: var(--radius-md);
  background: var(--card-muted);
}
.name-input:focus-within {
  background: var(--card);
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 4px var(--accent-soft);
}
.name-input input {
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: none;
  font: inherit;
  color: var(--fg);
}
.ext {
  color: var(--faint);
}
.source {
  margin-top: var(--sp-6);
}
.file-field h3,
.source h3 {
  margin: 0 0 var(--sp-2);
  font-size: var(--fs-md);
  font-weight: var(--fw-label);
  color: var(--fg-strong);
}
.facts {
  margin: 0;
  padding: var(--sp-1) var(--sp-4);
  background: var(--card-muted);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
}
.attachment-heading,
.note-attachments li {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.attachment-heading {
  justify-content: space-between;
  margin-top: var(--sp-5);
}
.attachment-heading h3 {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  margin: 0;
}
.attachment-add,
.fact dd > .link:last-child {
  /* 文字右边和上下的内容对齐 */
  padding-inline-end: 0;
}
.attachment-add {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
}
.note-attachments {
  margin-top: var(--sp-2);
  list-style: none;
}
.attachment-empty {
  margin: var(--sp-2) 0 0;
  color: var(--muted);
  font-size: var(--fs-sm);
}
.note-attachments li > svg {
  color: var(--faint);
}
.note-attachments li + li {
  border-top: 1px solid var(--line);
}
.note-attachments li {
  min-height: var(--h-md);
}
.note-attachments li > :not(.attachment-name) {
  flex: none;
}
.note-attachments .attachment-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.note-attachments .attachment-open {
  height: var(--h-sm);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
}
.note-attachments .attachment-open:hover:not(:disabled),
.note-attachments .attachment-open:focus-visible {
  background: transparent;
  text-decoration: underline;
}
.attachment-status {
  color: var(--muted);
  font-size: var(--fs-sm);
}
.fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) 0;
}
.fact + .fact {
  border-top: 1px solid var(--line);
}
.fact dt {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  color: var(--faint);
  white-space: nowrap;
}
.fact dd {
  margin: 0;
  color: var(--fg);
  text-align: right;
}
.fact .file {
  overflow-wrap: anywhere;
}
.fact .link-text {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-height: var(--h-xs);
  min-width: 0;
  gap: var(--sp-1);
  white-space: nowrap;
}
.editing-source .link-text {
  flex: 1;
}
.fact .link-text input {
  box-sizing: border-box;
  min-width: 0;
  width: 0;
  flex: 1;
  height: var(--h-xs);
  padding-inline: var(--sp-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--card);
  color: var(--fg);
  font: inherit;
}
.fact .link-text input:focus {
  border-color: var(--accent);
  outline: none;
}
.fact .link-text button {
  flex: none;
}
.fact .link-text a,
.fact .link-text span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--accent);
}
/* 底部操作：右栏最下面，两种状态下位置不变 */
.actions {
  flex: none;
  padding: var(--sp-4) var(--sp-5);
  border-top: 1px solid var(--line);
  view-transition-name: actions;
}
.action-row {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-3);
}
.btn {
  /* 底部两个按钮等宽，靠颜色区分主次，不靠长短 */
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--h-md);
  padding: 0 var(--px-md);
  border-radius: var(--radius-md);
  font-size: var(--fs-md);
  white-space: nowrap;
}
.btn-primary {
  gap: var(--sp-2);
  border: 0;
  background: var(--primary);
  color: var(--on-primary);
  font-weight: 600;
}
.btn-primary:disabled {
  background: var(--hover);
  border-color: transparent;
  color: var(--faint);
  opacity: 1;
}
.btn-primary:hover:not(:disabled) {
  background: var(--primary-hover);
}
.kbd {
  font-weight: 400;
  font-size: var(--fs-xs);
  opacity: 0.7;
}
.btn-secondary {
  /* 次按钮不加边框，浅灰底，和整体的轻盈一致 */
  border: 0;
  background: var(--hover);
}
.btn-secondary:hover:not(:disabled) {
  background: var(--line);
}
.btn-danger {
  border: 0;
  background: var(--err);
  color: var(--on-primary);
  font-weight: 600;
}
.btn-danger:hover:not(:disabled) {
  background: var(--err-hover);
}
.discard-ask {
  margin: 0 0 var(--sp-3);
  font-size: var(--fs-sm);
  color: var(--fg);
}
.save-to {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-1);
  margin: 0 0 var(--sp-3);
  font-size: var(--fs-sm);
  color: var(--faint);
}
/* 已有笔记：整行可点，在资源管理器中显示这篇笔记 */
.save-to.reveal-note {
  max-width: 100%;
  height: auto;
  margin-inline: auto;
  padding: 0 var(--sp-1);
  border: 0;
  background: none;
  transition: color var(--ease);
}
.save-to.reveal-note:is(:hover, :focus-visible):not(:disabled) {
  background: none;
  color: var(--accent);
}
/* 像里程表数字一样上下滚：平时是文件夹，悬停或键盘聚焦时往上滚到“打开”，离开滚回来 */
.roll-icon,
.roll-label {
  flex: none;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.roll-icon {
  width: 14px;
  height: 14px;
}
.roll-label {
  height: 1.5em;
  line-height: 1.5;
}
.roll-label > span {
  flex: none;
}
.reveal-note:is(:hover, :focus-visible):not(:disabled) .roll-icon svg,
.reveal-note:is(:hover, :focus-visible):not(:disabled) .roll-label > span {
  transform: translateY(-100%);
}
/* 文件夹自带的悬停动画会和滚动叠在一起 */
.roll-icon :deep(svg *) {
  animation: none !important;
}
@media (prefers-reduced-motion: no-preference) {
  .roll-icon svg,
  .roll-label > span {
    transition: transform 280ms cubic-bezier(0.2, 0, 0, 1);
  }
}
.save-to svg {
  flex: none;
}
.save-location {
  display: flex;
  align-items: center;
  min-width: 0;
  white-space: nowrap;
}
.store-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 两个目录共用一格，悬停前后按较长的目录留位，图标和库名都不移动。 */
.save-folders {
  display: grid;
  flex: none;
  max-width: 50%;
}
.save-folders > span {
  grid-area: 1 / 1;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.reveal-domain,
.reveal-note:is(:hover, :focus-visible):not(:disabled) .moving .save-domain {
  visibility: hidden;
}
.reveal-note:is(:hover, :focus-visible):not(:disabled) .reveal-domain {
  visibility: visible;
}
.save-fail {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-1);
  margin: 0 0 var(--sp-3);
  font-size: var(--fs-sm);
  color: var(--muted);
}
.save-fail svg,
.save-fail b {
  flex: none;
  color: var(--err);
  font-weight: 500;
}
.save-fail span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.save-fail .link {
  flex: none;
  padding: 0;
  font-size: inherit;
}
.field-error {
  margin: var(--sp-2) 0;
  font-size: var(--fs-sm);
  color: var(--err);
}

/* 正文到原文的连线 */
.link-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
.link-layer path {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.5;
  opacity: 0.55;
}
.link-layer circle {
  fill: var(--card);
  stroke: var(--accent);
  stroke-width: 1.5;
}
.new-domain {
  display: flex;
  height: var(--h-md);
  margin-top: var(--sp-3);
  padding: 0 var(--px-sm);
  border-radius: var(--radius-md);
  background: var(--card-muted);
  transition:
    background var(--ease),
    box-shadow var(--ease);
}
.new-domain:focus-within {
  background: var(--card);
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 4px var(--accent-soft);
}
.new-domain input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: none;
  font: inherit;
  color: var(--fg);
}
.new-domain input::placeholder {
  color: var(--faint);
}
.new-domain-error {
  margin-top: var(--sp-2);
  font-size: var(--fs-sm);
  color: var(--err);
}

/* ---------------- 打开已有笔记（F22）---------------- */
.back {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  height: var(--sp-6);
  margin: 0 0 var(--sp-1) calc(-1 * var(--sp-1));
  padding: var(--sp-1) var(--sp-2) var(--sp-1) var(--sp-1);
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: var(--muted);
  font-size: var(--fs-action);
  cursor: pointer;
}
.back::before {
  content: '';
  position: absolute;
  inset: calc(-1 * (var(--h-md) + var(--sp-2) - var(--sp-6)) / 2) 0;
}
.back:hover {
  background: none;
  color: var(--fg);
}
.missing-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--sp-2);
  font-size: var(--fs-sm);
}
.missing-actions {
  display: flex;
  gap: var(--sp-4);
  margin: var(--sp-2) 0 var(--sp-4);
  font-size: var(--fs-sm);
}
.pic-missing {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  width: 240px;
  height: 160px;
  border-radius: var(--radius-md);
  background: var(--card-muted);
  color: var(--muted);
  font-size: var(--fs-sm);
}
.btn-delete {
  color: var(--err);
}
.action-row .btn svg {
  margin-right: var(--sp-1);
}
</style>
