<script lang="ts">
const cancelRecoveryExpiry = new Map<string, () => void | Promise<void>>()
</script>

<script setup lang="ts">
import { UNSAVED_CHANGES, DISCARD_WARNING } from '../core/editMessages'
// 笔记页（F22）：在收藏库里点一条笔记进来，直接复用确认页的界面修改正文和属性、改领域、删除。
// 这里管读笔记、读图片、删除确认、有改动还没保存时的提示；编辑和保存在 ConfirmPage 里
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Editor, EditorContent } from '@tiptap/vue-3'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { diffChars } from 'diff'
import { CircleAlert } from '../components/icons'
import { dismiss, toast, TOAST_ACTION_MS } from '../components/useToast'
import { vPress } from '../components/pressFeedback'
import {
  type Config,
  type ServiceKind,
  type Domain,
  mergeCollectionDomains,
  nextDomainId,
  notesRoot,
  OTHER_DOMAIN_ID,
} from '../core/config'
import { describeError, ShellError } from '../core/errors'
import CopyErrorButton from '../components/CopyErrorButton.vue'
import { resolveAttachment, topFolder, type SearchTarget } from '../core/library'
import { type Prompts, frontmatterKeys, parseNoteBody } from '../core/note'
import { decodeReplay } from '../core/replay'
import { savedSupplement } from '../core/organize'
import { imageFilePath } from '../core/imageMarkup'
import { editorExtensions } from '../editor/extensions'
import type { Job, JobImage } from '../core/pipeline'
import {
  clearEditRecovery,
  listEditRecoveries,
  deleteNote,
  destroyWindow,
  guardClose,
  listVaultTags,
  readCover,
  readReplay,
  readNotePicture,
  readEditRecoveryMedia,
  readNote,
  locateAttachments,
  restoreAttachments,
  parseNoteSnapshot,
  findMovedNote,
} from '../shell/tauri'
import type { DeletedNote } from '../shell/tauri'
import { isMac, systemTrashName } from '../shell/platform'
import { RECOVERY_CLEAR_ERROR, type NoteRecovery, type RecoveryMedia } from '../core/noteRecovery'
import ConfirmPage, { type EditInfo } from './ConfirmPage.vue'
import NoticeDialog from '../components/NoticeDialog.vue'
import SelectBox from '../components/SelectBox.vue'

const props = defineProps<{
  configuring?: boolean
  config: Config
  prompts?: Prompts
  path: string
  initialTags?: string[]
  searchTarget?: SearchTarget
  /** 新增页也有没处理完的内容时，关闭弹窗里一起说明 */
  closeNotice?: () => string | undefined
  /** 关闭前先存好新增页的草稿；没存成时不关 */
  beforeClose?: () => Promise<boolean>
}>()
const emit = defineEmits<{
  /** deleted：笔记已经删了，收藏库页要重新读 */
  back: [changed: boolean]
  organized: [string]
  /** 删除成功：笔记和图片已放进回收站，由外面给“撤销”的提示 */
  deleted: [info: { root: string; path: string; recoveryFailed: boolean } & DeletedNote]
  configChanged: [Config]
  goSettings: [missing?: ServiceKind[]]
  revealForClose: []
  dirty: [boolean]
}>()

