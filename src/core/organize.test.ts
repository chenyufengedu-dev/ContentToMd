import { it, expect } from 'vitest'
import { organizePlan, organizeModes, organizeJob, type OrganizeSource } from './organize'
const source: OrganizeSource = {
  type: '视频',
  local: true,
  body: '私人补充文字',
  original: '',
  images: [],
  media: '附件/访谈.mp4',
  range: { start: 12, end: 30 },
}
it('视频视觉收藏只取选段画面，无语音步骤和补充文字', () => {
  const plan = organizePlan({ ...source, original: '访谈原文' }, '视觉收藏')
  expect(plan.services).toEqual(['vision'])
  const job = organizeJob(plan)
  expect(job.steps.map((s) => s.id)).toEqual(['organize'])
  expect(job.mediaRange).toEqual(source.range)
  expect(job.transcript).toBe('')
  expect(job.supplement).toBeUndefined()
})
it('已有转写稿时不取音频，原视频缺失仍能按文字整理', () => {
  const video = { ...source, original: '已存转写稿', media: '' }
  expect(organizeModes(video)).toEqual(['要点提炼', '原文精修', '提取内容'])
  const plan = organizePlan(video, '要点提炼')
  expect(plan.services).toEqual(['text'])
  expect(plan.media).toBe('')
  expect(
    organizeJob(plan)
      .steps.filter((s) => s.status !== 'done')
      .map((s) => s.id),
  ).toEqual(['organize'])
  expect(organizeJob(plan).transcript).toBe(video.original)
  expect(organizeModes({ ...video, original: '' })).toEqual([])
  expect(organizeModes({ ...video, type: '音频' })).toEqual(['要点提炼', '原文精修'])
})
it('本地路径只在发给模型时脱敏，原文对照和本地留档保留原始链接', () => {
  const body = '[说明](file:///Users/test/资料.pdf)'
  const p = organizePlan({ ...source, type: '文档', body, media: '' }, '原文精修')
  expect(organizeJob(p).transcript).toBe(body)
})
it('重新整理不能把旧摘要当成原文，只有本地文字能用正文', () => {
  const t = { ...source, type: '文字' as const, media: '', range: undefined }
  expect(organizeModes({ ...t, local: false })).toEqual([])
  expect(organizeJob(organizePlan({ ...t, original: '原话' }, '原文精修')).transcript).toBe('原话')
  expect(organizeJob(organizePlan(t, '原文精修')).transcript).toBe(t.body)
})
