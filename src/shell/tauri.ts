// 外壳接口：配置读写、选文件夹、网络请求。界面和核心只通过这里接触 Tauri

import { getVersion } from '@tauri-apps/api/app'
import { Channel, invoke as call, isTauri, Resource } from '@tauri-apps/api/core'
import { check, type DownloadEvent } from '@tauri-apps/plugin-updater'
import { listen } from '@tauri-apps/api/event'
import type { HistoryAction } from '../editor/menuHistory'
import { getCurrentWindow, UserAttentionType } from '@tauri-apps/api/window'
import { open } from '@tauri-apps/plugin-dialog'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import type { Config } from '../core/config'
import { inspectCollectionDomains, notesRoot } from '../core/config'
import type { Fetch } from '../core/services'
import type { Job } from '../core/pipeline'
import { DRAFT_JSON, toDraft, type DraftData } from '../core/draft'
import { ShellError } from '../core/errors'
import { parseUsage, type UsageRecord } from '../core/cost'
import { CollectionFactsSchema, parseNoteList, type LibraryNote } from '../core/library'
import { parseNoteFile } from '../core/note'
import { imageMimeType, takeLeadingTitle } from '../core/importNote'
import { NoteRecoverySchema, type NoteRecovery, type RecoveryAsset, type RecoveryMedia } from '../core/noteRecovery'

/** 外壳的错误带有系统原因时，拆成给用户看的一句和可复制的详情 */
async function invoke<T>(...request: Parameters<typeof call>): Promise<T> {
  try {
    return await call<T>(...request)
  } catch (error) {
    throw typeof error === 'string' && error.includes('\n') ? new ShellError(error) : error
  }
}

export const readClipboard = (includeHtml = false) =>
  invoke<{ text: string; html?: string }>('read_clipboard', { includeHtml })
export const writeClipboard = (text: string, html?: string) =>
  invoke<void>('write_clipboard', { text, html: html ?? null })

// 同一窗口的写入、清除和读取按调用顺序完成，旧写入不会在清除之后重新出现。
let recoveryWrites: Promise<unknown> = Promise.resolve()
function queueRecovery(operation: () => Promise<void>) {
  const next = recoveryWrites.then(operation)
  recoveryWrites = next.catch(() => {}) // 错误仍由本次调用者提示，后续保存可以重试。
  return next
}
const recoveryFiles = new Map<string, Map<File, RecoveryAsset>>()
const recoveryMediaPath = (root: string, path: string) => invoke<string>('edit_recovery_media', { root, path })

export async function listEditRecoveries(onInvalid?: () => void): Promise<NoteRecovery[]> {
  await recoveryWrites
  const records: NoteRecovery[] = []
  let invalid = false
  for (const text of await invoke<string[]>('edit_recovery_list')) {
    try {
      records.push(NoteRecoverySchema.parse(JSON.parse(text)))
    } catch {
      // 旧版或不完整的记录留在原处，不阻挡其他笔记恢复。
      invalid = true
    }
  }
  if (invalid) {
    if (!onInvalid && !records.length) throw new Error('笔记恢复副本无法读取，原文件已保留。')
    onInvalid?.()
  }
  return records
}

export const saveEditRecovery = (recovery: NoteRecovery, media?: RecoveryMedia) =>
  queueRecovery(async () => {
    const { root, path } = recovery
    const key = JSON.stringify([root, path])
    if (!media || (!media.attachments.length && !media.frames.length && !media.inlineImages?.length)) {
      await invoke<void>('edit_recovery_write', { root, path, json: JSON.stringify(recovery) })
      recoveryFiles.delete(key)
      return
    }
    const folder = await recoveryMediaPath(root, path)
    const priorFiles = recoveryFiles.get(key)
    const nextFiles = new Map<File, RecoveryAsset>()
    const written: string[] = []
    async function keep(file: File) {
      const prior = nextFiles.get(file) ?? priorFiles?.get(file)
      const asset = prior ?? {
        path: await writeAttachment(folder, '编辑', crypto.randomUUID(), file),
        name: file.name,
        type: file.type,
      }
      if (!prior) written.push(asset.path)
      nextFiles.set(file, asset)
      return asset
    }
    try {
      const pendingAttachments = []
      for (const file of media.attachments) pendingAttachments.push(await keep(file))
      const frames = []
      for (const { file, ...frame } of media.frames) frames.push({ ...frame, asset: await keep(file) })
      const inlineImages = []
      for (const { src, file, frame } of media.inlineImages ?? [])
        inlineImages.push({ src, frame, asset: await keep(file) })
      await invoke<void>('edit_recovery_write', {
        root,
        path,
        json: JSON.stringify({ ...recovery, pendingAttachments, frames, inlineImages }),
      })
      recoveryFiles.set(key, nextFiles)
    } catch (error) {
      await Promise.allSettled(written.map((file) => removeAttachment(folder, file)))
      throw error
    }
  })