const root = computed(() => notesRoot(props.config))
const path = ref(props.path)
const state = ref<'loading' | 'recovery' | 'ready' | 'gone' | 'error'>('loading')
const pendingRecovery = ref<NoteRecovery | null>(null)
const recovery = ref<NoteRecovery>()
const recoveryMedia = ref<RecoveryMedia>()
const editorPage = ref<InstanceType<typeof ConfirmPage>>()
const recoveryError = ref('')
const recoveryFile = shallowRef<FileVersion>()
const recoveryConflict = computed(
  () =>
    !!pendingRecovery.value &&
    !!recoveryFile.value &&
    pendingRecovery.value.originalText !== recoveryFile.value.originalText,
)
const comparingRecovery = ref(false)
// 默认选中没保存的内容：打开它不会改动文件，也不会丢东西
const versionChoice = ref<'draft' | 'file'>('draft')
const confirmingRecoveryFile = ref(false)
async function openSelectedVersion() {
  if (restoringRecovery.value || refreshing.value) return
  if (state.value === 'recovery') {
    if (versionChoice.value === 'file') confirmingRecoveryFile.value = true
    else if (versionChoice.value === 'draft') {
      await chooseRecovery(true)
      if (!pendingRecovery.value) {
        comparingRecovery.value = false
        versionChoice.value = 'draft'
      }
    }
  } else if (localPreview.value && versionChoice.value === 'draft') {
    viewingFileVersion.value = false
    versionChoice.value = 'draft'
  } else {
    if (isDirty.value) askReload.value = true
    else await reloadFromDisk()
  }
}
async function confirmRecoveryFile() {
  try {
    await openRecoveryFile()
    if (!pendingRecovery.value) {
      comparingRecovery.value = false
      versionChoice.value = 'draft'
    }
  } finally {
    confirmingRecoveryFile.value = false
  }
}
const recoveryPaused = ref(false)
const askUndoVersion = ref(false)
let finalizeFileChoice: (() => void) | undefined
let undoToast: number | undefined
const LOCAL_VERSION = '上次编辑（未保存）'
const FILE_VERSION = '外部修改版本'
const versionTime = (time?: number | null) =>
  time == null
    ? '时间未知'
    : new Intl.DateTimeFormat('zh-CN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(time)

function recoveryMatchesFile(record: NoteRecovery, file: FileVersion) {
  const disk = parseFileBody(file)
  const draft = record.draft
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  return (
    !record.organization &&
    draft.title === file.title &&
    draft.body === disk.body &&
    draft.summary === disk.summary &&
    (record.domainName ?? cfg.value.domains.find((d) => d.id === draft.domainId)?.name) === file.domain &&
    same(draft.tags, file.tags) &&
    same(draft.keywords, file.keywords) &&
    draft.collectionThought === (file.collectionThought ?? '') &&
    (record.sourceLink === undefined || record.sourceLink === file.source) &&
    (!record.sourceCredit ||
      (record.sourceCredit.platform === file.platform && record.sourceCredit.author === file.author)) &&
    (record.savedAttachments === undefined || same(record.savedAttachments, disk.attachments)) &&
    !record.pendingAttachments?.length &&
    !record.frames?.length &&
    !record.inlineImages?.length &&
    !record.removedFrames?.length &&
    record.images.every((image) => {
      const saved = disk.images[image.index]
      return (
        saved &&
        (!image.source || image.source === (saved.original ?? saved.path)) &&
        same(image.crop, saved.crop ?? null) &&
        image.width === saved.width
      )
    })
  )
}

let undoFileChoice: (() => void) | undefined
async function openRecoveryFile() {
  const record = pendingRecovery.value
  const file = recoveryFile.value
  if (!record || !file || restoringRecovery.value) return
  restoringRecovery.value = true
  try {
    const latest = await readNote(record.root, path.value)
    if (loading.signal.aborted) return
    if (latest.originalText !== file.originalText || latest.fileId !== file.fileId) {
      await openInitialVersion(latest)
      return
    }
    if (edit.value?.originalText !== latest.originalText && !(await loadVersion(latest))) return
  } catch (error) {
    recoveryError.value = String(error)
    return
  } finally {
    restoringRecovery.value = false
  }
  const key = JSON.stringify([record.root, record.path])
  recoveryPaused.value = true
  pendingRecovery.value = null
  state.value = 'ready'

  let timer: number | undefined
  const stop = () => {
    window.clearTimeout(timer)
    dismiss(toastId)
    cancelRecoveryExpiry.delete(key)
  }
  const undo = () => {
    stop()
    undoFileChoice = undefined
    finalizeFileChoice = undefined
    askUndoVersion.value = false
    recoveryPaused.value = false
    isDirty.value = false
    emit('dirty', false)
    pendingRecovery.value = record
    state.value = 'recovery'
  }
  const toastId = toast('已打开外部修改版本。', {
    action: {
      label: '撤销',
      run: () => {
        if (loading.signal.aborted) return
        if (isDirty.value || editorPage.value?.hasUnfinishedInput?.()) {
          window.clearTimeout(timer)
          dismiss(toastId)
          askUndoVersion.value = true
          return
        }
        undo()
      },
    },
  })
  undoToast = toastId
  undoFileChoice = undo
  const finalize = async () => {
    stop()
    askUndoVersion.value = false
    undoFileChoice = undefined
    finalizeFileChoice = undefined
    const clearing = clearEditRecovery(record.root, record.path)
    cancelRecoveryExpiry.set(key, () => clearing.catch(() => {}))
    try {
      await clearing
      recoveryError.value = ''
    } catch {
      toast('上次未保存的修改没有清理掉，下次打开可能会再问一次。', { kind: 'error' })
    } finally {
      // 清理失败也恢复备份：新的修改会替换旧副本，保存成功时也会再清理一次
      recoveryPaused.value = false
      cancelRecoveryExpiry.delete(key)
    }
  }
  finalizeFileChoice = finalize
  timer = window.setTimeout(finalize, TOAST_ACTION_MS)
  cancelRecoveryExpiry.set(key, stop)
}
async function discardEdits() {
  if (busy.value) return false
  if (editorPage.value) {
    const discarded = await editorPage.value.discardRecovery()
    if (!discarded) recoveryError.value = RECOVERY_CLEAR_ERROR
    return discarded
  }
  return false
}
async function leaveWithoutSaving(close = false) {
  if (!(await discardEdits())) return
  if (close) await closeSoftware()
  else emit('back', changed.value)
}
async function closeSoftware() {
  if ((await props.beforeClose?.()) === false) askClose.value = false
  else await destroyWindow()
}
async function chooseRecovery(restore: boolean) {
  const record = pendingRecovery.value
  if (!record || restoringRecovery.value) return
  if (restore) {
    restoringRecovery.value = true
    try {
      const media =
        record.pendingAttachments?.length || record.frames?.length || record.inlineImages?.length
          ? await readEditRecoveryMedia(record, loading.signal)
          : undefined
      if (loading.signal.aborted) return
      const changedOnDisk =
        record.originalText !== edit.value?.originalText ||
        (record.fileId != null && edit.value?.fileId != null && record.fileId !== edit.value.fileId)
      if (changedOnDisk) {
        const snapshot = await parseNoteSnapshot(record.path, record.originalText)
        if (loading.signal.aborted) return
        await loadVersion({ ...snapshot, fileId: record.fileId }, () => !loading.signal.aborted)
        if (loading.signal.aborted) return
      }
      await restoreEdits(record, media)
      if (changedOnDisk && state.value === 'ready') {
        await nextTick()
        await refreshFile(true)
      }
    } catch (error) {
      recoveryError.value = String(error)
    } finally {
      restoringRecovery.value = false
    }
    return
  }
  try {
    await clearEditRecovery(root.value, record.path)
  } catch (error) {
    recoveryError.value = String(error)
    return
  }
  pendingRecovery.value = null
  state.value = 'ready'
  await nextTick()
  await refreshFile()
}

const restoringRecovery = ref(false)
async function restoreEdits(record: NoteRecovery, media?: RecoveryMedia) {
  const restored = { ...record, images: record.images.map((image) => ({ ...image })) }
  const originalDomain = topFolder(record.path) || '其他'
  if (path.value !== record.path && record.domainName === originalDomain && job.value?.draft) {
    restored.draft = { ...restored.draft, domainId: job.value.draft.domainId }
  } else if (record.domainName) {
    cfg.value = mergeCollectionDomains(cfg.value, [record.domainName])
    const domain = cfg.value.domains.find((item) => item.name === record.domainName)
    if (domain) restored.draft = { ...record.draft, domainId: domain.id }
  }
  for (const [index, image] of (job.value?.images ?? []).entries()) {
    const originalIndex = image.noteImageIndex ?? index
    const saved = restored.images.find((entry) => entry.index === originalIndex)
    if (!saved) continue
    // 已落盘的裁剪已体现在当前附件中，不再裁第二次。
    if (JSON.stringify(saved.crop) === JSON.stringify(saved.savedCrop)) {
      saved.crop = null
      saved.savedCrop = null
      saved.source = edit.value?.images[originalIndex]?.path
      continue
    }
    if (!saved.source || saved.source === edit.value?.images[originalIndex]?.path) continue
    try {
      const rel = resolveAttachment(record.path, saved.source)
      const blob = await readCover(root.value, rel)
      if (loading.signal.aborted) return
      image.file = new File([blob], rel.split('/').pop() ?? 'image', { type: imageType(rel) })
    } catch {
      recoveryError.value = '裁剪所需原图无法读取，请检查附件后重试。未保存的修改已保留。'
      return
    }
  }
  recovery.value = restored
  recoveryMedia.value = media
  pendingRecovery.value = null
  state.value = 'ready'
}
const errorText = ref('')
const errorDetail = ref('')
const job = ref<Job>()
const edit = ref<EditInfo>()
/** 笔记所在的文件夹不是设置里的领域时，临时加进去，不然领域下拉里没有它，一保存就被改成“其他” */
const cfg = ref(props.config)
// 配置服务时保留编辑器和笔记临时领域，返回后用刚保存的服务。
watch(
  () => props.config.services,
  () => {
    cfg.value = { ...props.config, domains: cfg.value.domains }
  },
)
const changed = ref(false)
const existingTags = ref<string[]>(props.initialTags ?? [])
const editorVersion = ref(0)
type FileVersion = Awaited<ReturnType<typeof readNote>>
function parseFileBody(file: FileVersion) {
  return parseNoteBody(file.content, file.kind, file.mode)
}
const external = ref<{
  status: 'changed' | 'assets' | 'missing' | 'unavailable' | 'moved'
  version?: FileVersion
  relative?: string
}>()
const propertyIssues = ref<string[]>([])
const askFileSave = ref(false)
const confirmingOverwrite = shallowRef<FileVersion>()
const viewingFileVersion = ref(false)
const askReload = ref(false)
const copyDomain = ref<number | null>(null)
const refreshing = ref(false)
const previewEditor = shallowRef<Editor>()
const localPreview = shallowRef<Editor>()
const comparisonLimited = ref(false)
const sameBody = ref(false)
/** 两个版本里不一样的属性；只改了标签、标题时，光看正文会以为没区别 */
const fieldDifferences = ref<{ label: string; local: string; file: string }[]>([])
const summaryDifference = computed(() => fieldDifferences.value.find((field) => field.label === '概括'))
const comparedFields = computed(() => fieldDifferences.value.filter((field) => field.label !== '概括'))
type PairedExcerpt = { local: string; file: string }
function pairExcerpts(changes: NonNullable<ReturnType<typeof diffChars>>) {
  const excerpts = new Map<(typeof changes)[number], PairedExcerpt>()
  for (let start = 0; start < changes.length; start++) {
    if (!changes[start].added && !changes[start].removed) continue
    let end = start + 1
    while (end < changes.length && (changes[end].added || changes[end].removed)) end++
    const lead = changes[start - 1]?.value.split('\n').at(-1) ?? ''
    const tail = changes[end]?.value.split('\n')[0] ?? ''
    const cluster = changes.slice(start, end)
    const excerpt = (text: string) =>
      JSON.stringify({
        lead: (lead.length > 12 ? '…' : '') + lead.slice(-12),
        change: text.slice(0, 52),
        tail: text.length > 52 ? '…' : tail.slice(0, 12) + (tail.length > 12 ? '…' : ''),
      })
    const pair = {
      local: excerpt(
        cluster
          .filter((change) => change.removed)
          .map((change) => change.value)
          .join(''),
      ),
      file: excerpt(
        cluster
          .filter((change) => change.added)
          .map((change) => change.value)
          .join(''),
      ),
    }
    for (const change of cluster) excerpts.set(change, pair)
    start = end - 1
  }
  return excerpts
}
const summarySegments = computed(() => {
  const summary = summaryDifference.value
  if (!summary) return []
  const before = summary.local || '无'
  const after = summary.file || '无'
  const changes = diffChars(before, after, { timeout: 80 })
  if (!changes) return [[{ value: before }], [{ value: after }]]
  const excerpts = pairExcerpts(changes)
  const segments = changes.map((change) => ({ ...change, excerpt: excerpts.get(change) }))
  return [segments.filter((change) => !change.added), segments.filter((change) => !change.removed)]
})
const differenceScroll = ref<HTMLElement>()
const differenceStops = ref<{ top: number; percent: number; excerpt: PairedExcerpt }[]>([])
const hoveredDifference = ref<number>()
const focusedDifference = ref<number>()
type ExcerptParts = { lead: string; change: string; tail: string }
const inspectedDifference = computed(() => {
  const stop = differenceStops.value[hoveredDifference.value ?? focusedDifference.value ?? -1]
  if (!stop) return
  // 片段属性由 pairExcerpts 生成，保留截取前就已确定的差异边界。
  return {
    percent: stop.percent,
    local: JSON.parse(stop.excerpt.local) as ExcerptParts,
    file: JSON.parse(stop.excerpt.file) as ExcerptParts,
  }
})
const comparisonScrollMax = ref(0)
const comparisonScrollTop = ref(0)
function updateDifferenceStops() {
  const scroll = differenceScroll.value
  comparisonScrollMax.value = scroll && localPreview.value ? Math.max(0, scroll.scrollHeight - scroll.clientHeight) : 0
  comparisonScrollTop.value = scroll?.scrollTop ?? 0
  if (!scroll || !comparisonScrollMax.value) {
    if (differenceStops.value.length) differenceStops.value = []
    return
  }
  const top = scroll.getBoundingClientRect().top
  const stops: typeof differenceStops.value = []
  const marks = [...scroll.querySelectorAll('.diff-before, .diff-after')]
    .flatMap((mark) => {
      const local = mark.getAttribute('data-diff-local')
      const file = mark.getAttribute('data-diff-file')
      if (!local || !file) return []
      return [...mark.getClientRects()].map((rect) => ({
        offset: Math.max(0, rect.top - top + scroll.scrollTop),
        excerpt: { local, file },
      }))
    })
    .sort((first, second) => first.offset - second.offset)
  for (const { offset, excerpt } of marks) {
    const percent = (offset / scroll.scrollHeight) * 100
    if (percent - (stops.at(-1)?.percent ?? -100) < 4) continue
    stops.push({ top: Math.max(0, offset - 16), percent, excerpt })
  }
  if (
    stops.length !== differenceStops.value.length ||
    stops.some(
      (stop, index) =>
        stop.top !== differenceStops.value[index]?.top ||
        stop.percent !== differenceStops.value[index]?.percent ||
        stop.excerpt.local !== differenceStops.value[index]?.excerpt.local ||
        stop.excerpt.file !== differenceStops.value[index]?.excerpt.file,
    )
  )
    differenceStops.value = stops
}
function jumpToDifference(top: number) {
  const scroll = differenceScroll.value
  if (!scroll) return
  scroll.scrollTop = top
  comparisonScrollTop.value = scroll.scrollTop
}
watch(
  differenceScroll,
  (scroll, _previous, onCleanup) => {
    hoveredDifference.value = undefined
    focusedDifference.value = undefined
    updateDifferenceStops()
    if (!scroll || typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(updateDifferenceStops)
    resize.observe(scroll)
    onCleanup(() => resize.disconnect())
  },
  { flush: 'post' },
)

const lineObservers = new WeakMap<HTMLElement, () => void>()
function drawDifferenceLines(panel: HTMLElement) {
  const bounds = panel.getBoundingClientRect()
  const centers: number[] = []
  for (const mark of panel.querySelectorAll('.diff-before, .diff-after')) {
    for (const rect of mark.getClientRects()) {
      const center = Math.round(rect.top - bounds.top + rect.height / 2)
      if (!centers.some((line) => Math.abs(line - center) <= 3)) centers.push(center)
    }
  }
  panel.style.setProperty(
    '--diff-line-positions',
    centers.map((center) => `var(--sp-1) calc(${center}px - var(--fs-sm) / 2)`).join(', ') || '0 0',
  )
  panel.style.setProperty(
    '--diff-line-images',
    centers.map(() => 'linear-gradient(var(--accent), var(--accent))').join(', ') || 'none',
  )
  updateDifferenceStops()
}
const vDiffLines = {
  mounted(panel: HTMLElement) {
    drawDifferenceLines(panel)
    const resize =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => drawDifferenceLines(panel))
    resize?.observe(panel)
    const content = new MutationObserver(() => drawDifferenceLines(panel))
    content.observe(panel, { childList: true, subtree: true })
    lineObservers.set(panel, () => {
      resize?.disconnect()
      content.disconnect()
    })
  },
  updated: drawDifferenceLines,
  unmounted(panel: HTMLElement) {
    lineObservers.get(panel)?.()
    lineObservers.delete(panel)
  },
}
type ComparedFields = {
  title: string
  domain: string
  tags: string[]
  keywords: string[]
  collectionThought?: string
  summary: string
  source: string
}
function differentFields(local: ComparedFields, file: FileVersion) {
  const list = (items: string[]) => items.join('、')
  return [
    { label: '标题', local: local.title, file: file.title },
    { label: '领域', local: local.domain, file: file.domain },
    { label: '概括', local: local.summary, file: parseFileBody(file).summary },
    { label: '标签', local: list(local.tags), file: list(file.tags) },
    { label: '关键词', local: list(local.keywords), file: list(file.keywords) },
    {
      label: '收藏时的想法',
      local: local.collectionThought ?? '',
      file: file.collectionThought ?? '',
    },
    { label: '来源链接', local: local.source, file: file.source },
  ].filter((field) => field.local.trim() !== field.file.trim())
}

function previewText(editor: Editor) {
  let text = ''
  const positions: { offset: number; pos: number; length: number }[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock && text) text += '\n'
    if (!node.text) return
    positions.push({ offset: text.length, pos, length: node.text.length })
    text += node.text
  })
  return { text, positions }
}

