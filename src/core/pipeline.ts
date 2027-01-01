// 一条内容的处理流程。音视频：提取声音 → 转写 → 整理；图片：读取图片 → 看图整理（整理完顺便算出自动裁剪框）。
// 每一步的结果都留在 job 里，重试时从失败的那一步继续，已经付过费的步骤不再重复（方案第 6.2 节）

import {
  isServiceConfigured,
  isDefaultAsr,
  OTHER_DOMAIN_ID,
  type Config,
  type collectionSnapshot,
  type ServiceKind,
} from './config'
import {
  CHUNK_SECONDS,
  SAFE_DECODE_BYTES,
  checkComplete,
  DECODE_FAILED,
  decodeTo16kMono,
  convertedPcm,
  splitChunks,
  findChunkStarts,
  fixedChunkStarts,
  SAMPLE_RATE,
  toWav,
  cleanTranscript,
  hasSpeech,
  hasSound,
  wavSeconds,
  audioWaveform,
  type PlayerWaveform,
  selectedAudio,
  validRange,
  type MediaRange,
} from './audio'
import { transcribeTiming, type Cue } from './transcript'
import { transcribe, chatJson, type Fetch } from './services'
import { AppError, isAppError } from './errors'
import { retryTransient } from './retry'
import {
  CONCURRENCY,
  isCondensed,
  lengthProblem,
  mapPool,
  REFINE_CHUNK,
  REFINE_SINGLE_MAX,
  splitTextChunks,
} from './longText'
import { estimateAsrCost, estimateCost, keyId, type Usage, type UsageRecord } from './cost'
import { autoCrop, MAX_IMAGES, type Pixels, type Rect, type toAiDataUrls } from './image'
import mediaReading from '../prompts/_音视频补充.md?raw'
import postReading from '../prompts/_图文合读.md?raw'
import imageReading from '../prompts/_多图阅读.md?raw'
import refineRetry from '../prompts/_精修重试.md?raw'
import wording from '../prompts/_表述规则.md?raw'
import frameRules from '../prompts/_视频画面.md?raw'
import { frameSeconds, type VideoFrame, type FrameMode } from './videoFrames'
import { verifiedFrameLinks, type FrameLink } from './frameLinks'
import visualFrames from '../prompts/_视频视觉收藏.md?raw'
import visualSpeech from '../prompts/_视频口播.md?raw'
import { usesDefaultPrompt } from './defaultPrompts'
import type { RecoveryMedia } from './noteRecovery'
import { modelText, withoutLocalLinks, mergeLabels, type ImportedFacts } from './importNote'
import { protectExamples, redactLocalPaths, type PathVersion } from './modelPrivacy'
import { EXCERPT_LIMIT, importExcerpt, mergeEvidence } from './importExcerpt'
import {
  buildImageExtractionBody,
  extractionResult,
  buildMetaPrompt,
  buildSystemPrompt,
  withScopedSummary,
  upgradedChunkPrompt,
  joinParagraphs,
  parseMetaResult,
  splitSentences,
  buildUserMessage,
  parseAiResult,
  previewText,
  titleFromText,
  type Mode,
  MEDIA_SOURCE,
  type NoteDraft,
  type NoteMeta,
  type NoteImage,
  type NoteMode,
  type Prompts,
  type SourceType,
} from './note'

/** 文字「提取内容」补信息时的字数上限，导入笔记单独按章节取材。 */
const META_MAX_CHARS = 6000

export type StepId = 'extract' | 'transcribe' | 'read' | 'organize'
export const STEP_LABELS: Record<StepId, string> = {
  extract: '提取声音',
  transcribe: '转写',
  read: '读取图片',
  organize: '整理',
}

export interface StepState {
  id: StepId
  status: 'pending' | 'running' | 'done' | 'failed'
  startedAt?: number
  endedAt?: number
  note?: string // 比如“第 2/3 段”
}

/** 一张图片：原文件、发给看图服务的压缩版、自动裁剪框和用户调整后的裁剪框（null 表示不裁） */
export interface JobImage {
  file: File
  /** 编辑已有笔记时，对应原图片列表的位置；缺失图片不在加载列表里。 */
  noteImageIndex?: number
  /** 正文显示宽度，不参与裁剪或发给模型。 */
  width?: number
  zoom?: number
  aiUrls?: string[]
  autoCrop?: Rect | null
  crop?: Rect | null
  /** 用户在导入时框选的识别范围，跟随原图移动。 */
  region?: Rect | null
}

/** 已写入的笔记和图片位置。失败项只记原图下标，文件沿用草稿。 */
export interface PartialNote {
  root: string
  path: string
  expected: string
  meta: NoteMeta
  draft: NoteDraft
  slots: (NoteImage | { index: number; crop: Rect | null; width?: number; caption: string; retainOriginal?: boolean })[]
}

export interface Job {
  partial?: PartialNote
  fileName: string
  collection?: ReturnType<typeof collectionSnapshot>
  mediaIdentity?: { size: number; lastModified: number }
  type: SourceType
  mode: NoteMode
  steps: StepState[]
  // 每一步的结果
  wavChunks?: Blob[]
  /** 未启用时缺省，空数组表示尚未取得可用画面。 */
  frameTimes?: number[]
  /** 仅用于确认页核对，不进入笔记正文或属性。 */
  frameLinks?: FrameLink[]
  duration?: number
  mediaRange?: MediaRange
  transcript?: string
  /** 音视频的补充材料。原文对照、转写时间和转写附件始终只用 transcript。 */
  supplement?: string
  /** 收起或切到提取内容时的本地输入，不进入模型或成品。 */
  postDraft?: { text: string; enabled: boolean; name?: string }
  /** 各音频段在完整转写中的起始位置，不重复保存原文。 */
  transcriptOffsets?: number[]
  timing?: Cue[]
  waveform?: PlayerWaveform
  transcribedChunks?: string[]
  /** 录音每段从第几个采样开始。接着转写时要按原来的切点切，不然会漏字或重复 */
  chunkStarts?: number[]
  draft?: NoteDraft
  domainFallback?: boolean
  images?: JobImage[]
  /** 用户填的来源链接（选填），写进笔记的 source */
  source?: string
  /** 粘贴的分享文字原文（F02）：解析出的平台、作者写进笔记，原文一起发给 AI 帮它认专有名词 */
  shareText?: string
  platform?: string
  author?: string
  /** 本次要求（F04），空的就按默认规则 */
  request?: string
  /** 这一条到目前为止的估算花费（元，F14）；有调用不知道价格时 costUnknown */
  cost?: number
  costUnknown?: boolean
  /** 有请求发出后被取消或超时，服务可能照样收费，但没有返回用量，估算里算不进去 */
  costMissed?: boolean
  /** 确认页里改到一半的内容（标题、属性、正文 Markdown），存进草稿，恢复时接着改（F10） */
  edits?: NoteDraft
  draftMedia?: Pick<RecoveryMedia, 'inlineImages' | 'frames'> & { removed: number[] }
  /** 整理时 AI 已经生成的文字（去掉了格式），处理中的预览框一个字一个字显示 */
  preview?: string
  /** 长文分块精修时已经精修好的块（按块号），失败重试时只补没做完的；整理完成后清掉 */
  chunkResults?: Record<number, ChunkResult>
  /**
   * 这些块是怎么切的：每块约多少字，以及各块的实际字数。切法变了，已做好的块就不能再用。
   * halves：装不下又拆开的块，按「第 2/3 段」这样的名字记下已经做好的前几份
   */
  chunkPlan?: { target: number; sizes: number[]; halves?: Record<string, ChunkResult[]>; pathVersion?: PathVersion }
  organizePrompt?: string
  /** 导入笔记（F38）：笔记自带的标题、标签、关键词，AI 只补缺的 */
  imported?: ImportedFacts
}