export async function readEditRecoveryMedia(record: NoteRecovery, signal?: AbortSignal): Promise<RecoveryMedia> {
  await recoveryWrites
  const media: RecoveryMedia = { attachments: [], frames: [] }
  if (!record.pendingAttachments?.length && !record.frames?.length && !record.inlineImages?.length) return media
  const folder = await recoveryMediaPath(record.root, record.path)
  const files = new Map<File, RecoveryAsset>()
  const byPath = new Map<string, File>()
  async function read(asset: RecoveryAsset) {
    const cached = byPath.get(asset.path)
    if (cached) return cached
    try {
      const data = await readVideoAttachment(folder, asset.path, signal)
      const file = new File([data], asset.name, { type: asset.type })
      files.set(file, asset)
      byPath.set(asset.path, file)
      return file
    } catch {
      throw new Error(`无法恢复「${asset.name}」。你的恢复副本仍保留。`)
    }
  }
  for (const asset of record.pendingAttachments ?? []) media.attachments.push(await read(asset))
  for (const { asset, ...frame } of record.frames ?? []) media.frames.push({ ...frame, file: await read(asset) })
  if (record.inlineImages?.length) {
    media.inlineImages = []
    for (const { src, asset, frame } of record.inlineImages)
      media.inlineImages.push({ src, frame, file: await read(asset) })
  }
  recoveryFiles.set(JSON.stringify([record.root, record.path]), files)
  return media
}

export const clearEditRecovery = (root: string, path: string) =>
  queueRecovery(async () => {
    await invoke<void>('edit_recovery_write', { root, path, json: null })
    recoveryFiles.delete(JSON.stringify([root, path]))
  })

/** 首次引导走到哪了。密钥不记，只记位置和已选的文件夹 */
export interface OnboardingProgress {
  step: number
  locationKind: 'folder' | 'obsidian'
  folder: string
  vault: string
  subfolder: string
}
export interface OnboardingState {
  finished: boolean
  celebrated: boolean
  progress?: OnboardingProgress | null
}
export const loadOnboarding = () => invoke<OnboardingState>('load_onboarding')
export const saveOnboarding = (state: OnboardingState) => invoke<void>('save_onboarding', { state })
export const defaultCollectionFolder = (create = false) => invoke<string>('default_collection_folder', { create })

/** recovered：设置文件坏了，已换成上次可用的一份；restored：设置文件不见了，已用上次可用的一份补回；damaged：没有可用的备份 */
export type LoadedConfig = { json: string | null; status: 'ok' | 'recovered' | 'restored' | 'damaged' }
export const loadConfigJson = () => invoke<LoadedConfig>('load_config')
export const resetConfig = () => invoke<void>('reset_config')
export const openDataFolder = (logs = false) => invoke<void>('open_data_folder', { logs })
export const writeLog = (day: string, text: string) => invoke<void>('write_log', { day, text })
/** 试一次新建、修改和删除，确认这个位置存得了笔记 */
export const canSaveIn = (root: string) => invoke<boolean>('check_collection_folder', { root })
/** 放回上次领域改名中断时留下的笔记，返回放回了几篇 */
export const restoreRenamedNotes = (root: string) => invoke<number>('restore_renamed_notes', { root })
export const readInterfaceFont = (id: string) => invoke<ArrayBuffer>('read_interface_font', { id })
export const storeInterfaceFont = (bytes: Uint8Array) => invoke<string>('store_interface_font', bytes)
export const listSystemFonts = () => invoke<[string, ...string[]][]>('list_system_fonts')
export const renameDomain = (root: string | null, old: string, name: string, config: Config) =>
  invoke<string[]>('rename_domain', { root, old, new: name, json: JSON.stringify(config, null, 2) })