function decorateDifference(local: Editor, disk: Editor) {
  const sides = [previewText(local), previewText(disk)]
  const [before, after] = sides.map(({ text }) => text)
  const changes = diffChars(before, after, { timeout: 80 })
  if (!changes) return false
  const excerpts = pairExcerpts(changes)
  for (const [index, editor] of [local, disk].entries()) {
    const { positions } = sides[index]
    const ranges: { start: number; end: number; excerpt?: PairedExcerpt }[] = []
    let cursor = 0
    for (const change of changes) {
      if (index ? change.removed : change.added) continue
      const end = cursor + change.value.length
      if (change.added || change.removed) {
        const previous = ranges.at(-1)
        const gap = previous ? sides[index].text.slice(previous.end, cursor) : ''
        if (previous && gap.length <= 2 && !/\s/.test(gap)) previous.end = end
        else ranges.push({ start: cursor, end, excerpt: excerpts.get(change) })
      }
      cursor = end
    }
    const changedBlocks = new Set<number>()
    let rangeIndex = 0
    const marks = positions.flatMap(({ offset, pos, length }) => {
      const result: Decoration[] = []
      const nodeEnd = offset + length
      while (ranges[rangeIndex]?.end <= offset) rangeIndex++
      for (let i = rangeIndex; i < ranges.length && ranges[i].start < nodeEnd; i++) {
        const from = Math.max(ranges[i].start, offset)
        const to = Math.min(ranges[i].end, nodeEnd)
        const start = editor.state.doc.resolve(pos + from - offset)
        if (start.depth && start.parent.isTextblock) changedBlocks.add(start.before())
        result.push(
          Decoration.inline(pos + from - offset, pos + to - offset, {
            class: index ? 'diff-after' : 'diff-before',
            'data-diff-local': ranges[i].excerpt?.local ?? '',
            'data-diff-file': ranges[i].excerpt?.file ?? '',
          }),
        )
      }
      return result
    })
    for (const from of changedBlocks) {
      const block = editor.state.doc.nodeAt(from)
      if (block) marks.push(Decoration.node(from, from + block.nodeSize, { class: 'diff-block' }))
    }
    const decorated = DecorationSet.create(editor.state.doc, marks)
    editor.registerPlugin(new Plugin({ props: { decorations: () => decorated } }))
  }
  return true
}
watch(
  () =>
    comparingRecovery.value && recoveryFile.value
      ? { version: recoveryFile.value, relative: path.value }
      : viewingFileVersion.value && !askReload.value
        ? external.value
        : undefined,
  (external, _previous, onCleanup) => {
    if (!external?.version) return
    const location = root.value
    const createPreview = (content: string, relative: string, label: string) =>
      new Editor({
        extensions: editorExtensions((src, wiki) => {
          if (/^[a-z][a-z0-9+.-]*:|^[/\\]/i.test(src)) return Promise.resolve(undefined)
          const asset = wiki ? src : resolveAttachment(relative, imageFilePath(src))
          return !wiki && asset.startsWith('附件/')
            ? readCover(location, asset)
            : readNotePicture(location, relative, asset, wiki)
        }),
        content,
        contentType: 'markdown',
        editable: false,
        editorProps: { attributes: { 'aria-label': label } },
      })
    const record = comparingRecovery.value ? pendingRecovery.value : undefined
    const draft = record
      ? {
          ...record.draft,
          domain: record.domainName ?? cfg.value.domains.find((d) => d.id === record.draft.domainId)?.name ?? '',
          source: record.sourceLink ?? external.version.source,
        }
      : isDirty.value
        ? editorPage.value?.currentDraft?.()
        : undefined
    const current = draft?.body
    fieldDifferences.value = draft ? differentFields(draft, external.version) : []
    const disk = parseFileBody(external.version)
    sameBody.value = !!draft && draft.body.trim() === disk.body.trim()
    const local = current === undefined ? undefined : createPreview(current, record?.path ?? path.value, LOCAL_VERSION)
    const content = local ? disk.body : external.version.content
    const preview = createPreview(content, external.relative ?? path.value, FILE_VERSION)
    comparisonLimited.value = !!local && !decorateDifference(local, preview)
    previewEditor.value = preview
    localPreview.value = local
    onCleanup(() => {
      preview.destroy()
      local?.destroy()
      previewEditor.value = undefined
      localPreview.value = undefined
    })
  },
)