/** 长文里一段的整理结果；skip 是这一段没有符合要求的内容 */
type ChunkResult = { draft: NoteDraft; domainFallback: boolean } | 'skip'

export const COST_MISSED = '已发出的请求可能产生费用，未计入估算。'

export function newJob(fileName: string, type: SourceType, mode: Mode): Job {
  const ids: StepId[] = ['extract', 'transcribe', 'organize']
  return { fileName, type, mode, steps: ids.map((id) => ({ id, status: 'pending' })) }
}

/** 本次只分析画面。任务里不安排取声或转写，重试时也不会因配置变化而补做。 */
export function newFrameJob(fileName: string, mode: FrameMode): Job {
  return {
    fileName,
    type: '视频',
    mode,
    steps: [{ id: 'organize', status: 'pending' }],
    transcript: '',
    frameTimes: [],
  }
}

export function isFrameJob(job: Job) {
  return job.type === '视频' && job.steps.length === 1 && job.steps[0].id === 'organize'
}

/** MD / TXT（F07）、PDF / Word（F15、F16，type 为“文档”）：放入时已经解出文字，只剩整理一步；文字放在 transcript，确认页的原文对照照常用 */
export function newTextJob(fileName: string, text: string, mode: NoteMode, type: SourceType = '文字'): Job {
  return { fileName, type, mode, steps: [{ id: 'organize', status: 'pending' }], transcript: text }
}

export function newImageJob(files: (File | { file: File; region?: Rect | null })[], mode: Mode): Job {
  const ids: StepId[] = ['read', 'organize']
  const items = files.map((x) => (x instanceof File ? { file: x } : x))
  return {
    fileName: items[0]?.file.name ?? '',
    type: '图片',
    mode,
    steps: ids.map((id) => ({ id, status: 'pending' })),
    images: items.map((i) => ({ file: i.file, region: i.region ?? null })),
  }
}

const VIDEO_SPEECH_INTRO = '以下文字根据视频里的说话内容整理。'

const isVisualVideo = (job: Job) => job.type === '视频' && job.mode === '视觉收藏'

export interface RunContext {
  config: Config
  prompts: Prompts
  existingTags: string[]
  fetch: Fetch
  readFile: () => Promise<ArrayBuffer>
  systemAudio?: { read: () => Promise<ArrayBuffer | Blob>; preferred: boolean }
  /** 录音文件自己标的时长，用来核对声音有没有读完整；读不到时为 undefined */
  audioSeconds?: Promise<number | undefined>
  /** 仅本次主动启用时传入，恢复草稿不能凭时间标记授权上传。 */
  readVideoFrames?: (cancel: AbortSignal, mode: FrameMode, range?: MediaRange) => Promise<VideoFrame[]>
  videoHasPicture?: Promise<boolean>
  /** 图片压缩成发给看图服务的 data URL（可只取一个识别范围）、读出像素：要用 WebView 的画布，由界面注入（见 image.ts） */
  toAiUrls: typeof toAiDataUrls
  readPixels: (b: Blob) => Promise<Pixels>
  cancel: AbortSignal
  onUpdate: () => void
  /** 每调用一次服务记一笔费用（F14），由界面写进 usage.jsonl */
  onUsage?: (r: UsageRecord) => void
  /** 429 重试前的等待；测试里换成不等 */
  sleep?: (ms: number) => Promise<void>
}

export function supportsVideoFrames(type: SourceType | null, mode: NoteMode): mode is FrameMode {
  return type === '视频' && (mode === '要点提炼' || mode === '视觉收藏')
}

function frameReader(job: Job, ctx: RunContext) {
  return supportsVideoFrames(job.type, job.mode) ? ctx.readVideoFrames : undefined
}

// 只有默认转写在没有指定单价时沿用免填价格的规则。
function mayCharge(kind: ServiceKind, config: Config) {
  const asr = config.services.asr
  return kind !== 'asr' || !isDefaultAsr(asr) || asr.price?.perHour !== undefined
}

/** 记一笔费用：加到这一条的花费上，再交给界面存起来 */
async function recordUsage(job: Job, ctx: RunContext, kind: ServiceKind, usage?: Usage, seconds?: number) {
  const s = ctx.config.services[kind]
  const at = new Date()
  const cost = kind === 'asr' ? estimateAsrCost(s.price, seconds) : estimateCost(s.price, usage)
  const chargeable = mayCharge(kind, ctx.config)
  if (cost !== null) job.cost = (job.cost ?? 0) + cost
  else if (chargeable) job.costUnknown = true
  ctx.onUsage?.({
    time: at.toISOString(),
    service: kind,
    model: s.model.trim(),
    keyId: await keyId(s.apiKey),
    // 免费转写也计一次调用，不能让整个月的费用变成未知。
    cost: chargeable ? cost : 0,
    tokens: usage,
    seconds,
    item: job.fileName,
  })
}

/** 调服务：请求太频繁或临时故障时自动等一会儿再试，等的时候在这一步旁边说明 */
function call<T>(
  kind: ServiceKind,
  fn: (fetch: Fetch) => Promise<T>,
  ctx: RunContext,
  job: Job,
  step: StepState,
): Promise<T> {
  const before = step.note
  let waited = false
  return retryTransient(
    async () => {
      let sent = false
      try {
        const r = await fn((url, init) => {
          sent = true
          return ctx.fetch(url, init)
        })
        if (waited) step.note = before
        return r
      } catch (e) {
        const billed = sent && mayCharge(kind, ctx.config)
        // 付费转写已返回损坏的结果，无法确认是否扣费，不能把重试金额当作总价。
        if (billed && kind === 'asr' && isAppError(e, 'bad_response')) {
          await recordUsage(job, ctx, kind)
          job.costMissed = true
        }
        if (billed && (isAppError(e, 'cancelled') || isAppError(e, 'timeout'))) job.costMissed = true
        throw e
      }
    },
    {
      cancel: ctx.cancel,
      sleep: ctx.sleep,
      onWait: (s, code) => {
        waited = true
        step.note = code === 'rate_limit' ? `请求受限，${s} 秒后自动重试。` : '服务繁忙，正在重试'
        ctx.onUpdate()
      },
    },
  )
}