export const saveConfig = (c: Config) => invoke<void>('save_config', { json: JSON.stringify(c, null, 2) })
export const dirExists = (path: string) => invoke<boolean>('dir_exists', { path })
/** 身份只随本次打开的笔记保留，移回时核对，防止同名目录已被替换。 */
type MovedAttachments = { kind: 'moved'; folder: string; identity: string }
export type AttachmentsHome = { kind: 'ok' | 'missing' | 'uncertain' } | MovedAttachments
export const locateAttachments = (root: string) => invoke<AttachmentsHome>('locate_attachments', { root })
export const restoreAttachments = (root: string, { folder, identity }: MovedAttachments) =>
  invoke<void>('restore_attachments', { root, folder, identity })
/** 新笔记归入“其他”时放进“其他”文件夹，缺了由外壳新建；已在库根目录的旧笔记原地保存。空目的地表示根目录。 */
export async function noteDestination(_root: string, domain: string, staysAtRoot = false): Promise<string> {
  return staysAtRoot && domain === '其他' ? '' : domain
}
export async function inspectCollection(config: Config): Promise<{ config: Config; hasNotes: boolean }> {
  const info = await invoke<{ domains: string[]; hasNotes: boolean }>('inspect_collection', {
    root: notesRoot(config),
  })
  return { config: inspectCollectionDomains(config, info.domains), hasNotes: info.hasNotes }
}
export const watchCollection = (root: string) => invoke<void>('watch_collection', { root })
type CollectionChange = 'directories' | 'notes' | 'originals'
export const onCollectionChanged = (handle: (root: string, change: CollectionChange) => void) =>
  listen<[string, CollectionChange]>('collection-changed', ({ payload }) => handle(...payload))
export const onMenuHistory = (handle: (action: HistoryAction) => void) =>
  listen<HistoryAction>('menu-history', ({ payload }) => handle(payload))
export const onMenuPastePlain = (handle: () => void) => listen('menu-paste-plain', () => handle())
export const onMenuSelectAll = (handle: () => void) => listen('menu-select-all', () => handle())

/** 准备要导入的笔记：拆出属性和正文，正文原样保留（不读外部本地图片） */
export async function prepareImportNote(name: string, text: string, keepHeading = false) {
  const note = await parseNoteSnapshot(name, text)
  const { title, body } = takeLeadingTitle(note.content, keepHeading)
  return {
    body,
    source: note.source,
    author: note.author,
    facts: {
      title: title || (note.title !== note.stem ? note.title : ''),
      tags: note.tags,
      keywords: note.keywords,
      ...(note.collectionThought ? { collectionThought: note.collectionThought } : {}),
    },
  }
}

export async function pickFolder(defaultPath?: string): Promise<string | null> {
  const r = await open({
    directory: true,
    multiple: false,
    defaultPath: defaultPath || undefined,
    title: '选择收藏库文件夹',
  })
  return typeof r === 'string' ? r : null
}

// POST 失败时无法判断服务是否已受理。桌面端直接走支持跨域的原生通道，浏览器预览用 WebView，均只发一次。
export const httpFetch: Fetch = (url, init) => {
  if (!isTauri()) return window.fetch(url, init)
  return init?.body instanceof FormData || init?.body instanceof Blob
    ? uploadAudio(url, init)
    : tauriFetch(url, { ...init, maxRedirections: 0 })
}