const imageType = (name: string) => {
  const ext = name.split('.').pop()?.toLowerCase()
  return ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext ? `image/${ext}` : ''
}

// 关窗口时有没保存的修改也要问
const askClose = ref(false)
let unguard: (() => void) | undefined
const loading = new AbortController()
onBeforeUnmount(() => {
  loading.abort()
  if (askUndoVersion.value) finalizeFileChoice?.()
  if (undoFileChoice) dismiss(undoToast)
  window.removeEventListener('focus', onFocus)
  unguard?.()
})

async function loadVersion(f: FileVersion, accept = () => !loading.signal.aborted, relative = path.value) {
  const location = root.value
  const { summary, images, body, attachments, mediaSource, imageOnly, legacySpeechNote } = parseFileBody(f)
  let domains = props.config.domains
  let domain = props.config.domains.find((d) => d.name === f.domain)
  if (!domain) {
    domain = { id: nextDomainId(props.config.domains), name: f.domain } as Domain
    const list = props.config.domains
    const at = list.findIndex((d) => d.id === OTHER_DOMAIN_ID)
    domains = at < 0 ? [...list, domain] : [...list.slice(0, at), domain, ...list.slice(at)]
  }
  const files: JobImage[] = []
  let missing = 0
  for (const [noteImageIndex, img] of images.entries()) {
    const rel = img.wiki ? img.path : resolveAttachment(relative, img.path)
    try {
      const blob =
        !img.wiki && rel.startsWith('附件/')
          ? await readCover(location, rel)
          : await readNotePicture(location, relative, rel, img.wiki)
      if (loading.signal.aborted) return
      const name = rel.split('/').pop() ?? 'image'
      let original: Blob | undefined
      if (img.original && img.crop) {
        try {
          original = await readCover(location, resolveAttachment(relative, img.original))
        } catch {
          // 原图缺失时使用已保存的裁剪图。
        }
        if (loading.signal.aborted) return
      }
      files.push({
        file: new File([original ?? blob], name, { type: original?.type || imageType(name) }),
        noteImageIndex,
        width: img.width,
        zoom: img.zoom,
        crop: original ? img.crop : undefined,
      })
    } catch {
      if (loading.signal.aborted) return
      missing++
    }
  }
  let transcript = ''
  if (f.transcript) {
    try {
      transcript = await (await readCover(location, resolveAttachment(relative, f.transcript))).text()
    } catch {
      // 原文附件缺失时仍可打开笔记。
    }
    if (loading.signal.aborted) return
  }
  let timing: Job['timing']
  const media = f.kind === '音频' ? f.audio : f.kind === '视频' ? f.video : ''
  if (media && f.mediaSize && f.timingPath) {
    const text = !f.transcript && f.mode === '提取内容' && f.appNote ? savedSupplement(body).primary : transcript
    const rel = resolveAttachment(relative, f.timingPath)
    if (text && rel.startsWith('附件/') && /\/回听-[a-f\d]{32}\.json$/.test(rel)) {
      const raw = await readReplay(location, rel).catch(() => '')
      if (raw) timing = await decodeReplay({ text, media, size: f.mediaSize, range: f.mediaRange }, raw)
    }
  }
  if (!accept()) return false
  path.value = relative
  cfg.value = { ...props.config, domains }
  propertyIssues.value = f.propertyIssues.filter((key) => key !== 'tags' && key !== 'keywords')
  existingTags.value = [...new Set([...existingTags.value, ...f.tags])]
  job.value = {
    transcript,
    timing,
    mediaRange: f.mediaRange,
    fileName: f.stem,
    type: f.kind,
    mode: f.mode,
    steps: [],
    images: files,
    draft: {
      title: f.title,
      domainId: domain.id,
      tags: f.tags,
      keywords: f.keywords,
      collectionThought: f.collectionThought,
      summary,
      body,
      image_captions: images.map((i) => i.caption),
    },
  }
  edit.value = {
    originalText: f.originalText,
    mediaSize: f.mediaSize,
    appNote: f.appNote,
    fileId: f.fileId,
    assetsRevision: f.assetsRevision,
    path: relative,
    stem: f.stem,
    meta: {
      domain: f.domain,
      type: f.kind,
      mode: f.mode,
      rawType: f.rawKind || undefined,
      rawMode: f.rawMode || undefined,
      source: f.source,
      platform: f.platform,
      author: f.author,
      created: f.created,
      collectedAt: f.collectedAt,
      cover: f.cover,
      video: f.video,
      audio: f.audio,
      mediaRange: f.mediaRange,
      transcript: f.transcript,
      timingPath: f.timingPath,
      mediaSource,
      imageOnly,
      legacySpeechNote,
      extra: f.extra,
      preservedLabels: f.propertyIssues.filter((key) => key === 'tags' || key === 'keywords'),
      presentKeys: frontmatterKeys(f.originalText),
      originalText: f.originalText,
      originalDraft: {
        title: f.title,
        domain: f.domain,
        tags: [...f.tags],
        keywords: [...f.keywords],
        collectionThought: f.collectionThought,
        source: f.source,
        platform: f.platform,
        author: f.author,
        cover: f.cover,
        video: f.video,
        audio: f.audio,
        mode: f.mode,
        mediaRange: f.mediaRange,
        transcript: f.transcript,
        timingPath: f.timingPath,
      },
    },
    images,
    attachments,
    missing,
  }
  editorVersion.value++
  state.value = pendingRecovery.value ? 'recovery' : 'ready'
  void checkAttachmentsHome(edit.value, location, f)
  return true
}

function isMissing(error: unknown) {
  return /找不到这条笔记|可能已经被移走或删除/.test(String(error))
}

function onFocus() {
  void refreshFile()
}

function canReloadEditor() {
  return !busy.value && !askDelete.value && !isDirty.value && !editorPage.value?.hasUnfinishedInput?.()
}

async function refreshFile(forceConflict = false) {
  if (
    refreshing.value ||
    state.value !== 'ready' ||
    !edit.value ||
    (!forceConflict &&
      (recoveryPaused.value ||
        busy.value ||
        askDelete.value ||
        askFileSave.value ||
        askReload.value ||
        viewingFileVersion.value))
  )
    return
  refreshing.value = true
  const opened = edit.value
  const location = root.value
  const samePage = () => !loading.signal.aborted && edit.value === opened && root.value === location
  const mayReload = () => samePage() && canReloadEditor()
  const scroll = editorPage.value?.scrollPosition?.() ?? 0
  try {
    const latest = await readNote(location, path.value)
    if (!samePage()) return
    const fileChanged = opened.fileId != null && latest.fileId != null && latest.fileId !== opened.fileId
    const textChanged = latest.originalText !== opened.originalText || fileChanged
    const assetsChanged = opened.assetsRevision != null && latest.assetsRevision !== opened.assetsRevision
    if (!textChanged && !assetsChanged) {
      opened.fileId = latest.fileId
      opened.assetsRevision = latest.assetsRevision
      external.value = undefined
      return
    }
    if (!forceConflict && mayReload() && (await loadVersion(latest, mayReload))) {
      external.value = undefined
      await nextTick()
      editorPage.value?.restoreScrollPosition?.(scroll)
    } else if (samePage()) {
      external.value = { status: textChanged ? 'changed' : 'assets', version: latest }
    }
  } catch (error) {
    if (!samePage()) return
    const missing = isMissing(error)
    if (missing && opened.fileId) {
      try {
        const moved = await findMovedNote(location, opened.path, opened.fileId)
        if (moved && samePage()) {
          const latest = await readNote(location, moved)
          if (latest.fileId === opened.fileId && samePage()) {
            if (!forceConflict && mayReload() && (await loadVersion(latest, mayReload, moved))) {
              changed.value = true
              external.value = undefined
            } else if (samePage()) {
              external.value = { status: 'moved', version: latest, relative: moved }
            }
            return
          }
        }
      } catch {
        // 无法确定新位置时保留已经打开的内容。
      }
    }
    if (samePage()) external.value = { status: missing ? 'missing' : 'unavailable' }
  } finally {
    refreshing.value = false
  }
}

