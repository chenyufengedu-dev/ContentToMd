import { rangeLabel, sameRange, validRange, type MediaRange } from './audio'
import { MODES, type Mode, type NoteMode, type SourceType } from './note'
import { newFrameJob, newImageJob, newJob, newTextJob, type Job } from './pipeline'
import type { ServiceKind } from './config'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'

function headingText(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value
  return 'children' in node ? node.children.map(headingText).join('') : ''
}

/** 旧笔记只发送唯一的「补充文字」章节，后面另起的章节仍留在笔记里。 */
export function savedSupplement(body: string) {
  const empty = { primary: body, text: '', remainder: '' }
  if (!body.includes('###')) return empty
  const headings = fromMarkdown(body).children.filter((node) => node.type === 'heading')
  const matches = headings.filter((node) => node.depth === 3 && headingText(node).trim() === '补充文字')
  const start = matches[0]?.position?.end.offset
  if (start === undefined) return empty
  const end = headings[headings.indexOf(matches[0]) + 1]?.position?.start.offset
  return {
    primary: body.slice(0, matches[0].position?.start.offset).trimEnd(),
    text: matches.length === 1 ? body.slice(start, end).trim() : '',
    remainder: body.slice(start).replace(/^(?:\r?\n)+/, ''),
  }
}

export function mediaSize(bytes: number) {
  return bytes < 1024 ** 2 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1024 ** 2).toFixed(1) + ' MB'
}
export const REQUEST_MAX = 500
export function requestPlaceholder(
  mode: NoteMode,
  type: SourceType | null,
  hasTextService: boolean,
  frames: boolean,
  post: boolean,
) {
  switch (mode) {
    case '导入笔记':
      return hasTextService ? '保留笔记正文。例如：用项目名称作为标签' : ''
    case '提取内容':
      if (type === '图片') return '例如：只提取表格中的文字，保留换行'
      return hasTextService ? '保留完整转写。例如：按话题分段' : ''
    case '原文精修':
      if (type === '图片' || type === '文字') return '例如：保留原来的小标题和段落'
      return '例如：保留说话语气，按话题分段'
    case '视觉收藏':
      return type === '视频' && !frames
        ? post
          ? '例如：结合简介整理讲解中的具体步骤'
          : '仅整理语音。例如：保留讲解中的具体步骤'
        : '例如：重点描述画面中值得借鉴的细节'
    default:
      return '例如：重点整理可借鉴的方法，或用三句话总结'
  }
}

export type Speech = Pick<Job, 'mediaRange' | 'timing' | 'transcriptOffsets' | 'chunkStarts'> & { transcript: string }
export interface OrganizeSource {
  type: SourceType
  local: boolean
  body: string
  /** 本软件提取的音视频，只有用户确认后的正文，没有独立转写稿。 */
  extracted?: boolean
  original: string
  cached?: Speech
  media: string
  /** 只有能从原图笔记明确识别出的补充文字才能供用户选择。 */
  supplement?: string
  range?: MediaRange
  images: File[]
}

export function organizeModes(s: OrganizeSource): Mode[] {
  if (s.type === '图片') return s.images.length ? MODES : []
  if (s.type === '视频' || s.type === '音频') {
    if (!validRange(s.range)) return []
    if (!s.media && !s.original.trim()) return s.extracted ? ['要点提炼', '原文精修'] : []
    return MODES.filter((m) => m !== '视觉收藏' || (s.type === '视频' && !!s.media))
  }
  return s.local || s.original.trim() ? ['要点提炼', '原文精修'] : []
}