/** HTTP 插件会把正文转成一长串数字再传给后台，十分钟的声音要多占一两 GB 内存，所以带文件的请求直接传字节 */
async function uploadAudio(url: string, init: RequestInit): Promise<Response> {
  const { signal } = init
  // 由 Request 生成表单的分隔标记，正文和 Content-Type 才对得上
  const request = new Request(url, { method: 'POST', headers: init.headers, body: init.body })
  const body = new Uint8Array(await request.arrayBuffer())
  signal?.throwIfAborted()
  const upload = new Resource(await invoke<number>('open_upload', { url, headers: [...request.headers] }))
  const close = () => void upload.close().catch(() => {}) // 已经结束的请求可能先被清掉，不影响结果
  if (signal?.aborted) {
    // 登记期间已经取消，不会再收到取消通知
    close()
    signal.throwIfAborted()
  }
  signal?.addEventListener('abort', close, { once: true })
  try {
    const reply = await invoke<{ status: number; contentType: string | null; body: string }>('send_upload', body, {
      headers: { upload: String(upload.rid) },
    })
    return new Response(reply.body || null, {
      status: reply.status,
      headers: reply.contentType ? { 'Content-Type': reply.contentType } : {},
    })
  } finally {
    signal?.removeEventListener('abort', close)
    if (!signal?.aborted) close()
  }
}

export type { DownloadEvent }
type Transfer = { event: 'Pending'; rid: number } | { event: 'Chunk'; size: number; total: number | null }

/** 下载任务和校验完成的安装包分别持有资源，取消只影响本轮下载。 */
export async function checkAppUpdate(options: { timeout: number }) {
  const release = await check(options)
  if (!release) return null
  let downloaded: Resource | undefined
  return {
    version: release.version,
    body: release.body,
    rawJson: release.rawJson,
    async download(onEvent: (event: DownloadEvent) => void, { signal }: { signal: AbortSignal }) {
      signal.throwIfAborted()
      let task: Resource | undefined
      let started = false
      let finished = false
      const cancel = () => void task?.close().catch(() => {}) // 下载刚完成时，后台可能已释放任务。
      const progress = new Channel<Transfer>((event) => {
        if (finished) return
        if (event.event === 'Pending') {
          task = new Resource(event.rid)
          if (signal.aborted) cancel()
          return
        }
        if (signal.aborted) return
        if (!started) onEvent({ event: 'Started', data: { contentLength: event.total ?? undefined } })
        started = true
        onEvent({ event: 'Progress', data: { chunkLength: event.size } })
      })
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const result = new Resource(await invoke<number>('download_update', { rid: release.rid, progress }))
        if (signal.aborted) {
          await result.close()
          return
        }
        downloaded = result
      } finally {
        finished = true
        signal.removeEventListener('abort', cancel)
      }
    },
    async install() {
      if (!downloaded) throw new Error('尚未下载更新。')
      await invoke('install_update', { rid: downloaded.rid })
      downloaded = undefined
    },
    async close() {
      try {
        await downloaded?.close()
      } finally {
        await release.close()
      }
    },
  }
}

export const verifyUpdatePolicy = (payload: string, signature: string) =>
  invoke<boolean>('verify_update_policy', { payload, signature })

export const ensurePrompts = (defaults: Record<string, string>) =>
  invoke<Record<string, string>>('ensure_prompts', { defaults })
export const listVaultTags = (vault: string) => invoke<string[]>('list_vault_tags', { vault })
export const openNote = (vault: string, relPath: string, inObsidian: boolean) =>
  invoke<void>('open_note', { vault, relPath, inObsidian })
export const revealNoteFile = (vault: string, relPath: string) => invoke<void>('reveal_note_file', { vault, relPath })
/** 用系统浏览器打开网页（外壳只放行 https 地址） */
export const openLink = (url: string) => invoke<void>('open_link', { url })
/** 软件版本号，以 tauri.conf.json 为准 */
export const appVersion = () => getVersion()
export const listObsidianVaults = () => invoke<{ name: string; path: string }[]>('list_obsidian_vaults')
// 收藏库页（F21）
export const collectionFacts = async (root: string) =>
  CollectionFactsSchema.parse(await invoke<unknown>('collection_facts', { root }))
export async function listNotes(root: string, previous: LibraryNote[] = []) {
  const known: Record<string, [string, number]> = {}
  previous.forEach((note, index) => {
    if (note.version) known[note.path] = [note.version, index]
  })
  return parseNoteList(await invoke<unknown>('list_notes', { root, known: previous.length ? known : null }), previous)
}
export const originalVersions = (root: string, paths: string[]) =>
  invoke<(string | null)[]>('original_versions', { root, paths })
export const readCover = async (root: string, relPath: string) =>
  new Blob([await invoke<ArrayBuffer>('read_cover', { root, relPath })], { type: imageMimeType(relPath) })