/** 从第一个没完成的步骤开始跑到底；出错时把该步标为失败并抛出 */
export async function runJob(job: Job, ctx: RunContext): Promise<void> {
  // 即使从旧的续做入口误入，也不能把本地收藏的材料发给服务。
  if (job.mode === '本地收藏') return
  if (!validRange(job.mediaRange)) throw new AppError('rejected', '片段时间无效，请重新选择。')
  // 未取得可用画面时使用口播规则。自定义指令仍由用户决定。
  const prompts =
    isVisualVideo(job) && usesDefaultPrompt(ctx.prompts, '视觉收藏')
      ? { ...ctx.prompts, 视觉收藏: visualSpeech }
      : ctx.prompts
  const system =
    job.mode === '导入笔记'
      ? buildMetaPrompt(ctx.prompts, ctx.config.domains, ctx.existingTags, false)
      : buildSystemPrompt(prompts, job.mode, ctx.config.domains, ctx.existingTags)
  // 常用标签会随收藏库内容变化。分段续做只比较整理规则和领域，发给模型的仍是当前标签。
  // 旧草稿保存的是完整指令，首次恢复时也接受完全匹配的旧值。
  const promptKey = job.mode === '原文精修' ? buildSystemPrompt(prompts, job.mode, ctx.config.domains, []) : system
  const saved = job.organizePrompt
  let changed = saved === undefined ? job.chunkResults !== undefined : saved !== promptKey && saved !== system
  if (changed && saved && job.chunkResults && (job.mode === '原文精修' || job.mode === '要点提炼')) {
    const tags = job.mode === '原文精修' ? [] : ctx.existingTags
    changed = !(await upgradedChunkPrompt(saved, prompts, job.mode, ctx.config.domains, tags))
  }
  if (changed) {
    const old = job.steps.find((step) => step.id === 'organize')
    if (old) old.status = 'pending'
    job.chunkResults = job.chunkPlan = undefined
    job.draft = job.edits = job.preview = job.domainFallback = undefined
  }
  job.organizePrompt = promptKey
  if (job.steps.some((s) => s.id === 'organize' && s.status !== 'done')) {
    job.frameTimes = frameReader(job, ctx) ? [] : undefined
    job.frameLinks = undefined
  }
  for (const step of job.steps) {
    if (step.status === 'done') continue
    step.status = 'running'
    step.startedAt = Date.now()
    step.endedAt = undefined
    step.note = undefined
    ctx.onUpdate()
    try {
      await STEPS[step.id](job, ctx, step, system)
      step.status = 'done'
    } catch (e) {
      step.status = 'failed'
      throw e
    } finally {
      step.endedAt = Date.now()
      ctx.onUpdate()
    }
  }
}

export async function decodeAudio(ctx: Pick<RunContext, 'readFile' | 'systemAudio' | 'audioSeconds' | 'cancel'>) {
  const whole = async <T extends { duration: number }>(audio: T) => {
    checkComplete(audio.duration, await ctx.audioSeconds)
    return audio
  }
  const decodeFile = async () => whole(await decodeTo16kMono(await ctx.readFile(), ctx.cancel))
  const system = ctx.systemAudio
  if (!system) return decodeFile()
  const decodeSystem = async () => {
    const data = await system.read()
    return whole(await (data instanceof Blob ? convertedPcm(data) : decodeTo16kMono(data, ctx.cancel)))
  }
  if (system.preferred) {
    try {
      return await decodeSystem()
    } catch {
      if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
      const data = await ctx.readFile()
      // 文件大时，退回的路可能只读出前半段。不知道总时长就无法发现，所以宁可报错。
      if (data.byteLength > SAFE_DECODE_BYTES && ctx.audioSeconds && (await ctx.audioSeconds) === undefined)
        throw new AppError('decode', DECODE_FAILED)
      return whole(await decodeTo16kMono(data, ctx.cancel))
    }
  }
  try {
    return await decodeFile()
  } catch (error) {
    if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
    if (!isAppError(error, 'decode')) throw error
    try {
      return await decodeSystem()
    } catch {
      if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
      throw error
    }
  }
}