async function reloadFromDisk() {
  if (busy.value || refreshing.value) return
  const opened = edit.value
  const location = root.value
  const accept = () => !loading.signal.aborted && edit.value === opened && root.value === location
  refreshing.value = true
  try {
    const relative = external.value?.relative ?? path.value
    const latest = await readNote(location, relative)
    if (!accept()) return
    const previewed = viewingFileVersion.value && external.value?.version
    if (previewed && (previewed.originalText !== latest.originalText || previewed.fileId !== latest.fileId)) {
      external.value = {
        ...external.value,
        status: external.value?.status === 'moved' ? 'moved' : 'changed',
        version: latest,
      }
      askReload.value = false
      toast('外部修改版本又有更新，请重新确认。')
      return
    }
    if (!(await discardEdits()) || !accept()) return
    pendingRecovery.value = null
    recovery.value = undefined
    recoveryMedia.value = undefined
    if (await loadVersion(latest, accept, relative)) {
      if (relative !== opened?.path) changed.value = true
      onDirty(false)
      external.value = undefined
      askReload.value = false
      viewingFileVersion.value = false
    }
  } catch (error) {
    if (accept()) external.value = { status: isMissing(error) ? 'missing' : 'unavailable' }
    askReload.value = false
  } finally {
    refreshing.value = false
  }
}

function openFileSaveDialog() {
  confirmingOverwrite.value = undefined
  askFileSave.value = true
  if (!propertyIssues.value.length) void refreshFile(true)
}

async function inspectFileVersion() {
  if (propertyIssues.value.length) {
    askFileSave.value = false
    return
  }
  if (external.value?.version) {
    askFileSave.value = false
    versionChoice.value = 'draft'
    viewingFileVersion.value = true
    return
  }
  if (external.value) {
    await refreshFile(true)
    if (!external.value) askFileSave.value = false
    return
  }
  askFileSave.value = false
}

async function saveLocalCopy() {
  if (busy.value || propertyIssues.value.length) return
  const conflict = external.value
  if (!conflict) return
  askFileSave.value = false
  if (conflict.status === 'missing' || conflict.status === 'unavailable') {
    copyDomain.value =
      conflict.status === 'missing' ? OTHER_DOMAIN_ID : (editorPage.value?.currentDomainId?.() ?? OTHER_DOMAIN_ID)
    return
  }
  if (conflict.status === 'moved' && conflict.version) {
    cfg.value = mergeCollectionDomains(cfg.value, [conflict.version.domain])
    const domain = cfg.value.domains.find((item) => item.name === conflict.version?.domain)
    await nextTick()
    if (external.value !== conflict || loading.signal.aborted) return
    await editorPage.value?.saveCopy(domain?.id, true)
  } else await editorPage.value?.saveCopy()
}

async function confirmCopyDomain() {
  const domainId = copyDomain.value
  if (domainId === null) return
  copyDomain.value = null
  await editorPage.value?.saveCopy(domainId)
}

onMounted(async () => {
  window.addEventListener('focus', onFocus)
  if (!props.initialTags)
    void listVaultTags(root.value)
      .then((t) => {
        if (!loading.signal.aborted) existingTags.value = [...new Set([...t, ...existingTags.value])]
      })
      .catch(() => {})
  try {
    try {
      await cancelRecoveryExpiry.get(JSON.stringify([root.value, path.value]))?.()
      pendingRecovery.value =
        (await listEditRecoveries()).find((r) => r.root === root.value && r.path === path.value) ?? null
    } catch (error) {
      recoveryError.value = `恢复副本暂时无法读取：${String(error)}。`
    }
    if (loading.signal.aborted) return
    const f = await readNote(root.value, path.value)
    if (loading.signal.aborted) return
    await openInitialVersion(f)
  } catch (e) {
    if (loading.signal.aborted) return
    const id = pendingRecovery.value?.fileId
    if (id && isMissing(e)) {
      try {
        const moved = await findMovedNote(root.value, path.value, id)
        if (moved && !loading.signal.aborted) {
          const found = await readNote(root.value, moved)
          if (found.fileId === id && (await openInitialVersion(found, moved))) {
            changed.value = true
          }
        }
      } catch {
        // 文件再次移走或无法读取，仍可从原有恢复入口保留本地修改。
      }
    }
    if (loading.signal.aborted) return
    if (state.value === 'loading') {
      const failure = describeError(e)
      errorText.value = e instanceof ShellError ? failure.message : String(e)
      errorDetail.value = failure.detail ?? ''
      state.value = isMissing(e) ? 'gone' : 'error'
    }
  }
  if (loading.signal.aborted) return
  // 放在最后：浏览器预览里没有窗口，这一句会直接报错
  guardClose(
    () => isDirty.value,
    () => {
      if (props.configuring) emit('revealForClose')
      askClose.value = true
    },
  )
    .then((f) => {
      if (loading.signal.aborted) f()
      else unguard = f
    })
    .catch(() => {})
})

async function openInitialVersion(file: FileVersion, relative = path.value) {
  const record = pendingRecovery.value
  if (record) {
    recoveryFile.value = file
    // 旧版草稿没有个人想法，恢复旧快照和比较版本时都沿用磁盘值。空串表示用户主动清空。
    record.draft.collectionThought ??= file.collectionThought ?? ''
    if (recoveryMatchesFile(record, file)) {
      try {
        await clearEditRecovery(record.root, record.path)
        pendingRecovery.value = null
      } catch (error) {
        recoveryError.value = String(error)
      }
    }
  }
  return loadVersion(file, undefined, relative)
}

const canOverwrite = computed(
  () => isDirty.value && !!external.value?.version && !external.value.relative && !propertyIssues.value.length,
)
async function overwriteExternalVersion() {
  const approved = external.value?.version
  const confirmed = confirmingOverwrite.value
  confirmingOverwrite.value = undefined
  if (!approved || !confirmed || !canOverwrite.value || refreshing.value || busy.value) return
  if (confirmed.originalText !== approved.originalText || confirmed.fileId !== approved.fileId) {
    toast('外部修改版本又有更新，请重新确认。')
    return
  }
  await refreshFile(true)
  if (loading.signal.aborted || !askFileSave.value) return
  const latest = external.value?.version
  if (
    !latest ||
    !canOverwrite.value ||
    latest.originalText !== approved.originalText ||
    latest.fileId !== approved.fileId
  ) {
    toast('外部修改版本又有更新，请重新确认。')
    return
  }
  askFileSave.value = false
  await editorPage.value?.overwriteFile(approved.originalText, approved.fileId)
}

// ---- 保存后：领域或文件名变了，笔记的位置也变了 ----
async function onUpdated(rel: string, text: string) {
  path.value = rel
  if (edit.value)
    edit.value = {
      ...edit.value,
      originalText: text,
      fileId: undefined,
      assetsRevision: undefined,
      path: rel,
      stem: rel.split('/').pop()!.replace(/\.md$/i, ''),
    }
  external.value = undefined
  changed.value = true
  const saved = edit.value
  if (!saved) return
  const location = root.value
  const current = await readNote(location, rel).catch(() => undefined)
  if (loading.signal.aborted || root.value !== location || edit.value !== saved || current?.originalText !== text)
    return
  saved.fileId = current.fileId
  saved.assetsRevision = current.assetsRevision
}

function onConfigChanged(c: Config) {
  cfg.value = c
  emit('configChanged', c)
}

