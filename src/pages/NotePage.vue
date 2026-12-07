<script setup lang="ts">
import { UNSAVED_CHANGES, LEAVE_CHANGES_WARNING } from '../core/editMessages'
// 笔记页（F22）：在收藏库里点一条笔记进来，直接复用确认页的界面修改正文和属性、改领域、删除。
// 这里管读笔记、读图片、删除确认、有改动还没保存时的提示；编辑和保存在 ConfirmPage 里
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Editor, EditorContent } from '@tiptap/vue-3'
import { CircleAlert } from '../components/icons'
import { toast } from '../components/useToast'
import {
  type Config,
  type Domain,
  mergeCollectionDomains,
  nextDomainId,
  notesRoot,
  OTHER_DOMAIN_ID,
} from '../core/config'
import { resolveAttachment } from '../core/library'
import { frontmatterKeys, parseNoteBody } from '../core/note'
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
  readNotePicture,
  readEditRecoveryMedia,
  readNote,
  parseNoteSnapshot,
  findMovedNote,
} from '../shell/tauri'
import type { DeletedNote } from '../shell/tauri'
import { isMac, systemTrashName } from '../shell/platform'
import { RECOVERY_CLEAR_ERROR, type NoteRecovery, type RecoveryMedia } from '../core/noteRecovery'
import ConfirmPage, { type EditInfo } from './ConfirmPage.vue'
import NoticeDialog from '../components/NoticeDialog.vue'
import SelectBox from '../components/SelectBox.vue'