const STEPS: Record<StepId, (job: Job, ctx: RunContext, step: StepState, system: string) => Promise<void>> = {
  async extract(job, ctx, step) {
    try {
      const { samples: original, duration } = await decodeAudio(ctx)
      if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
      const samples = selectedAudio(original, job.mediaRange)
      const chunks: Blob[] = []
      let audible = false
      job.chunkStarts = job.transcribedChunks?.length
        ? (job.chunkStarts ?? fixedChunkStarts(samples))
        : await findChunkStarts(samples)
      for (const chunk of splitChunks(samples, job.chunkStarts)) {
        if (chunks.length) await new Promise((resolve) => setTimeout(resolve, 0))
        if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
        if (!audible) audible = await hasSound(chunk, ctx.cancel)
        // 已存入草稿的段不再生成 WAV，占位保留原始段号。
        chunks.push(chunks.length < (job.transcribedChunks?.length ?? 0) ? new Blob() : toWav(chunk))
      }
      if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
      if (!audible) step.note = '音轨静音'
      job.wavChunks = audible ? chunks : []
      job.duration = duration
      if (job.type === '音频' && audible) job.waveform = await audioWaveform(original, ctx.cancel)
    } catch (error) {
      if (
        (!isVisualVideo(job) && !frameReader(job, ctx)) ||
        !isAppError(error, 'decode') ||
        !(await ctx.videoHasPicture)
      )
        throw error
      step.note = '没有可读取的音轨'
      job.wavChunks = []
    }
  },

  async transcribe(job, ctx, step) {
    const chunks = job.wavChunks!
    // 草稿续做或失败重试时，用户可能已经移除密钥。
    if (chunks.length > (job.transcribedChunks?.length ?? 0) && !isServiceConfigured(ctx.config.services.asr))
      throw new AppError('auth', '请先在设置中配置语音转写服务。')
    if (isVisualVideo(job) && !frameReader(job, ctx) && chunks.length && !isServiceConfigured(ctx.config.services.text))
      throw new AppError('auth', '请先在设置中配置文字整理服务。')
    const texts = (job.transcribedChunks ??= [])
    if (!texts.length || !Array.isArray(job.timing)) job.timing = undefined
    let offset = texts.reduce((n, t) => n + t.length + 1, 0)
    for (let i = texts.length; i < chunks.length; i++) {
      if (chunks.length > 1) {
        step.note = `正在转写第 ${i + 1}/${chunks.length} 段`
        ctx.onUpdate()
      }
      const raw = await call(
        'asr',
        (fetch) => transcribe(ctx.config.services.asr, chunks[i], fetch, ctx.cancel),
        ctx,
        job,
        step,
      )
      const part = cleanTranscript(raw.text)
      const seconds = wavSeconds(chunks[i])
      const start = job.chunkStarts?.[i] ?? (i === 0 ? 0 : undefined)
      if (start !== undefined) {
        const cues = transcribeTiming(part, raw, seconds, offset, (job.mediaRange?.start ?? 0) + start / SAMPLE_RATE)
        if (cues.length) job.timing = (job.timing ?? []).concat(cues)
      }
      texts.push(part)
      offset += part.length + 1
      chunks[i] = new Blob()
      await recordUsage(job, ctx, 'asr', undefined, seconds)
    }
    const text = texts.join('\n')
    job.transcript = hasSpeech(text) ? text : ''
    step.note = !chunks.length ? '已跳过' : !job.transcript ? '未识别到语音' : undefined
    if (job.type === '视频' && job.transcript && texts.length > 1) {
      let offset = 0
      job.transcriptOffsets = texts.map((part) => {
        const start = offset
        offset += part.length + 1
        return start
      })
    }
    job.transcribedChunks = undefined
    job.wavChunks = undefined // 音频用完就丢掉，不长期保存（方案第 10.5 节）
  },

  async read(job, ctx) {
    const images = job.images!
    // 每张原图至少占一个名额。视觉收藏需要完整构图，自定义指令可能依赖一图一项。
    const split =
      job.mode !== '视觉收藏' &&
      job.mode !== '导入笔记' &&
      job.mode !== '本地收藏' &&
      usesDefaultPrompt(ctx.prompts, job.mode)
    let spare = split ? MAX_IMAGES - images.length : 0
    for (const img of images) {
      if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
      img.aiUrls ??= await ctx.toAiUrls(img.file, img.region ?? null, spare + 1, ctx.cancel)
      spare -= img.aiUrls.length - 1
    }
  },

  async organize(job, ctx, step, system) {
    if (job.mode === '本地收藏') return
    const images = job.images
    const reader = frameReader(job, ctx)
    if (isFrameJob(job) && !reader) throw new AppError('rejected', '请返回重新选择视频画面。')
    const supplement = mediaSupplement(job)
    if (!images && job.mode !== '导入笔记' && job.mode !== '提取内容') {
      const problem = lengthProblem(job.mode, (job.transcript?.length ?? 0) + supplement.length)
      if (problem) throw new AppError('too_long', problem)
    }
    let frames: VideoFrame[] = []
    if (reader && supportsVideoFrames(job.type, job.mode)) {
      if (!isServiceConfigured(ctx.config.services.vision)) throw new AppError('auth', '请先在设置中配置看图理解服务。')
      step.note = '正在选取关键画面'
      ctx.onUpdate()
      try {
        const range = job.mediaRange
        frames = await reader(ctx.cancel, job.mode, range)
        if (range) frames = frames.filter((frame) => frame.time >= range.start && frame.time < range.end)
      } finally {
        step.note = undefined
      }
      if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
      job.frameTimes = frames.map((f) => f.time)
      step.note = frames.length ? `已选取 ${frames.length} 张画面` : '未选到可用画面'
      ctx.onUpdate()
      if (frames.length) {
        const framePrompts =
          isVisualVideo(job) && usesDefaultPrompt(ctx.prompts, '视觉收藏')
            ? { ...ctx.prompts, 视觉收藏: visualFrames }
            : ctx.prompts
        system = buildSystemPrompt(framePrompts, job.mode, ctx.config.domains, ctx.existingTags) + frameRules
      }
    }
    if (!frames.length && isFrameJob(job) && !isVisualVideo(job))
      throw new AppError('no_speech', '未选到可用画面。可返回选择「视觉收藏」，手动截取画面。')
    if (
      !frames.length &&
      (job.type === '视频' || job.type === '音频') &&
      !isVisualVideo(job) &&
      !hasSpeech(job.transcript ?? '')
    )
      throw new AppError(
        'no_speech',
        reader
          ? '未识别到语音，也未选到可用画面。可返回选择「视觉收藏」，手动截取画面。'
          : job.type === '视频'
            ? '未识别到语音。如需收藏视频画面，请返回选择「视觉收藏」。'
            : '未识别到语音。',
      )
    if (isVisualVideo(job) && !frames.length) {
      if (job.transcript === '') {
        job.draft = {
          title: titleFromText(supplement, job.fileName),
          domainId: OTHER_DOMAIN_ID,
          tags: [],
          keywords: [],
          summary: '',
          body: supplement ? supplementSection(supplement) : '',
          image_captions: [],
        }
        return
      }
      if (!reader && !isServiceConfigured(ctx.config.services.text))
        throw new AppError('auth', '请先在设置中配置文字整理服务。')
    }
    // 文字和音视频的提取内容、以及导入笔记：正文用原文，AI 只补标题、领域、标签等（音视频另给分段位置），不改一个字
    if ((job.mode === '提取内容' || job.mode === '导入笔记') && !images) {
      const text = job.mode === '导入笔记' ? (job.transcript ?? '') : (job.transcript ?? '').trim()
      if (!text.trim()) throw new AppError('no_text', '没有可提取的文字。')
      const problem = lengthProblem(job.mode === '导入笔记' ? '提取内容' : job.mode, text.length)
      if (problem) throw new AppError('too_long', problem)
      job.draft = originalDraft(text, titleFromText(text, job.fileName))
      // 没配文字整理服务时照旧只用原文，不因此失败
      if (isServiceConfigured(ctx.config.services.text)) await fillMeta(job, ctx, step, text)
      keepImported(job)
      if (job.mode === '提取内容') job.draft!.summary = '' // 提取内容不写摘要（确认页也不显示）
      return
    }
    const mode: Mode = job.mode === '导入笔记' ? '提取内容' : job.mode
    if (
      images &&
      images.length > 1 &&
      (mode === '原文精修' || mode === '要点提炼') &&
      usesDefaultPrompt(ctx.prompts, mode)
    ) {
      system += '\n\n' + imageReading.trim()
    }
    // 逐图提取时不发送帖子正文，也不把它计入可识别的图片文字。
    const post = images && mode !== '提取内容' ? job.transcript?.trim() : undefined
    if (post) {
      const problem = lengthProblem(mode, post.length)
      if (problem) throw new AppError('too_long', problem)
      if (usesDefaultPrompt(ctx.prompts, mode)) system += '\n\n' + postReading.trim()
    }
    if (supplement) system += '\n\n' + mediaReading.trim()
    const sliced = images?.some(isSliced)
    if (images && sliced) {
      system += `\n\n共 ${images.length} 张原图。同一张图的各段从上到下连续，接好断句，交界处重叠的文字只保留一次。所有图片相关的数组按原图返回，每张一项，不按段计数。`
    }
    const kind = images || reader ? 'vision' : 'text'
    const extra = modelExtras(job)
    const onText = (soFar: string) => {
      job.preview = previewText(soFar)
      ctx.onUpdate()
    }
    // 只按转写长度分段精修，补充文字由程序在文末保留一次。
    const byText = !images && !frames.length && !isVisualVideo(job) && (mode === '原文精修' || mode === '要点提炼')
    // 上次因为输出被截断改成了分块，重试时接着做，不再整段发一次
    const target = job.chunkPlan?.target
    if (byText && (target || (mode === '原文精修' && job.transcript!.length > REFINE_SINGLE_MAX)))
      return organizeInChunks(job, ctx, step, kind, system, extra, onText, target ?? REFINE_CHUNK)
    if (
      byText &&
      job.type === '文字' &&
      !job.request?.trim() &&
      usesDefaultPrompt(ctx.prompts, mode) &&
      usesDefaultPrompt(ctx.prompts, '_通用')
    )
      system = withScopedSummary(system)
    const reference = modelText(supplement)
    const examples = byText ? protectExamples(withoutLocalLinks(job.transcript!)) : undefined
    const user = frames.length
      ? [
          { type: 'text', text: buildUserMessage('视频', withSupplement(videoSpeech(job), reference), extra) },
          ...frames.flatMap((f, index) => [
            { type: 'text', text: `视频截图 ${index + 1}，时间 ${frameSeconds(f.time)} 秒` },
            { type: 'image_url', image_url: { url: f.url } },
          ]),
        ]
      : images
        ? imageMessage(images, extra, post)
        : buildUserMessage(
            sourceDesc(job),
            withSupplement(examples?.material ?? modelText(job.transcript!), reference),
            extra,
          )
    // 返回格式不对时自动重试 1 次（方案第 8 节）
    for (let attempt = 0; ; attempt++) {
      try {
        const parsed = await askOnce(job, ctx, step, kind, system, user, onText)
        // 部分模型会为每个分段返回图注，数量不符时不猜测归属。
        if (images && sliced && parsed.draft.image_captions.length !== images.length) parsed.draft.image_captions = []
        if (images && job.mode === '提取内容') {
          const imageTexts = parsed.draft.image_texts ?? []
          const body = imageTexts.length ? buildImageExtractionBody(imageTexts) : parsed.draft.body
          // 提取内容采用用户选区作为初始裁剪。
          for (const img of images) {
            img.autoCrop = null
            img.crop = img.region ?? null
          }
          job.draft = { ...parsed.draft, summary: '', body, image_texts: imageTexts }
          job.domainFallback = parsed.domainFallback
          return
        }
        if (
          mode === '要点提炼' &&
          !job.request?.trim() &&
          usesDefaultPrompt(ctx.prompts, '要点提炼') &&
          usesDefaultPrompt(ctx.prompts, '_通用')
        ) {
          parsed.draft.body = normalizeOutline(parsed.draft)
        }
        if (isVisualVideo(job) && !frames.length) {
          const intro = supplement ? '以下文字根据视频里的说话内容和补充文字整理。' : VIDEO_SPEECH_INTRO
          parsed.draft.body = `> ${intro}\n\n${parsed.draft.body}`
        }
        if (examples) parsed.draft = examples.restoreDraft(parsed.draft)
        if (mode === '原文精修' && supplement) parsed.draft.body += '\n\n' + supplementSection(supplement)
        job.draft = parsed.draft
        if (frames.length && job.frameTimes && parsed.frameLinks.length) {
          job.frameLinks = verifiedFrameLinks(parsed.frameLinks, job.frameTimes)
        }
        job.domainFallback = parsed.domainFallback
        if (images) await cropAll(images, parsed.imageRegions, ctx)
        return
      } catch (e) {
        if (byText && isAppError(e, 'truncated') && job.transcript!.length >= SPLIT_MIN)
          return organizeInChunks(job, ctx, step, kind, system, extra, onText, Math.ceil(job.transcript!.length / 2))
        if (reader || !isAppError(e, 'format') || attempt >= 1) throw e
      }
    }
  },
}