// ---- 有改动还没保存时离开 ----
const isDirty = ref(false)
const askLeave = ref(false)
function onDirty(v: boolean) {
  isDirty.value = v
  emit('dirty', v)
}
function back() {
  if (busy.value) return
  if (isDirty.value) askLeave.value = true
  else emit('back', changed.value)
}

/** 确认真的存好、没有剩下的修改，才算可以离开 */
async function saveEdits() {
  if (busy.value || !(await editorPage.value?.saveChanges())) return false
  await nextTick()
  return !isDirty.value
}
async function saveAndBack() {
  if (busy.value) return
  askLeave.value = false
  if (await saveEdits()) emit('back', true)
}
async function saveAndClose() {
  if (await saveEdits()) await closeSoftware()
  else askClose.value = false
}

// ---- 删除 ----
const askDelete = ref(false)
const deleting = ref(false)
const busy = computed(() => deleting.value || !!editorPage.value?.saving || !!editorPage.value?.organizing)
defineExpose({ discardEdits, saveEdits, busy, refreshFile })
const deleteError = ref('')
async function remove() {
  if (busy.value || !edit.value || external.value) return
  deleting.value = true
  const target = { root: root.value, path: path.value }
  deleteError.value = ''
  try {
    const result = await deleteNote(target.root, target.path, edit.value.originalText, edit.value.fileId)
    const cleared = await editorPage.value?.discardRecovery()
    emit('deleted', { ...target, ...result, recoveryFailed: cleared === false })
  } catch (e) {
    deleteError.value = String(e)
    if (isMissing(e) || deleteError.value.includes('已被其他程序修改')) {
      askDelete.value = false
      await refreshFile(true)
      toast('文件已发生变化，未删除笔记。', { kind: 'error' })
    }
  } finally {
    deleting.value = false
  }
}

/** 笔记引用了附件但附件文件夹不在原处时，在正文上方说明原因；被挪进领域文件夹时可一键移回 */
async function checkAttachmentsHome(opened: EditInfo, location: string, file: FileVersion) {
  if (![file.content, file.cover, file.video, file.audio, file.transcript].some((value) => value.includes('附件/')))
    return
  try {
    const home = await locateAttachments(location)
    if (edit.value === opened && (home.kind === 'missing' || home.kind === 'moved')) opened.attachmentsHome = home
  } catch {
    // 检查失败时照常显示“图片文件不存在”。
  }
}

async function moveAttachmentsBack(folder: string) {
  const opened = edit.value
  const home = opened?.attachmentsHome
  if (home?.kind !== 'moved' || home.folder !== folder) return
  const location = root.value
  const samePage = () => !loading.signal.aborted && edit.value === opened && root.value === location
  const mayReload = () => samePage() && canReloadEditor()
  try {
    await restoreAttachments(location, home)
  } catch (error) {
    if (samePage()) toast(`没能移回：${String(error)}`, { kind: 'error' })
    return
  }
  if (!samePage() || !opened) return
  opened.attachmentsHome = undefined
  try {
    // 等待磁盘、读取图片时仍能输入，替换编辑器前也要核对。
    if (mayReload()) {
      const latest = await readNote(location, path.value)
      if (mayReload() && (await loadVersion(latest, mayReload))) {
        toast('附件文件夹已移回原处。')
        return
      }
    }
  } catch {
    if (mayReload()) {
      toast('附件文件夹已移回。重新打开这篇笔记，图片就会显示。')
      return
    }
  }
  if (samePage()) toast('附件文件夹已移回。保存后重新打开这篇笔记，图片就会显示。')
}
</script>