// 回听数据最多读一个分块，避免外部笔记指向大文件时整份载入。
export const readReplay = async (root: string, relPath: string) =>
  new TextDecoder().decode(await invoke<ArrayBuffer>('read_cover', { root, relPath, offset: 0 }))
export const readNotePicture = async (root: string, notePath: string, relPath: string, wiki = false) =>
  new Blob([await invoke<ArrayBuffer>('read_cover', { root, notePath, relPath, wiki })], {
    type: imageMimeType(relPath),
  })
// 笔记查看和编辑（F22）：保存时领域或文件名变了，外壳会把文件挪过去；删除放进回收站，返回一起删掉的图片数
export const readNote = async (root: string, relPath: string) =>
  parseNoteFile(await invoke<unknown>('read_note', { root, relPath }))
export const parseNoteSnapshot = async (rel: string, text: string) =>
  parseNoteFile(await invoke<unknown>('parse_note_snapshot', { rel, text }))
export const findMovedNote = (root: string, previous: string, fileId: string) =>
  invoke<string | null>('find_moved_note', { root, previous, fileId })
export const saveNote = (
  root: string,
  relPath: string,
  domain: string,
  stem: string,
  content: string,
  expected: string,
  fileId?: string | null,
) =>
  invoke<string | { path: string; notice: string }>('save_note', {
    root,
    relPath,
    domain,
    stem,
    content,
    expected,
    fileId: fileId ?? null,
  })
/** 把保存后不再用到的旧附件移入回收站；笔记还开着时不清理，撤销还能找回图片 */
export const cleanReplacedAttachments = () => invoke<void>('clean_replaced_attachments')
export type DeletedNote = { images: string[]; recycleIds: string[] | null }
/** 撤销时核对这次删除的回收站项与原位置。 */
export const deleteNote = (root: string, relPath: string, expected: string, fileId?: string | null) =>
  invoke<DeletedNote>('delete_note', { root, relPath, expected, fileId: fileId ?? null })
/** 撤销删除：把刚放进回收站的笔记和图片还原到原位置 */
export const restoreNote = (root: string, relPath: string, images: string[], recycleIds: string[]) =>
  invoke<void>('restore_note', { root, relPath, images, recycleIds })
// 删除领域：文件夹和里面的笔记整个放进回收站（作者定：删领域就是彻底删文件夹，先问清楚有多少篇笔记）
export type DomainContents = { notes: number; otherFiles: number; revision: string }
export const countDomainNotes = (root: string, domain: string) =>
  invoke<DomainContents>('count_domain_notes', { root, domain })
export const deleteDomain = (root: string, domain: string, revision: string) =>
  invoke<DeletedNote & { notes: number; existed: boolean }>('delete_domain', { root, domain, revision })
export const restoreDomain = (root: string, domain: string, images: string[], recycleIds: string[]) =>
  invoke<void>('restore_domain', { root, domain, images, recycleIds })
export const listSubfolders = (vault: string) => invoke<string[]>('list_subfolders', { vault })
export const ensureSubfolder = (vault: string, sub: string) => invoke<void>('ensure_subfolder', { vault, sub })
export const writeNote = (vault: string, domain: string, title: string, content: string) =>
  invoke<string>('write_note', { vault, domain, title, content })
/** 图片写进「收藏库/附件/年-月/」，内容放在请求体里，参数放请求头（见 attachments.rs 的 write_attachment） */
const ATTACHMENT_CHUNK = 4 * 1024 ** 2