const originalDraft = (body: string, title: string): NoteDraft => ({
  title,
  domainId: OTHER_DOMAIN_ID,
  tags: [],
  keywords: [],
  summary: '',
  body,
  image_captions: [],
  image_texts: [],
})

/** 笔记自带的标题、标签、关键词优先，AI 的只作补充 */
function keepImported({ imported, draft }: Job) {
  if (!imported || !draft) return
  if (imported.title) draft.title = imported.title
  if (imported.collectionThought) draft.collectionThought = imported.collectionThought
  draft.tags = mergeLabels(imported.tags, draft.tags, 8)
  draft.keywords = mergeLabels(imported.keywords, draft.keywords, 12)
}

/** 本地收藏直接生成可编辑的草稿。没有识别选区、压缩或待执行的 AI 步骤。 */
export function localCollection(input: {
  fileName: string
  type: SourceType
  text: string
  pictures?: File[]
  imported?: ImportedFacts
}): Job {
  const { fileName, type, text, pictures, imported } = input
  const stem = fileName.replace(/\.[^.]+$/, '')
  const title = stem !== fileName && stem ? stem : titleFromText(text, fileName)
  const job: Job = {
    fileName,
    type,
    mode: '本地收藏',
    steps: [],
    images: pictures?.map((file) => ({ file })),
    imported,
    draft: originalDraft(text, title),
  }
  keepImported(job)
  return job
}

/** 导入笔记和提取内容的正文就是原文，AI 只补标题、标签这些。AI 失败时可以先存原文 */
export function canUseOriginal(job: Job): boolean {
  const text = job.transcript?.trim() ?? ''
  return (
    !job.images &&
    (job.mode === '导入笔记' || job.mode === '提取内容') &&
    !!text &&
    !lengthProblem('提取内容', text.length) &&
    job.steps.every((s) => s.id === 'organize' || s.status === 'done')
  )
}

