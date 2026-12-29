import { rangeLabel, validRange, type MediaRange } from './audio'
import { MODES, type Mode, type SourceType } from './note'
import { newFrameJob, newImageJob, newJob, newTextJob, type Job } from './pipeline'
import type { ServiceKind } from './config'

export function mediaSize(bytes: number) {
  return bytes < 1024 ** 2 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1024 ** 2).toFixed(1) + ' MB'
}
export interface OrganizeSource {
  type: SourceType
  local: boolean
  body: string
  original: string
  media: string
  range?: MediaRange
  images: File[]
}

export function organizeModes(s: OrganizeSource): Mode[] {
  if (s.type === '图片') return s.images.length ? MODES : []
  if (s.type === '视频' || s.type === '音频') {
    if (!validRange(s.range) || (!s.media && !s.original.trim())) return []
    return MODES.filter((m) =>
      m === '视觉收藏' ? s.type === '视频' && !!s.media : m !== '提取内容' || s.type === '视频',
    )
  }
  return s.local || s.original.trim() ? ['要点提炼', '原文精修'] : []
}

/** 界面的依据、所需服务和执行步骤从同一次选择派生，避免展示与实际外发不一致。 */
export function organizePlan(s: OrganizeSource, mode: Mode) {
  const type = s.type
  const picture = type === '图片'
  const video = type === '视频'
  const spoken = video || type === '音频'
  const visual = video && mode === '视觉收藏'
  const frames = visual || (video && mode === '要点提炼' && !!s.media)
  const speech = spoken && !visual
  const transcribe = speech && !s.original.trim()
  const media = frames || transcribe ? s.media : ''
  const original = picture || visual ? '' : s.original || (spoken ? '' : s.local ? s.body : '')
  const services: ServiceKind[] = []
  if (transcribe) services.push('asr')
  services.push(picture || frames ? 'vision' : 'text')
  const basis = picture
    ? '原图'
    : !spoken
      ? s.original
        ? '已存原文'
        : '当前正文'
      : visual
        ? '视频画面'
        : transcribe
          ? frames
            ? '视频语音与画面'
            : video
              ? '视频语音'
              : '原音频'
          : frames
            ? '转写稿与画面'
            : '已有转写稿'
  const hint = picture
    ? '仅发送原图，保留补充文字'
    : !spoken
      ? '不含「收藏时的想法」'
      : visual
        ? '只分析画面，不发送声音'
        : transcribe
          ? frames
            ? '将转写语音并选取画面'
            : '将调用语音转写服务'
          : frames
            ? '复用转写稿，只补充关键画面'
            : '复用转写稿，不重复转写'
  const amount = picture
    ? s.images.length + ' 张'
    : media
      ? s.range
        ? rangeLabel(s.range)
        : '完整' + type
      : original.trim().length + ' 字'
  const help = picture
    ? {
        要点提炼: '合并图片中的重点，保留关键数字和具体步骤。',
        原文精修: '按图片顺序整理文字，尽量保留原有表达。',
        视觉收藏: '保留原图，记录配色、构图和排版细节。',
        提取内容: '逐张提取图中文字，保留原有段落。',
      }[mode]
    : spoken
      ? {
          要点提炼: frames ? '结合语音和关键画面，提炼步骤和要点。' : '从语音内容中提炼要点，保留关键数字和例子。',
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
    range: s.range,
    images: s.images,
    original,
    frames,
    transcribe,
    services,
    basis,
    amount,
    hint,
    help,
  }
}
export type OrganizePlan = ReturnType<typeof organizePlan>
export function organizeJob(p: OrganizePlan): Job {
  const { type, mode, original, range } = p
  if (type === '图片') return newImageJob(p.images, mode)
  if (type === '文字' || type === '文档') return newTextJob('', original, mode, type)
  const job = mode === '视觉收藏' ? newFrameJob('', mode) : newJob('', type, mode)
  job.mediaRange = range
  if (!p.transcribe && mode !== '视觉收藏') {
    job.transcript = original
    // 保留正常的音视频步骤结构，只有视频单独取画面时才用纯画面任务。
    for (const step of job.steps) if (step.id !== 'organize') step.status = 'done'
  }
  return job
}