const props = defineProps<{ config: Config; path: string }>()
const emit = defineEmits<{
  /** deleted：笔记已经删了，收藏库页要重新读 */
  back: [changed: boolean]
  /** 删除成功：笔记和图片已放进回收站，由外面给“撤销”的提示 */
  deleted: [info: { root: string; path: string } & DeletedNote]
  configChanged: [Config]
  goSettings: []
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
  if (close) await destroyWindow()
  else emit('back', changed.value)
}
async function chooseRecovery(restore: boolean) {
  const record = pendingRecovery.value
  if (!record || restoringRecovery.value) return
  if (restore) {
    restoringRecovery.value = true
    try {
      const media =
        record.pendingAttachments?.length || record.frames?.length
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
  const originalDomain = record.path.split('/').at(-2) ?? '其他'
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
const job = ref<Job>()
const edit = ref<EditInfo>()
/** 笔记所在的文件夹不是设置里的领域时，临时加进去，不然领域下拉里没有它，一保存就被改成“其他” */
const cfg = ref(props.config)
const changed = ref(false)
const existingTags = ref<string[]>([])
const editorVersion = ref(0)
type FileVersion = Awaited<ReturnType<typeof readNote>>
const external = ref<{
  status: 'changed' | 'assets' | 'missing' | 'unavailable' | 'moved'
  version?: FileVersion
  relative?: string
}>()
const propertyIssues = ref<string[]>([])
const askFileSave = ref(false)
const viewingFileVersion = ref(false)
const askReload = ref(false)
const copyDomain = ref<number | null>(null)
const refreshing = ref(false)
const previewEditor = shallowRef<Editor>()
watch(
  () => (viewingFileVersion.value && !askReload.value ? external.value : undefined),
  (external, _previous, onCleanup) => {
    if (!external?.version) return
    const location = root.value
    const relative = external.relative ?? path.value
    const preview = new Editor({
      extensions: editorExtensions((src, wiki) => {
        if (/^[a-z][a-z0-9+.-]*:|^[/\\]/i.test(src)) return Promise.resolve(undefined)
        const asset = wiki ? src : resolveAttachment(relative, imageFilePath(src))
        return !wiki && asset.startsWith('附件/')
          ? readCover(location, asset)
          : readNotePicture(location, relative, asset, wiki)
      }),
      content: external.version.content,
      contentType: 'markdown',
      editable: false,
      editorProps: { attributes: { 'aria-label': '外部版本正文' } },
    })
    previewEditor.value = preview
    onCleanup(() => {
      preview.destroy()
      previewEditor.value = undefined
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
  window.removeEventListener('focus', onFocus)
  unguard?.()
})

async function loadVersion(f: FileVersion, accept = () => !loading.signal.aborted, relative = path.value) {
  const location = root.value
  const { summary, images, body, attachments } = parseNoteBody(f.content)
  let nextConfig = props.config
  let domain = props.config.domains.find((d) => d.name === f.domain)
  if (!domain) {
    domain = { id: nextDomainId(props.config.domains), name: f.domain } as Domain
    const list = props.config.domains
    const at = list.findIndex((d) => d.id === OTHER_DOMAIN_ID)
    nextConfig = {
      ...props.config,
      domains: at < 0 ? [...list, domain] : [...list.slice(0, at), domain, ...list.slice(at)],
    }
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
  if (!accept()) return false
  path.value = relative
  cfg.value = nextConfig
  propertyIssues.value = f.propertyIssues.filter((key) => key !== 'tags' && key !== 'keywords')
  existingTags.value = [...new Set([...existingTags.value, ...f.tags])]
  job.value = {
    transcript,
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
      summary,
      body,
      image_captions: images.map((i) => i.caption),
    },
  }
  edit.value = {
    originalText: f.originalText,
    fileId: f.fileId,
    assetsRevision: f.assetsRevision,
    path: relative,
    stem: f.stem,
    meta: {
      domain: f.domain,
      type: f.kind,
      mode: f.mode,
      source: f.source,
      platform: f.platform,
      author: f.author,
      created: f.created,
      cover: f.cover,
      video: f.video,
      transcript: f.transcript,
      extra: f.extra,
      preservedLabels: f.propertyIssues.filter((key) => key === 'tags' || key === 'keywords'),
      presentKeys: frontmatterKeys(f.originalText),
    },
    images,
    attachments,
    missing,
  }
  editorVersion.value++
  state.value = pendingRecovery.value ? 'recovery' : 'ready'
  return true
}

function isMissing(error: unknown) {
  return /找不到这条笔记|可能已经被移走或删除/.test(String(error))
}

function onFocus() {
  void refreshFile()
}

async function refreshFile(forceConflict = false) {
  if (
    refreshing.value ||
    state.value !== 'ready' ||
    !edit.value ||
    (!forceConflict &&
      (busy.value || askDelete.value || askFileSave.value || askReload.value || viewingFileVersion.value))
  )
    return
  refreshing.value = true
  const opened = edit.value
  const location = root.value
  const samePage = () => !loading.signal.aborted && edit.value === opened && root.value === location
  const mayReload = () =>
    samePage() && !busy.value && !askDelete.value && !isDirty.value && !editorPage.value?.hasUnfinishedInput?.()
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
      toast('外部版本又有更新，请重新确认。')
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
  listVaultTags(root.value)
    .then((t) => {
      if (!loading.signal.aborted) existingTags.value = t
    })
    .catch(() => {})
  try {
    try {
      pendingRecovery.value =
        (await listEditRecoveries()).find((r) => r.root === root.value && r.path === path.value) ?? null
    } catch (error) {
      recoveryError.value = `恢复副本暂时无法读取：${String(error)}。`
    }
    if (loading.signal.aborted) return
    const f = await readNote(root.value, path.value)
    if (loading.signal.aborted) return
    await loadVersion(f)
  } catch (e) {
    if (loading.signal.aborted) return
    const id = pendingRecovery.value?.fileId
    if (id && isMissing(e)) {
      try {
        const moved = await findMovedNote(root.value, path.value, id)
        if (moved && !loading.signal.aborted) {
          const found = await readNote(root.value, moved)
          if (found.fileId === id && (await loadVersion(found, () => !loading.signal.aborted, moved))) {
            changed.value = true
          }
        }
      } catch {
        // 文件再次移走或无法读取，仍可从原有恢复入口保留本地修改。
      }
    }
    if (loading.signal.aborted) return
    if (state.value === 'loading') {
      errorText.value = String(e)
      state.value = isMissing(e) ? 'gone' : 'error'
    }
  }
  if (loading.signal.aborted) return
  // 放在最后：浏览器预览里没有窗口，这一句会直接报错
  guardClose(
    () => isDirty.value,
    () => (askClose.value = true),
  )
    .then((f) => {
      if (loading.signal.aborted) f()
      else unguard = f
    })
    .catch(() => {})
})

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

// ---- 删除 ----
const askDelete = ref(false)
const deleting = ref(false)
const busy = computed(() => deleting.value || !!editorPage.value?.saving)
defineExpose({ discardEdits, busy, refreshFile })
const deleteError = ref('')
async function remove() {
  if (busy.value || !edit.value || external.value) return
  deleting.value = true
  const target = { root: root.value, path: path.value }
  deleteError.value = ''
  try {
    const result = await deleteNote(target.root, target.path, edit.value.originalText, edit.value.fileId)
    await editorPage.value?.discardRecovery()
    emit('deleted', { ...target, ...result })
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
</script>

<template>
  <p v-if="state === 'loading'" class="hint">正在打开…</p>
  <ConfirmPage
    v-else-if="state === 'ready' && job && edit"
    ref="editorPage"
    :key="editorVersion"
    :recovery="recovery"
    :recovery-media="recoveryMedia"
    :config="cfg"
    :job="job"
    :edit="edit"
    :file-blocked="!!external || propertyIssues.length > 0"
    :existing-tags="existingTags"
    @updated="onUpdated"
    @file-conflict="openFileSaveDialog"
    @back="back"
    @remove="askDelete = true"
    @dirty="onDirty"
    @go-settings="emit('goSettings')"
    @config-changed="onConfigChanged"
  />

  <NoticeDialog
    v-if="askFileSave"
    title="暂时无法保存"
    :cancel-text="propertyIssues.length || !external ? '继续编辑' : external.version ? '查看文件里的版本' : '重新检查'"
    :neutral-text="external && !propertyIssues.length ? '继续编辑' : undefined"
    :ok-text="external && isDirty && !propertyIssues.length ? '另存我的修改' : undefined"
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
                ? '这篇笔记已在其他软件中修改。'
                : external?.status === 'assets'
                  ? '这篇笔记的附件已在其他软件中更新。'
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
    ok-text="另存一份"
    @cancel="copyDomain = null"
    @ok="confirmCopyDomain"
  >
    <SelectBox
      :model-value="copyDomain ?? OTHER_DOMAIN_ID"
      :options="cfg.domains.map((item) => ({ value: item.id, label: item.name }))"
      aria-label="领域"
      @update:model-value="copyDomain = Number($event)"
    />
  </NoticeDialog>

  <NoticeDialog
    v-if="state === 'gone' || state === 'error'"
    :title="state === 'gone' ? '找不到这篇笔记' : '笔记打开失败'"
    :tone="state === 'gone' ? 'info' : 'error'"
    cancel-text="知道了"
    :ok-text="pendingRecovery ? '恢复我的修改' : '返回收藏库'"
    :busy="restoringRecovery"
    @cancel="emit('back', true)"
    @ok="pendingRecovery ? chooseRecovery(true) : emit('back', true)"
  >
    <p v-if="state === 'gone'">文件可能已被移动或删除。</p>
    <p v-else>{{ errorText }}</p>
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
    <template v-if="pendingRecovery">
      <p>未保存的正文仍保留，可在下方复制。</p>
      <textarea class="recovery-copy" aria-label="恢复正文（只读）" readonly :value="pendingRecovery.draft.body" />
    </template>
  </NoticeDialog>

  <NoticeDialog
    v-if="viewingFileVersion && external?.version && !askReload"
    title="外部版本"
    cancel-text="返回编辑"
    ok-text="使用此版本"
    :busy="refreshing"
    @cancel="viewingFileVersion = false"
    @ok="isDirty ? (askReload = true) : reloadFromDisk()"
  >
    <EditorContent :editor="previewEditor" class="external-preview" :data-highlight-color="config.highlightColor" />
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
    cancel-text="继续编辑"
    ok-text="不保存，离开"
    @cancel="askLeave = false"
    @ok="leaveWithoutSaving()"
  >
    <p>{{ LEAVE_CHANGES_WARNING }}</p>
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="askClose"
    title="放弃修改并关闭？"
    cancel-text="继续编辑"
    ok-text="不保存并关闭"
    @cancel="askClose = false"
    @ok="leaveWithoutSaving(true)"
  >
    <p>本次修改将丢失，已保存的笔记不受影响。</p>
    <p v-if="recoveryError" class="err">{{ recoveryError }}</p>
  </NoticeDialog>

  <NoticeDialog
    v-if="state === 'recovery' && pendingRecovery"
    title="恢复未保存的修改？"
    dismiss-to-neutral
    cancel-text="放弃修改"
    ok-text="恢复修改"
    :busy="restoringRecovery"
    @neutral="emit('back', false)"
    @cancel="chooseRecovery(false)"
    @ok="chooseRecovery(true)"
  >
    <p>笔记《{{ pendingRecovery.draft.title }}》有未保存的修改。</p>
    <p>恢复后，请保存笔记。放弃后，这些修改将丢失。</p>
    <p v-if="pendingRecovery.originalText !== edit?.originalText">
      文件已在其他软件中修改。恢复后可将你的修改另存一份。
    </p>
    <template v-if="recoveryError">
      <p class="err">{{ recoveryError }}</p>
      <textarea class="recovery-copy" aria-label="恢复正文（只读）" readonly :value="pendingRecovery.draft.body" />
    </template>
  </NoticeDialog>
  <p v-if="recoveryError" class="open-error" role="alert">{{ recoveryError }}</p>
</template>

<style scoped>
.hint {
  padding: var(--sp-6);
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
.external-preview {
  max-block-size: var(--note-preview-height);
  overflow: auto;
  overflow-wrap: anywhere;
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