/** 不用 AI，直接把原文做成草稿：标题用文件名（粘贴的文字没有文件名，用第一行），领域为「其他」 */
export function useOriginal(job: Job) {
  const text = job.mode === '导入笔记' ? job.transcript! : job.transcript!.trim()
  const stem = job.fileName.replace(/\.[^.]+$/, '')
  job.draft = originalDraft(text, stem !== job.fileName ? stem : titleFromText(text, job.fileName))
  keepImported(job)
  job.domainFallback = undefined
  for (const step of job.steps) step.status = 'done'
}

export function mediaSupplement(job: Job) {
  return (job.type === '视频' || job.type === '音频') && job.mode !== '提取内容' && job.mode !== '导入笔记'
    ? (job.supplement?.trim() ?? '')
    : ''
}

/** 只看本次整理实际拿到的材料，保存时手动截取的图片不算分析画面。 */
export function mediaSource(job: Job) {
  if (job.type !== '视频' && job.type !== '音频') return undefined
  const extra = mediaSupplement(job)
  const speech = job.transcript?.trim()
  if (job.frameTimes?.length) {
    if (speech) return extra ? MEDIA_SOURCE.speechFramesExtra : MEDIA_SOURCE.speechFrames
    return extra ? MEDIA_SOURCE.framesExtra : MEDIA_SOURCE.frames
  }
  if (!speech) {
    if (job.type !== '视频' || job.mode !== '视觉收藏' || job.transcript === undefined) return undefined
    return extra ? MEDIA_SOURCE.manualExtra : MEDIA_SOURCE.manual
  }
  if (job.frameTimes?.length === 0) return extra ? MEDIA_SOURCE.missedExtra : MEDIA_SOURCE.missed
  return extra ? MEDIA_SOURCE.speechExtra : MEDIA_SOURCE.speech
}

function withSupplement(speech: string, supplement: string) {
  return supplement ? `语音转写：\n${speech}\n\n补充文字：\n${supplement}` : speech
}

export function supplementSection(text: string) {
  return `### 补充文字\n\n${text}`
}

function isSliced(img: JobImage) {
  return (img.aiUrls?.length ?? 0) > 1
}

function imageMessage(images: JobImage[], extra: { shareText?: string; request?: string }, post?: string) {
  const intro = images.length === 1 ? '以下是同一张原图。' : `以下按顺序排列了 ${images.length} 张原图。`
  const material = post ? `帖子正文：\n${modelText(post)}\n\n${intro}` : intro
  const parts: unknown[] = [{ type: 'text', text: buildUserMessage(`${images.length} 张图片`, material, extra) }]
  for (const [i, img] of images.entries()) {
    const urls = img.aiUrls
    if (!urls?.length) throw new AppError('no_text', `第 ${i + 1} 张图片未能读取，请重新导入。`)
    for (const [j, url] of urls.entries()) {
      const segment = urls.length > 1 ? `，第 ${j + 1}/${urls.length} 段` : ''
      if (images.length > 1 || segment) parts.push({ type: 'text', text: `第 ${i + 1} 张${segment}` })
      parts.push({ type: 'image_url', image_url: { url } })
    }
  }
  return parts
}

// 只有分段音频才有可靠的粗略时间。标记只给看图服务，原文对照与导出不受影响。
function videoSpeech(job: Job) {
  if (isFrameJob(job)) return '本次未转写语音。'
  const text = job.transcript ?? ''
  if (!text) return '无口播'
  const starts = job.transcriptOffsets
  const origin = job.mediaRange?.start ?? 0
  if (!starts) return origin ? `[音频段，第 ${origin} 秒起]\n${modelText(text)}` : modelText(text)
  const seconds = (i: number) =>
    origin + (job.chunkStarts ? Math.round(job.chunkStarts[i] / SAMPLE_RATE) : i * CHUNK_SECONDS)
  return starts
    .map((start, i) => {
      const part = text.slice(start, starts[i + 1]).trim()
      return part ? `[音频段，第 ${seconds(i)} 秒起]\n${modelText(part)}` : ''
    })
    .filter(Boolean)
    .join('\n')
}

function modelExtras(job: Job) {
  return { shareText: modelText(job.shareText ?? ''), request: modelText(job.request ?? '') }
}

/** 发给 AI 的“来源”一行：文字文件、文档、音视频的语音转写 */
const sourceDesc = (job: Job) =>
  job.type === '文字' ? '文字文件' : job.type === '文档' ? `文档（${job.fileName}）` : `${job.type}（语音转写）`

/** 只补信息：一次 AI 调用拿标题、领域、标签、关键词、摘要；音视频的转写另按 AI 给的位置分段 */
async function fillMeta(job: Job, ctx: RunContext, step: StepState, text: string) {
  const spoken = job.type === '视频' || job.type === '音频'
  const sentences = spoken ? splitSentences(text, 'transcript') : []
  // 编号本身也占上下文。超长口播只补信息，正文沿用原句在本地分段，避免把摘录位置套在全文上。
  const numbered =
    spoken && text.length <= EXCERPT_LIMIT
      ? modelText(sentences.map((s, i) => `[${i + 1}] ${s.trimEnd()}`).join('\n'))
      : ''
  const useNumbers = !!numbered && numbered.length <= EXCERPT_LIMIT
  const system = buildMetaPrompt(ctx.prompts, ctx.config.domains, ctx.existingTags, useNumbers)
  let material: string
  if (useNumbers) material = numbered
  else if (spoken) material = importExcerpt(modelText(sentences.map((s) => s.trimEnd()).join('\n')))
  else {
    const clean = modelText(text)
    material = job.mode === '导入笔记' ? importExcerpt(clean) : clean.slice(0, META_MAX_CHARS)
  }
  const user = buildUserMessage(sourceDesc(job), material, modelExtras(job))
  for (let attempt = 0; ; attempt++) {
    const parsed = parseMetaResult(await askJson(job, ctx, step, 'text', system, user), ctx.config.domains)
    if (parsed) {
      job.draft = {
        ...parsed.draft,
        body: spoken ? joinParagraphs(sentences, useNumbers ? parsed.paragraphs : []) : text,
      }
      job.domainFallback = parsed.domainFallback
      return
    }
    if (attempt >= 1) throw new AppError('format', '整理结果缺少标题，请重试。')
  }
}

async function askOnce(
  job: Job,
  ctx: RunContext,
  step: StepState,
  kind: 'text' | 'vision',
  system: string,
  user: string | unknown[],
  onText?: (soFar: string) => void,
) {
  const raw = await askJson(job, ctx, step, kind, system, user, onText)
  return requireDraft(
    job.mode === '提取内容' && job.images ? extractionResult(raw, job.images.length, job.fileName) : raw,
    ctx,
  )
}