<template>
  <p v-if="state === 'loading'" class="hint">正在打开…</p>
  <ConfirmPage
    v-else-if="state === 'ready' && job && edit"
    ref="editorPage"
    :key="editorVersion"
    :recovery="recovery"
    :recovery-media="recoveryMedia"
    :recovery-paused="recoveryPaused"
    :config="cfg"
    :active="!configuring"
    :job="job"
    :prompts="prompts"
    :search-target="searchTarget"
    :edit="edit"
    :file-blocked="!!external || propertyIssues.length > 0"
    :existing-tags="existingTags"
    @updated="onUpdated"
    @organized="emit('organized', $event)"
    @file-conflict="openFileSaveDialog"
    @accept-version="finalizeFileChoice?.()"
    @back="back"
    @remove="askDelete = true"
    @dirty="onDirty"
    @go-settings="emit('goSettings', $event)"
    @config-changed="onConfigChanged"
    @restore-attachments="moveAttachmentsBack"
  />

  <NoticeDialog
    v-if="askFileSave && canOverwrite && confirmingOverwrite === undefined"
    class="align-leading-action"
    title="怎么保存你的修改？"
    neutral-text="继续编辑"
    cancel-text="另存为副本"
    ok-text="覆盖文件"
    danger
    :busy="busy || refreshing"
    @neutral="askFileSave = false"
    @cancel="saveLocalCopy"
    @ok="confirmingOverwrite = external?.version"
  >
    <p>{{ external?.status === 'assets' ? '这篇笔记的附件已被外部修改。' : '这篇笔记已被外部修改。' }}</p>
    <button v-press type="button" class="link view-external" :disabled="busy || refreshing" @click="inspectFileVersion">
      查看外部修改版本
    </button>
  </NoticeDialog>
  <NoticeDialog
    v-else-if="askFileSave && confirmingOverwrite !== undefined"
    title="覆盖文件？"
    cancel-text="取消"
    ok-text="确认覆盖"
    danger
    :busy="busy || refreshing"
    @cancel="confirmingOverwrite = undefined"
    @ok="overwriteExternalVersion"
  >
    <p>外部保存的修改会被替换。</p>
  </NoticeDialog>
  <NoticeDialog
    v-else-if="askFileSave"
    class="align-leading-action"
    title="暂时无法保存"
    :cancel-text="propertyIssues.length || !external ? '继续编辑' : external.version ? '查看外部修改版本' : '重新检查'"
    :neutral-text="external && !propertyIssues.length ? '继续编辑' : undefined"
    :ok-text="external && isDirty && !propertyIssues.length ? '另存为副本' : undefined"
    :busy="busy || refreshing"
    @neutral="askFileSave = false"
    @cancel="inspectFileVersion"
    @ok="saveLocalCopy"
  >
    <p>
      {{
        propertyIssues.length
          ? `请在其他编辑器里检查这些属性：${propertyIssues.join('、')}。`
          : refreshing && !external
            ? '正在检查文件。'
            : external?.status === 'moved'
              ? `文件已移到「${external.relative}」。`
              : external?.status === 'changed'
                ? '这篇笔记已被外部修改。'
                : external?.status === 'assets'
                  ? '这篇笔记的附件已被外部修改。'
                  : external?.status === 'missing'
                    ? '找不到这篇笔记。文件可能已移走或删除。'
                    : external?.status === 'unavailable'
                      ? '暂时无法读取这篇笔记。'
                      : '文件刚刚发生变化。请重新保存。'
      }}
    </p>
    <p v-if="isDirty">你还没保存的修改仍在。</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="copyDomain !== null"
    title="选择副本的领域"
    cancel-text="取消"
    ok-text="另存为副本"
    @cancel="copyDomain = null"
    @ok="confirmCopyDomain"
  >
    <SelectBox
      :model-value="copyDomain ?? OTHER_DOMAIN_ID"
      :options="cfg.domains.map((item) => ({ value: item.id, label: item.name }))"
      accessible-label="领域"
      @update:model-value="copyDomain = Number($event)"
    />
  </NoticeDialog>

  <NoticeDialog
    v-if="state === 'gone' || state === 'error'"
    :title="state === 'gone' ? '找不到这篇笔记' : '笔记打开失败'"
    :tone="state === 'gone' ? 'info' : 'error'"
    cancel-text="知道了"
    :ok-text="pendingRecovery ? '恢复未保存的修改' : '返回收藏库'"
    :busy="restoringRecovery"
    @cancel="emit('back', true)"
    @ok="pendingRecovery ? chooseRecovery(true) : emit('back', true)"
  >
    <p v-if="state === 'gone'">文件可能已被移动或删除。</p>
    <p v-else>{{ errorText }}</p>
    <CopyErrorButton v-if="state === 'error' && errorDetail" :detail="errorDetail" />
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
    <template v-if="pendingRecovery">
      <p>未保存的正文仍保留，可在下方复制。</p>
      <textarea class="recovery-copy" aria-label="恢复正文（只读）" readonly :value="pendingRecovery.draft.body" />
    </template>
  </NoticeDialog>

  <NoticeDialog
    v-if="(comparingRecovery && !confirmingRecoveryFile) || (viewingFileVersion && external?.version && !askReload)"
    :class="{ 'version-comparison': localPreview }"
    :title="localPreview || comparingRecovery ? '对比两个版本' : FILE_VERSION"
    :cancel-text="comparingRecovery ? '返回版本选择' : '返回编辑'"
    :ok-text="localPreview || comparingRecovery ? '打开选中版本' : '打开外部修改版本'"
    :busy="refreshing || restoringRecovery"
    @cancel="comparingRecovery ? (comparingRecovery = false) : (viewingFileVersion = false)"
    @ok="openSelectedVersion"
  >
    <p v-if="comparisonLimited">改动较多，请对照下面的两份正文。</p>
    <p v-else-if="localPreview && sameBody">
      {{ fieldDifferences.length ? '正文相同，下面是不同的属性。' : '正文和属性相同，图片、附件或其他内容有改动。' }}
    </p>
    <div class="comparison-scroll" :class="{ 'with-navigation': localPreview }">
      <div
        ref="differenceScroll"
        class="external-versions"
        @scroll="comparisonScrollTop = differenceScroll?.scrollTop ?? 0"
      >
        <section v-if="localPreview">
          <label class="version-label">
            <input v-model="versionChoice" type="radio" name="comparison-version" value="draft" />
            {{ LOCAL_VERSION }}
          </label>
          <div v-if="comparedFields.length" class="version-fields">
            <p v-for="field in comparedFields" :key="field.label">{{ field.label }}：{{ field.local || '无' }}</p>
          </div>
          <div
            v-diff-lines
            class="external-preview"
            :class="{ 'version-selected': versionChoice === 'draft' }"
            @click="versionChoice = 'draft'"
          >
            <p v-if="summaryDifference" class="version-summary">
              <strong>概括</strong>
              <span
                v-for="(segment, index) in summarySegments[0]"
                :key="index"
                :class="{ 'diff-before': 'removed' in segment && segment.removed }"
                :data-diff-local="'excerpt' in segment ? segment.excerpt?.local : undefined"
                :data-diff-file="'excerpt' in segment ? segment.excerpt?.file : undefined"
                >{{ segment.value }}</span
              >
            </p>
            <EditorContent :editor="localPreview" />
          </div>
        </section>
        <section>
          <label v-if="localPreview" class="version-label">
            <input v-model="versionChoice" type="radio" name="comparison-version" value="file" />
            {{ FILE_VERSION }}
          </label>
          <div v-if="localPreview && comparedFields.length" class="version-fields">
            <p v-for="field in comparedFields" :key="field.label">{{ field.label }}：{{ field.file || '无' }}</p>
          </div>
          <div
            v-diff-lines
            class="external-preview"
            :class="{ 'version-selected': versionChoice === 'file' }"
            @click="versionChoice = 'file'"
          >
            <p v-if="summaryDifference" class="version-summary">
              <strong>概括</strong>
              <span
                v-for="(segment, index) in summarySegments[1]"
                :key="index"
                :class="{ 'diff-after': 'added' in segment && segment.added }"
                :data-diff-local="'excerpt' in segment ? segment.excerpt?.local : undefined"
                :data-diff-file="'excerpt' in segment ? segment.excerpt?.file : undefined"
                >{{ segment.value }}</span
              >
            </p>
            <EditorContent :editor="previewEditor" />
          </div>
        </section>
      </div>
      <div v-if="comparisonScrollMax" class="difference-navigation" role="group" aria-label="差异位置">
        <input
          class="comparison-scrollbar"
          type="range"
          min="0"
          :max="comparisonScrollMax"
          :value="comparisonScrollTop"
          aria-label="滚动版本对比"
          @input="jumpToDifference(Number(($event.target as HTMLInputElement).value))"
        />
        <button
          v-for="(stop, index) in differenceStops"
          :key="index"
          type="button"
          :style="{ top: stop.percent + '%' }"
          :aria-label="`跳到第 ${index + 1} 处差异`"
          @mouseenter="hoveredDifference = index"
          @mouseleave="hoveredDifference = undefined"
          @focus="focusedDifference = index"
          @blur="focusedDifference = undefined"
          @click="jumpToDifference(stop.top)"
        />
        <div
          v-if="inspectedDifference"
          class="difference-preview"
          role="tooltip"
          :style="{ '--difference-position': inspectedDifference.percent + '%' }"
        >
          <p>
            <strong>{{ LOCAL_VERSION }}</strong
            ><span
              >{{ inspectedDifference.local.lead
              }}<mark v-if="inspectedDifference.local.change">{{ inspectedDifference.local.change }}</mark
              >{{ inspectedDifference.local.tail
              }}<template
                v-if="
                  !inspectedDifference.local.lead &&
                  !inspectedDifference.local.change &&
                  !inspectedDifference.local.tail
                "
                >无</template
              ></span
            >
          </p>
          <p>
            <strong>{{ FILE_VERSION }}</strong
            ><span
              >{{ inspectedDifference.file.lead
              }}<mark v-if="inspectedDifference.file.change">{{ inspectedDifference.file.change }}</mark
              >{{ inspectedDifference.file.tail
              }}<template
                v-if="
                  !inspectedDifference.file.lead && !inspectedDifference.file.change && !inspectedDifference.file.tail
                "
                >无</template
              ></span
            >
          </p>
        </div>
      </div>
    </div>
  </NoticeDialog>

  <NoticeDialog
    v-if="askReload"
    title="放弃未保存的修改？"
    cancel-text="取消"
    ok-text="放弃修改"
    danger
    :busy="refreshing"
    @cancel="askReload = false"
    @ok="reloadFromDisk"
  >
    <p>使用此版本会放弃你未保存的修改。</p>
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="askDelete"
    title="删除这篇笔记？"
    tone="error"
    danger
    cancel-text="取消"
    ok-text="删除"
    :busy="deleting"
    @cancel="askDelete = false"
    @ok="remove"
  >
    <p v-if="isMac">
      笔记及仅由它引用的图片将移入{{ systemTrashName }}。删除后可撤销，也可从{{ systemTrashName }}恢复。
    </p>
    <p v-else>笔记及仅由它引用的图片将移入 {{ systemTrashName }}。删除后可撤销，也可从回收站恢复。</p>
    <p v-if="deleteError" class="err"><CircleAlert :size="14" aria-hidden="true" />{{ deleteError }}</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="askLeave"
    :title="UNSAVED_CHANGES"
    group-actions
    neutral-text="继续编辑"
    cancel-text="放弃修改"
    ok-text="保存并返回"
    @neutral="askLeave = false"
    @cancel="leaveWithoutSaving()"
    @ok="saveAndBack"
  >
    <p>{{ DISCARD_WARNING }}</p>
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="askClose"
    :title="UNSAVED_CHANGES"
    group-actions
    neutral-text="继续编辑"
    cancel-text="放弃修改"
    ok-text="保存并关闭"
    :busy="busy"
    @neutral="askClose = false"
    @cancel="leaveWithoutSaving(true)"
    @ok="saveAndClose"
  >
    <p>{{ DISCARD_WARNING }}</p>
    <p v-if="closeNotice?.()">新增页还有内容：{{ closeNotice() }}</p>
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="askUndoVersion"
    title="撤销版本选择？"
    cancel-text="继续编辑"
    ok-text="撤销版本选择"
    @cancel="finalizeFileChoice?.()"
    @ok="undoFileChoice?.()"
  >
    <p>撤销会放弃你刚才在已打开版本上的修改。</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="state === 'recovery' && pendingRecovery && recoveryConflict && !comparingRecovery && !confirmingRecoveryFile"
    class="align-leading-action"
    title="打开哪个版本？"
    cancel-text="对比两个版本"
    neutral-text="返回收藏库"
    ok-text="打开选中版本"
    :busy="restoringRecovery"
    @neutral="emit('back', false)"
    @ok="openSelectedVersion"
    @cancel="comparingRecovery = true"
  >
    <p class="recovery-context">《{{ recoveryFile?.title }}》有未保存的修改，文件也已被外部修改。</p>
    <div class="recovery-options">
      <label>
        <input
          v-model="versionChoice"
          type="radio"
          name="recovery-version"
          value="draft"
          :disabled="restoringRecovery"
        />
        <span class="recovery-option-heading">
          <strong>{{ LOCAL_VERSION }}</strong>
          <span>{{ versionTime(pendingRecovery.savedAt) }} 编辑</span>
        </span>
      </label>
      <label>
        <input
          v-model="versionChoice"
          type="radio"
          name="recovery-version"
          value="file"
          :disabled="restoringRecovery"
        />
        <span class="recovery-option-heading">
          <strong>{{ FILE_VERSION }}</strong>
          <span>{{ versionTime(recoveryFile?.modifiedAt) }} 保存</span>
        </span>
      </label>
    </div>
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
  </NoticeDialog>
  <NoticeDialog
    v-if="state === 'recovery' && confirmingRecoveryFile"
    title="打开外部修改版本？"
    cancel-text="返回选择"
    ok-text="打开外部修改版本"
    :busy="restoringRecovery"
    @cancel="confirmingRecoveryFile = false"
    @ok="confirmRecoveryFile"
  >
    <p>打开后，你没保存的修改会丢弃。</p>
  </NoticeDialog>
  <NoticeDialog
    v-if="state === 'recovery' && pendingRecovery && !recoveryConflict && !comparingRecovery && !confirmingRecoveryFile"
    title="恢复未保存的修改？"
    dismiss-to-neutral
    cancel-text="放弃修改"
    ok-text="恢复修改"
    :busy="restoringRecovery"
    @neutral="emit('back', false)"
    @cancel="chooseRecovery(false)"
    @ok="chooseRecovery(true)"
  >
    <p>《{{ pendingRecovery.draft.title }}》上次在 ContentToMd 里有未保存的修改。</p>
    <template v-if="recoveryError">
      <p class="err">{{ recoveryError }}</p>
      <textarea class="recovery-copy" aria-label="恢复正文（只读）" readonly :value="pendingRecovery.draft.body" />
    </template>
  </NoticeDialog>
  <p v-if="recoveryError" class="open-error" role="alert">{{ recoveryError }}</p>