/** 界面的依据、所需服务和执行步骤从同一次选择派生，避免展示与实际外发不一致。 */
export function organizePlan(
  s: OrganizeSource,
  mode: Mode,
  include: { frames?: boolean; text?: boolean; range?: MediaRange } = {},
) {
  const type = s.type
  const picture = type === '图片'
  const video = type === '视频'
  const spoken = video || type === '音频'
  const visual = video && mode === '视觉收藏'
  const offerFrames = video && mode === '要点提炼' && !!s.media
  const offerText = (picture || spoken) && mode !== '提取内容' && !!s.supplement?.trim()
  const frames = visual || (offerFrames && !!include.frames)
  const speech = spoken && !visual
  const range = 'range' in include ? include.range : s.range
  const changed = !sameRange(range, s.range)
  // 已经确认过的正文可能删去了部分原话。不能把撤销前的转写缓存重新带进来。
  const fromBody = speech && !!s.extracted && !changed && mode !== '提取内容'
  const cached = speech && !fromBody && sameRange(range, s.cached?.mediaRange) ? s.cached : undefined
  const spokenText = fromBody ? s.body : (cached?.transcript ?? (changed ? '' : s.original))
  const transcribe = speech && !fromBody && !spokenText.trim()
  const media = frames || transcribe ? s.media : ''
  const original = picture || visual ? '' : speech ? spokenText : s.original || (s.local ? s.body : '')
  const services: ServiceKind[] = []
  if (transcribe) services.push('asr')
  if (picture || frames) services.push('vision')
  else if (mode !== '提取内容') services.push('text')
  const supplement = offerText && include.text ? s.supplement : undefined
  const hint = picture
    ? supplement
      ? '仅发送原图和补充文字'
      : offerText
        ? '补充文字只保留在笔记里'
        : '仅发送原图'
    : !spoken
      ? '不含「收藏时的想法」'
      : visual
        ? supplement
          ? '结合画面和补充文字，不发送声音'
          : '只分析画面，不发送声音'
        : transcribe
          ? changed && (s.original || s.cached || s.extracted)
            ? frames
              ? '范围已变，将重新转写并选取画面'
              : '范围已变，将重新转写'
            : frames
              ? '将转写语音并选取画面'
              : '将调用语音转写服务'
          : fromBody
            ? '基于当前正文整理'
            : '复用已有转写稿，不重复转写'
  const help = picture
    ? {
        要点提炼: '合并图片中的重点，保留关键数字和具体步骤。',
        原文精修: '按图片顺序整理文字，尽量保留原有表达。',
        视觉收藏: '保留原图，记录配色、构图和排版细节。',
        提取内容: '逐张提取图中文字，保留原有段落。',
      }[mode]
    : spoken
      ? {
          要点提炼: '提炼具体做法，保留关键数字和例外。',
          原文精修: '按讲话顺序去掉重复，保留原话和例子。',
          视觉收藏: '从原视频中选取画面，记录构图和关键细节。',
          提取内容: '保留完整口播内容，只补标点和分段。',
        }[mode]
      : mode === '原文精修'
        ? '按原有顺序去掉重复，保留原话和例子。'
        : '提炼具体做法，保留关键数字和例外。'
  return {
    type,
    mode,
    media,
    range,
    cached,
    images: s.images,
    original,
    fromBody,
    frames,
    transcribe,
    services,
    offerFrames,
    offerText,
    supplement,
    hint: spoken && range ? rangeLabel(range) + '，' + hint : hint,
    help,
  }
}
export type OrganizePlan = ReturnType<typeof organizePlan>
export function organizeJob(p: OrganizePlan): Job {
  const { type, mode, original, range } = p
  if (type === '图片') {
    const job = newImageJob(p.images, mode)
    // 和新增页一样，图文合读用图片任务的原帖正文。不会作为音视频转写稿落盘。
    if (p.supplement) job.transcript = p.supplement
    return job
  }
  if (type === '文字' || type === '文档') return newTextJob('', original, mode, type)
  if (p.fromBody && !p.frames && !p.supplement) {
    const job = newTextJob('', original, mode)
    job.mediaRange = range
    return job
  }
  const job = mode === '视觉收藏' ? newFrameJob('', mode) : newJob('', type, mode)
  if (p.supplement) job.supplement = p.supplement
  job.mediaRange = range
  if (!p.transcribe && mode !== '视觉收藏') {
    job.transcript = original
    job.timing = p.cached?.timing
    job.transcriptOffsets = p.cached?.transcriptOffsets
    job.chunkStarts = p.cached?.chunkStarts
    // 保留正常的音视频步骤结构，只有视频单独取画面时才用纯画面任务。
    for (const step of job.steps) if (step.id !== 'organize') step.status = 'done'
  }
  return job
}