/** 逐块送到系统转换器。转换后的声音也分块接收，避免整段 WAV 的进程间复制。 */
export async function readMovieAudio(file: File, signal: AbortSignal): Promise<Blob> {
  const audioformat = /\.(mp3|wav)$/i.exec(file.name)?.[1].toLowerCase() ?? 'mov'
  const upload = crypto.randomUUID().replaceAll('-', '')
  try {
    for (let offset = 0; offset < file.size; offset += ATTACHMENT_CHUNK) {
      signal.throwIfAborted()
      const bytes = new Uint8Array(await file.slice(offset, offset + ATTACHMENT_CHUNK).arrayBuffer())
      signal.throwIfAborted()
      await invoke('stage_movie_chunk', bytes, { headers: { upload, offset: String(offset), audioformat } })
    }
    signal.throwIfAborted()
    const cancel = () => void invoke('discard_movie_audio', { upload }).catch(() => {})
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await invoke('finish_movie_audio', { upload })
      signal.throwIfAborted()
      const parts: Blob[] = []
      for (;;) {
        const bytes = await invoke<ArrayBuffer>('read_movie_audio', { upload })
        signal.throwIfAborted()
        parts.push(new Blob([bytes]))
        if (bytes.byteLength < ATTACHMENT_CHUNK) return new Blob(parts)
      }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  } finally {
    await invoke('discard_movie_audio', { upload }).catch(() => {})
  }
}

export async function readVideoAttachment(root: string, relPath: string, signal?: AbortSignal): Promise<Blob> {
  const parts: ArrayBuffer[] = []
  for (let offset = 0; ; offset += ATTACHMENT_CHUNK) {
    signal?.throwIfAborted()
    const bytes = await invoke<ArrayBuffer>('read_cover', { root, relPath, offset })
    parts.push(bytes)
    if (bytes.byteLength < ATTACHMENT_CHUNK) break
  }
  const ext = relPath.split('.').at(-1)?.toLowerCase() ?? ''
  const types: Record<string, string> = {
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    wav: 'audio/wav',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    m4v: 'video/mp4',
  }
  return new Blob(parts, { type: types[ext] ?? '' })
}

export async function writeAttachment(vault: string, month: string, name: string, data: Blob): Promise<string> {
  const headers = { vault: encodeURIComponent(vault), month: encodeURIComponent(month), name: encodeURIComponent(name) }
  if (data.size <= ATTACHMENT_CHUNK) {
    return invoke('write_attachment', new Uint8Array(await data.arrayBuffer()), { headers })
  }

  const upload = crypto.randomUUID().replaceAll('-', '')
  try {
    for (let offset = 0; offset < data.size; offset += ATTACHMENT_CHUNK) {
      const end = Math.min(offset + ATTACHMENT_CHUNK, data.size)
      const last = end === data.size
      const path = await invoke<string>(
        'write_attachment',
        new Uint8Array(await data.slice(offset, end).arrayBuffer()),
        {
          headers: { ...headers, upload, offset: String(offset), last: last ? '1' : '0' },
        },
      )
      if (last) return path
    }
    throw new Error('附件写入未完成。')
  } catch (error) {
    await removeAttachment(vault, `附件/${month}/.${upload}.part`).catch(() => {})
    throw error
  }
}
export const cleanupAttachmentParts = (root: string) => invoke<void>('cleanup_attachment_parts', { root })
export const removeAttachment = (vault: string, relPath: string) =>
  invoke<void>('remove_attachment', { vault, relPath })