</template>

<style scoped>
.align-leading-action :deep(.neutral) {
  margin-inline-start: calc(-1 * var(--px-md));
}
.hint {
  padding: var(--sp-6);
  color: var(--muted);
  font-size: var(--fs-sm);
}
.view-external {
  margin-block-start: var(--sp-2);
  padding-inline: 0;
}
.view-external:hover:not(:disabled) {
  background: transparent;
  text-decoration: underline;
  text-underline-offset: 0.18em;
}
.version-fields {
  margin-block-end: var(--sp-2);
  color: var(--muted);
  font-size: var(--fs-sm);
  overflow-wrap: anywhere;
}
.version-fields p {
  margin: 0;
}
.recovery-options {
  display: grid;
  gap: var(--sp-2);
  margin-block-start: var(--sp-3);
}
.recovery-context {
  overflow-wrap: anywhere;
}
.recovery-options label {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  box-sizing: border-box;
  cursor: pointer;
  min-height: var(--h-md);
  text-align: start;
  line-height: 1.5;
  padding: var(--sp-2) var(--sp-3);
  color: var(--fg);
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}
.recovery-options label:hover {
  background: var(--hover);
}
.recovery-options label:has(:checked),
.external-preview.version-selected {
  border-color: var(--accent);
}
.recovery-options input,
.version-label input {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  margin: 0;
  opacity: 0;
}
.recovery-options label:has(:checked),
.external-preview.version-selected {
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.recovery-options label:has(:focus-visible):not(:has(:checked)),
.external-versions section:has(input:focus-visible) .external-preview:not(.version-selected) {
  outline: 1px dashed var(--muted);
  outline-offset: 2px;
}
.recovery-option-heading {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--sp-1) var(--sp-2);
}
.recovery-option-heading > span {
  color: var(--muted);
  font-size: var(--fs-sm);
}
.recovery-copy {
  box-sizing: border-box;
  width: 100%;
  min-height: var(--note-preview-height);
  font: inherit;
  color: var(--fg);
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: var(--sp-2);
}
.version-comparison :deep(.dialog) {
  width: min(var(--note-comparison-width), 100%);
}
.comparison-scroll {
  position: relative;
}
.comparison-scroll.with-navigation {
  padding-inline-end: var(--sp-5);
}
.difference-navigation {
  position: absolute;
  inset-block: var(--sp-2);
  inset-inline-end: 0;
  width: var(--sp-4);
}
.difference-navigation::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline: calc((100% - var(--sp-2)) / 2);
  border-radius: var(--radius-pill);
  background: var(--hover);
}
.comparison-scrollbar {
  position: absolute;
  inset: 0;
  appearance: none;
  writing-mode: vertical-lr;
  direction: ltr;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  background: transparent;
  cursor: ns-resize;
}
.comparison-scrollbar::-webkit-slider-thumb {
  appearance: none;
  width: var(--sp-2);
  height: var(--sp-5);
  border-radius: var(--radius-pill);
  background: var(--line-strong);
}
.comparison-scrollbar:is(:hover, :focus-visible)::-webkit-slider-thumb {
  background: var(--muted);
}
.comparison-scroll.with-navigation .external-versions {
  scrollbar-width: none;
}
.comparison-scroll.with-navigation .external-versions::-webkit-scrollbar {
  display: none;
}
.difference-navigation button {
  position: absolute;
  inset-inline: 0;
  display: grid;
  place-items: center;
  width: 100%;
  height: var(--sp-3);
  padding: 0;
  border: 0;
  background: transparent;
  transform: translateY(-50%);
}
.difference-navigation button::before {
  content: '';
  width: var(--sp-1);
  height: var(--sp-1);
  border-radius: var(--radius-pill);
  background: var(--err);
}
.difference-navigation button:hover::before,
.difference-navigation button:focus-visible::before {
  transform: scale(1.4);
}
.difference-preview {
  position: absolute;
  z-index: 2;
  inset-inline-end: calc(100% + var(--sp-2));
  inset-block-start: clamp(0px, var(--difference-position), max(0px, calc(100% - var(--h-md) * 4)));
  width: min(360px, 55vw);
  padding: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--card);
  box-shadow: var(--shadow-pop);
  pointer-events: none;
}
.difference-preview p {
  display: grid;
  gap: var(--sp-1);
  margin: 0;
  overflow-wrap: anywhere;
}
.difference-preview p + p {
  margin-block-start: var(--sp-2);
}
.difference-preview mark,
.external-preview :deep(:is(.diff-before, .diff-after)) {
  color: inherit;
  background: color-mix(in srgb, var(--attention) 36%, var(--card));
  border-radius: var(--radius-sm);
  text-decoration: underline;
  text-decoration-color: var(--warn);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.14em;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
.difference-preview span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.external-versions {
  display: grid;
  gap: var(--sp-3);
  max-block-size: min(54vh, calc(var(--note-preview-height) * 2));
  padding: var(--sp-1) var(--sp-2) var(--sp-1) var(--sp-1);
  scrollbar-gutter: stable;
  overflow: auto;
}
.version-comparison .external-versions {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, calc(var(--note-preview-width) / 2)), 1fr));
}
.external-versions section {
  min-width: 0;
}
.external-preview {
  overflow-wrap: anywhere;
  padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-3);
  background-image: var(--diff-line-images, none);
  background-repeat: no-repeat;
  background-size: 2px var(--fs-sm);
  background-position: var(--diff-line-positions, 0 0);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}
.external-preview :deep(:is(h1, h2, h3, h4, h5, h6)) {
  font-size: var(--fs-md);
  font-weight: var(--fw-heading);
  margin-block: var(--sp-2) var(--sp-1);
}
.version-label {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  cursor: pointer;
  color: var(--fg);
  font-weight: var(--fw-heading);
  margin-block: var(--sp-1);
  font-size: var(--fs-md);
}
.external-preview :deep(mark) {
  background: transparent;
}
.version-summary {
  margin-block-end: var(--sp-2);
  padding-block-end: var(--sp-2);
  border-block-end: 1px solid var(--line);
}
.version-summary strong {
  display: block;
}
.external-preview :deep(.tiptap > :first-child) {
  margin-block-start: 0;
}
.external-preview :deep(.tiptap > :last-child) {
  margin-block-end: 0;
}
.external-preview :deep(img) {
  max-width: 100%;
  height: auto;
}
.err {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  color: var(--err);
}
.open-error {
  position: fixed;
  bottom: var(--sp-4);
  left: 50%;
  transform: translateX(-50%);
  color: var(--err);
  font-size: var(--fs-sm);
}
</style>