// 只处理正文开头。问题下面有内容、下一节也是问题或存在层级关系时，保留原结构。
function normalizeOutline({ title, body }: NoteDraft): string {
  let rest = body
  for (;;) {
    const first = /^#{1,3}[ \t]+([^\r\n]+)\r?\n/.exec(rest)
    if (!first || first[1].trim() !== title) break
    rest = rest.slice(first[0].length).trimStart()
  }
  const opening = /^(#{2,3})[ \t]+([^\r\n]+[？?])[ \t]*\r?\n(?:[ \t]*\r?\n)*\1[ \t]+([^\r\n]+)/.exec(rest)
  if (!opening || /[？?]$/.test(opening[3].trim())) return rest || body
  return rest.replace(/^#{2,3}[ \t]+/, '')
}

function requireDraft(raw: unknown, ctx: RunContext) {
  const parsed = parseAiResult(raw, ctx.config.domains)
  if (!parsed) throw new AppError('format', '整理结果缺少标题或正文，请重试。')
  return parsed
}

async function askJson(
  job: Job,
  ctx: RunContext,
  step: StepState,
  kind: 'text' | 'vision',
  system: string,
  user: string | unknown[],
  onText?: (soFar: string) => void,
) {
  return call(
    kind,
    async (fetch) => {
      let used: Usage | undefined
      let received = false
      let completed = false
      try {
        const raw = await chatJson(
          kind,
          ctx.config.services[kind],
          system,
          user,
          async (url, init) => {
            const response = await fetch(url, init)
            received = response.ok
            return response
          },
          ctx.cancel,
          onText,
          (u) => (used = u),
        )
        completed = true
        return raw
      } finally {
        // 成功响应即使无法解析也可能计费。逐次记录，不能让下一次成功掩盖缺失用量。
        if (received && !completed && used?.completion_tokens === undefined) job.costMissed = true
        if (received) await recordUsage(job, ctx, kind, used)
      }
    },
    ctx,
    job,
    step,
  )
}

/** 分段精修时各段互相看不到，写明小标题的粗细，拼起来才一致 */
const CHUNK_HEADINGS =
  '。小标题只标大话题，同一话题里的步骤、例子和理由不另设小标题；本段开头延续上一段的话题时，直接写正文，不加小标题。原文用「第几部分」这类说法划分内容时，在该部分正文第一句保留这个说法'

/** 输出被截断时，材料至少这么长才拆小重做；更短还被截断，说明问题不在长度 */
const SPLIT_MIN = 800

const union = (parts: NoteDraft[], key: 'tags' | 'keywords', max: number) =>
  [...new Set(parts.flatMap((p) => p[key]))].slice(0, max)

/**
 * 分块整理：同时最多 3 块，按顺序拼起来。用在两处：长文的原文精修（每块约 3000 字，依据 docs/进度.md 的长文实测）；
 * 一次整理时输出被截断。某一块的输出仍被截断，就再对半拆。
 * 标题、摘要、领域和标签由各块的摘要再合一次，这样能覆盖全文
 */
async function organizeInChunks(
  job: Job,
  ctx: RunContext,
  step: StepState,
  kind: 'text' | 'vision',
  system: string,
  extra: { shareText?: string; request?: string },
  onText: (soFar: string) => void,
  target: number,
) {
  const refining = job.mode === '原文精修'
  const linked = withoutLocalLinks(job.transcript!)
  // 字数相同也可能对应不同的命令。未记版本的旧计划沿用原来的编号，包括拆半后未完成的段落。
  const plan = job.chunkPlan
  const pathVersion = plan ? (plan.pathVersion ?? 1) : 2
  const examples = protectExamples(linked, pathVersion)
  const source = examples.material
  const chunks = splitTextChunks(source, target)
  const supplement = mediaSupplement(job)
  // 分段精修只把简介开头作为校对依据，避免每段都发送长文。文末完整保留一次。
  const reference = modelText(supplement).slice(0, REFINE_SINGLE_MAX)
  // 重试只补未完成的块。旧草稿可能只因隐藏裸路径而变短，先还原当时的切法再逐段比对。
  const labelFor = (i: number) => `第 ${i + 1}/${chunks.length} 段`
  const sizes = chunks.map((chunk) => chunk.length)
  const saved = job.chunkResults
  const same = saved && plan?.sizes.join() === sizes.join()
  const results: Record<number, ChunkResult> = same ? saved : {}
  const halves = (same && plan?.halves) || {}
  if (!same && saved && plan && linked !== source) {
    // 更早的版本只替换附件链接，上一版也会把命令里的路径替换为 local-file。
    let old = splitTextChunks(redactLocalPaths(linked, undefined, pathVersion), target)
    if (old.map((s) => s.length).join() !== plan.sizes.join()) old = splitTextChunks(linked, target)
    if (old.map((s) => s.length).join() === plan.sizes.join()) {
      for (const [i, chunk] of chunks.entries()) {
        if (saved[i] && old[i] && redactLocalPaths(old[i], undefined, pathVersion) === chunk) results[i] = saved[i]
        // 拆半的位置依赖原长度，只有整段完全没变才保留子段。
        if (old[i] !== chunk || old.length !== chunks.length) continue
        for (const [label, done] of Object.entries(plan.halves ?? {})) {
          if (label.startsWith(labelFor(i))) halves[label] = done
        }
      }
    }
  }
  job.chunkResults = results
  job.chunkPlan = { target, sizes, halves, pathVersion }
  const request = extra.request?.trim()
  const chunkSystem = request
    ? system +
      '\n\n分段规则：若用户明确限定保留范围，逐条判断句子、列表项和表格行。仅保留直接回答要求的内容，以及影响其含义的适用对象、条件和例外；同段有一条命中也要逐条筛选。整段无相关内容时，只返回 JSON {"skip":true}。若用户只要求调整措辞、术语或格式，保留原文全部信息。'
    : system
  const ownPrompt = !usesDefaultPrompt(ctx.prompts, '原文精修') || !usesDefaultPrompt(ctx.prompts, '_通用')

  /** 一段的输出装不下时对半拆开做；做好的先记下，后面的失败了，重试时不用再付一次钱 */
  async function organizeHalves(texts: string[], label: string): Promise<ChunkResult> {
    const kept = (halves[label] ??= [])
    for (let i = kept.length; i < texts.length; i++) {
      kept.push(await organizePart(texts[i], `${label}（${i + 1}/${texts.length}）`))
      ctx.onUpdate()
    }
    const parts = kept.filter((part) => part !== 'skip')
    if (!parts.length) return 'skip'
    const drafts = parts.map((p) => p.draft)
    return {
      draft: {
        ...drafts[0],
        tags: union(drafts, 'tags', 8),
        keywords: union(drafts, 'keywords', 12),
        summary: drafts.map((d) => d.summary).join(''),
        body: drafts.map((d) => d.body).join('\n\n'),
      },
      domainFallback: parts[0].domainFallback,
    }
  }

  async function organizePart(text: string, label: string, preview?: typeof onText): Promise<ChunkResult> {
    const split = () => splitTextChunks(text, Math.ceil(text.length / 2))
    // 上次已经知道整段装不下，接着做拆开的
    if (halves[label]) return organizeHalves(split(), label)
    let instruction = chunkSystem
    const user = buildUserMessage(
      `${sourceDesc(job)}，长文的${label}，只${refining ? '精修' : '整理'}这一段。保留材料中的称呼和术语，不猜前文，不补开场或结尾。摘要和标题按本段写${refining && !ownPrompt ? CHUNK_HEADINGS : ''}`,
      withSupplement(text, reference),
      extra,
    )
    for (let attempt = 0; ; attempt++) {
      try {
        const raw = await askJson(job, ctx, step, kind, instruction, user, preview)
        if (ctx.cancel.aborted) throw new AppError('cancelled', '已取消')
        if (request && raw && typeof raw === 'object' && 'skip' in raw && raw.skip === true) return 'skip'
        const { draft, domainFallback } = requireDraft(raw, ctx)
        // 自己写的指令可能就是要精简，不当成 AI 偷懒
        if (refining && attempt === 0 && !request && !ownPrompt && isCondensed(text.length, draft.body.length)) {
          instruction += '\n\n' + refineRetry.trim()
          continue
        }
        return { draft, domainFallback }
      } catch (e) {
        if (isAppError(e, 'truncated') && text.length >= SPLIT_MIN) {
          const texts = split()
          // 拆不小就不再重试，免得一直花钱。
          if (texts.some((half) => half.length >= text.length)) throw e
          return organizeHalves(texts, label)
        }
        if (!isAppError(e, 'format') || attempt >= 1) throw e
      }
    }
  }

  let done = Object.keys(results).length
  await mapPool(chunks, CONCURRENCY, async (chunk, i) => {
    if (results[i]) return
    // 打字机预览只跟第一块
    results[i] = await organizePart(chunk, labelFor(i), i === 0 ? onText : undefined)
    step.note = `已完成 ${++done}/${chunks.length} 段`
    ctx.onUpdate()
  })
  const parts = chunks.map((_, i) => results[i]).filter((part) => part !== 'skip')
  const first = parts[0]
  if (!first) throw new AppError('no_text', '未找到符合本次要求的内容，请调整要求后重试。')
  const drafts = parts.map((part) => part.draft)
  const body = drafts.map((d) => d.body).join('\n\n')
  let head: NoteDraft = { ...first.draft, tags: union(drafts, 'tags', 8), keywords: union(drafts, 'keywords', 12) }
  let domainFallback = first.domainFallback
  if (request && parts.length > 1) {
    const raw = await askJson(
      job,
      ctx,
      step,
      kind,
      '依据已整理的正文，按用户要求只返回一个 JSON 对象。先写 summary（概括全部保留内容，最多两句），再写 title（不超过 30 字）。不改写正文，不提省略了什么。\n' +
        wording.trim(),
      buildUserMessage('保留的分段正文', body, { request }),
    )
    if (
      !raw ||
      typeof raw !== 'object' ||
      !('title' in raw) ||
      typeof raw.title !== 'string' ||
      !raw.title.trim() ||
      !('summary' in raw) ||
      typeof raw.summary !== 'string' ||
      !raw.summary.trim()
    )
      throw new AppError('format', '未能生成长文标题和摘要，请重试。')
    head = { ...head, title: raw.title.trim(), summary: raw.summary.trim() }
  } else if (parts.length > 1) {
    const mode = refining ? '原文精修' : '要点提炼'
    // 排版换行可能把“不”和“取消”拆开，不能按换行截取原句。
    const evidence =
      usesDefaultPrompt(ctx.prompts, mode) && usesDefaultPrompt(ctx.prompts, '_通用')
        ? mergeEvidence(splitSentences(source.replace(/\r?\n/g, ' ')))
        : ''
    const merged = await mergeMeta(job, ctx, step, kind, drafts, evidence)
    if (merged) {
      domainFallback = merged.domainFallback
      head = {
        ...merged.draft,
        tags: merged.draft.tags.length ? merged.draft.tags : head.tags,
        keywords: merged.draft.keywords.length ? merged.draft.keywords : head.keywords,
        summary: merged.draft.summary || head.summary,
      }
    }
  }
  job.draft = examples.restoreDraft({ ...head, body })
  // 精修的补充文字不进各段正文，在文末原样保留一次。
  if (supplement && refining) job.draft.body += '\n\n' + supplementSection(supplement)
  job.domainFallback = domainFallback
  job.chunkResults = undefined
  job.chunkPlan = undefined
}

/** 用各块的标题和摘要写出全文的标题、摘要、领域和标签。正文已经整理好了，这一步失败时改用第一块的，不让整条失败 */
async function mergeMeta(
  job: Job,
  ctx: RunContext,
  step: StepState,
  kind: 'text' | 'vision',
  drafts: NoteDraft[],
  evidence: string,
) {
  const outline = drafts
    .map((d, i) => `第 ${i + 1} 段\n标题：${d.title}\n摘要：${d.summary}\n关键词：${d.keywords.join('、')}`)
    .join('\n\n')
  const material = evidence ? `${outline}\n\n原文节选（按原文顺序，段落不连续）\n${evidence}` : outline
  const task = '同一篇长文各段的标题和摘要，请为全文写标题和摘要'
  const system = buildMetaPrompt(ctx.prompts, ctx.config.domains, ctx.existingTags, false)
  try {
    const raw = await askJson(
      job,
      ctx,
      step,
      kind,
      evidence ? withScopedSummary(system) : system,
      buildUserMessage(evidence ? task + '。用原文节选核对决定及适用条件，以原文为准。' : task, material, {
        shareText: modelText(job.shareText ?? ''),
      }),
    )
    return parseMetaResult(raw, ctx.config.domains)
  } catch (e) {
    if (ctx.cancel.aborted || !(e instanceof AppError)) throw e
    return null
  }
}

/** 自动裁剪（F29）：读不出像素时那张图就不裁，不让整条失败 */
async function cropAll(images: JobImage[], regions: unknown[], ctx: RunContext) {
  // 分段的坐标可能只对应一小段。数量不符时也不能把偏移后的裁剪框套在其余原图上。
  const mismatched = regions.length !== images.length && images.some(isSliced)
  for (const [i, img] of images.entries()) {
    if (img.region) {
      img.crop = img.region
      continue
    }
    if (mismatched || isSliced(img)) {
      img.crop = img.autoCrop = null
      continue
    }
    try {
      img.autoCrop = autoCrop(await ctx.readPixels(img.file), regions[i])
    } catch {
      img.autoCrop = null
    }
    img.crop = img.autoCrop
  }
}