// 草稿（F10）：draft.json 和图片原文件，见 core/draft.ts
let draftGeneration = 0
let draftIo: Promise<unknown> = Promise.resolve()
function queueDraftIo(operation: () => Promise<void>) {
  const next = draftIo.then(operation)
  draftIo = next.catch(() => {})
  return next
}
async function putDraftFile(generation: number, name: string, data: Blob) {
  if (generation !== draftGeneration) return
  const bytes = new Uint8Array(await data.arrayBuffer())
  if (generation === draftGeneration)
    await invoke<void>('draft_write', bytes, { headers: { name: encodeURIComponent(name) } })
}
// 先固定这一刻的内容，再按调用顺序读图和写入。图片写失败时，下次保存一并重试。
const savedAssets = new Set<string>()
let pendingFiles: ReturnType<typeof toDraft>['files'] = []
export async function saveDraft(job: Job, withFiles = false): Promise<void> {
  const generation = draftGeneration
  const { data, files } = toDraft(job)
  const json = new Blob([JSON.stringify(data)])
  return queueDraftIo(async () => {
    if (generation !== draftGeneration) return
    if (withFiles) pendingFiles = files.filter((f) => f.name.startsWith('image-'))
    for (const f of files) {
      if (!f.name.startsWith('media-') || savedAssets.has(f.name)) continue
      await putDraftFile(generation, f.name, f.blob)
      if (generation === draftGeneration) savedAssets.add(f.name)
    }
    for (const f of pendingFiles) await putDraftFile(generation, f.name, f.blob)
    pendingFiles = []
    await putDraftFile(generation, DRAFT_JSON, json)
  })
}
/** 没有草稿时返回 null */
export async function loadDraft(): Promise<{ data: DraftData; files: Record<string, Blob> } | null> {
  const names = await invoke<string[]>('draft_list')
  if (!names.includes(DRAFT_JSON)) return null
  const read = async (name: string) => new Blob([await invoke<ArrayBuffer>('draft_read', { name })])
  const data = JSON.parse(await (await read(DRAFT_JSON)).text()) as DraftData
  const files: Record<string, Blob> = {}
  const required = new Set([
    ...(data.job.images ?? []).map((_, i) => `image-${i}`),
    ...(data.job.media?.frames ?? []).map((f) => f.asset.path),
    ...(data.job.media?.inlineImages ?? []).map((f) => f.asset.path),
  ])
  for (const name of required) {
    if (!names.includes(name)) throw new Error('草稿图片缺失')
    files[name] = await read(name)
    if (!files[name].size) throw new Error('草稿图片为空')
    if (name.startsWith('media-')) savedAssets.add(name)
  }
  return { data, files }
}
export function clearDraft() {
  draftGeneration++
  savedAssets.clear()
  pendingFiles = []
  return queueDraftIo(() => invoke<void>('draft_clear'))
}

// 费用记录（F14）：usage.jsonl，一次调用一行
// 后台任务也会记账。写入成功后只通知当前窗口重读，避免和正在读取的记录重复相加。
const usageEvents = new EventTarget()
export function onUsageRecorded(refresh: () => void) {
  usageEvents.addEventListener('change', refresh)
  return () => usageEvents.removeEventListener('change', refresh)
}
export async function appendUsage(r: UsageRecord) {
  await invoke<void>('usage_append', { line: JSON.stringify(r) })
  usageEvents.dispatchEvent(new Event('change'))
}
export const readUsage = async () => parseUsage(await invoke<string>('usage_read'))

// 自绘标题栏用的窗口操作（窗口没有系统标题栏，见 tauri.conf.json 的 decorations）
/** 软件不在最前面时，Mac 的程序坞图标跳一下，Windows 的任务栏图标闪烁 */
export const requestAttention = async () => getCurrentWindow().requestUserAttention(UserAttentionType.Informational)
export const minimizeWindow = () => getCurrentWindow().minimize()
export const toggleMaximizeWindow = () => getCurrentWindow().toggleMaximize()
export const closeWindow = () => getCurrentWindow().close()
/**
 * 关窗口前问一句（F10、F22）：shouldAsk 返回 true 时拦下关闭，交给 ask 弹确认框。返回取消登记的函数。
 * 只向窗口注册一个监听：Tauri 里每个监听在自己没拦下时都会直接关掉窗口，多个页面各注册一个的话，
 * 前面一个说“不用问”就把后面要问的盖掉了
 */
type CloseGuard = { shouldAsk: () => boolean; ask: () => void; first: boolean }
const closeGuards = new Set<CloseGuard>()
let remainingGuards: CloseGuard[] = []
function askNext() {
  while (remainingGuards.length) {
    const guard = remainingGuards.shift()!
    if (closeGuards.has(guard) && guard.shouldAsk()) {
      guard.ask()
      return true
    }
  }
  return false
}
let closeListener: Promise<unknown> | undefined
export const guardClose = async (shouldAsk: () => boolean, ask: () => void, first = false) => {
  const guard = { shouldAsk, ask, first }
  closeGuards.add(guard)
  closeListener ??= getCurrentWindow().onCloseRequested((e) => {
    remainingGuards = [...closeGuards].sort((a, b) => Number(b.first) - Number(a.first))
    if (askNext()) e.preventDefault()
  })
  await closeListener
  return () => void closeGuards.delete(guard)
}
/** 确认当前页后继续检查其余页面，全部确认后才关闭。 */
export const destroyWindow = async () => {
  if (!askNext()) await invoke<void>('destroy_window')
}
export const restartAfterUpdate = () => invoke<void>('restart_after_update')
