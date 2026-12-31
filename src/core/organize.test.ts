import { it, expect } from 'vitest'
import { organizePlan, organizeModes, organizeJob, savedSupplement, type OrganizeSource } from './organize'
it('补充文字不含后续章节，不误读代码示例或多个同名标题', () => {
  const section = '### 补充文字\n\n说明'
  expect(savedSupplement('~~~md\n\n' + section + '\n~~~').text).toBe('')
  expect(savedSupplement(section + '\n\n' + section).text).toBe('')
  const extra = savedSupplement('正文\n\n' + section + '\n\n#### 个人备注\n\n私人信息')
  expect(extra.text).toBe('说明')
  expect(extra.remainder).toContain('私人信息')
})
it.each(['### 补充文字  ', '###  补充文字', '### 补充文字 ###', '### **补充文字**', '### 补充**文字**'])(
  '按可见标题「%s」分开正文，补充和后续章节不会默认外发',
  (title) => {
    const sections = savedSupplement('确认过的正文\n\n' + title + '\n\n补充说明\n\n### 私人手记\n\n稍后再看')
    expect(sections.primary).toBe('确认过的正文')
    expect(sections.text).toBe('补充说明')
    expect(sections.remainder).toContain('稍后再看')
  },
)
const source: OrganizeSource = {
  type: '视频',
  local: true,
  body: '私人补充文字',
  original: '',
  images: [],
  media: '附件/访谈.mp4',
  range: { start: 12, end: 30 },
}
it.each(['视频', '音频'] as const)('提取过的%s按当前正文整理，不用撤销前的缓存，不擅自改选片段', (type) => {
  const note = {
    ...source,
    type,
    local: false,
    extracted: true,
    body: '确认过的正文',
    cached: { transcript: '已删掉的原话', mediaRange: source.range },
  }
  const onlyText = { ...note, media: '' }
  expect(organizeModes(onlyText)).toEqual(['要点提炼', '原文精修'])
  expect(organizeModes({ ...onlyText, extracted: false })).toEqual([])
  for (const mode of ['要点提炼', '原文精修'] as const) {
    const plan = organizePlan(note, mode)
    expect(plan).toMatchObject({ media: '', transcribe: false, services: ['text'], original: note.body })
    expect(plan.hint).toContain('基于当前正文整理')
    expect(organizeJob(plan)).toMatchObject({ type: '文字', transcript: note.body, mediaRange: note.range })
    expect(organizePlan(note, mode, { range: undefined })).toMatchObject({ transcribe: true, original: '' })
  }
  expect(organizePlan({ ...note, cached: undefined }, '提取内容')).toMatchObject({ transcribe: true, original: '' })
  const frames = organizePlan(note, '要点提炼', { frames: true })
  expect(frames.services).toEqual(type === '视频' ? ['vision'] : ['text'])
  expect(organizeJob(frames).transcript).toBe(note.body)
})
it('要点提炼默认只用语音，主动选画面后复用转写，只读取原选段的画面', () => {
  const spoken = organizePlan(source, '要点提炼')
  expect(spoken.services).toEqual(['asr', 'text'])
  expect(spoken.frames).toBe(false)
  const video = { ...source, original: '已经转写的访谈' }
  expect(organizePlan(video, '要点提炼').media).toBe('')
  const withFrames = organizePlan(video, '要点提炼', { frames: true })
  expect(withFrames.services).toEqual(['vision'])
  expect(withFrames.media).toBe(video.media)
  expect(organizeJob(withFrames)).toMatchObject({ transcript: video.original, mediaRange: source.range })
  for (const mode of ['原文精修', '提取内容'] as const) {
    const p = organizePlan(video, mode, { frames: true })
    expect(p.frames).toBe(false)
    expect(p.media).toBe('')
    expect(p.transcribe).toBe(false)
  }
  expect(organizePlan(video, '提取内容').services).toEqual([])
  expect(organizePlan({ ...video, media: '' }, '要点提炼', { frames: true }).frames).toBe(false)
})

it('图文只在主动选择后附上补充文字，提取内容始终只发原图', () => {
  const picture: OrganizeSource = {
    ...source,
    type: '图片',
    media: '',
    range: undefined,
    images: [new File(['a'], '参考.png')],
    supplement: '桥上不能架三脚架',
  }
  for (const mode of ['要点提炼', '原文精修', '视觉收藏'] as const) {
    expect(organizeJob(organizePlan(picture, mode)).transcript).toBeUndefined()
    expect(organizeJob(organizePlan(picture, mode, { text: true })).transcript).toBe(picture.supplement)
  }
  expect(organizeJob(organizePlan(picture, '提取内容', { text: true })).transcript).toBeUndefined()
})

it('视频补充文字与画面分开授权，音频仅选文字，提取时始终不附加', () => {
  const media = { ...source, original: '已存的转写', supplement: '讲师叫林荫' }
  const text = organizePlan(media, '要点提炼', { text: true })
  expect(organizeJob(text)).toMatchObject({ transcript: media.original, supplement: media.supplement })
  expect(text.media).toBe('')
  expect(organizeJob(organizePlan(media, '要点提炼', { frames: true })).supplement).toBeUndefined()
  expect(organizeJob(organizePlan(media, '提取内容', { text: true })).supplement).toBeUndefined()
  const audio = { ...media, type: '音频' as const }
  expect(organizeJob(organizePlan(audio, '原文精修')).supplement).toBeUndefined()
  expect(organizeJob(organizePlan(audio, '原文精修', { text: true })).supplement).toBe(media.supplement)
})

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
  const audio = { ...video, type: '音频' as const }
  expect(organizeModes(audio)).toEqual(['要点提炼', '原文精修', '提取内容'])
  const extracted = organizePlan(audio, '提取内容')
  expect(extracted.services).toEqual([])
  expect(organizeJob(extracted).transcript).toBe(audio.original)
})
it('本地录音可提取原话，只要求语音转写，不附加手记', () => {
  const audio: OrganizeSource = { ...source, type: '音频', media: '附件/录音.m4a', supplement: '手记' }
  expect(organizeModes(audio)).toEqual(['要点提炼', '原文精修', '提取内容'])
  const plan = organizePlan(audio, '提取内容', { frames: true, text: true })
  expect(plan.services).toEqual(['asr'])
  expect(plan.frames).toBe(false)
  expect(organizeJob(plan).supplement).toBeUndefined()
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
it('范围变更不沿用旧时间戳，切回原范围复用原稿，重试可用同段缓存', () => {
  const cached = { transcript: '全片的转写', timing: [{ from: 0, to: 5, start: 2, end: 3 }] }
  const s = { ...source, original: '原片段的转写', cached }
  const other = organizePlan(s, '要点提炼', { range: { start: 11, end: 24 } })
  expect(other.transcribe).toBe(true)
  expect(other.hint).toContain('重新转写')
  expect(organizeJob(other).transcript).toBeUndefined()
  expect(organizeJob(organizePlan(s, '要点提炼', { range: undefined }))).toMatchObject(cached)
  const original = organizeJob(organizePlan(s, '要点提炼', { range: source.range }))
  expect(original.transcript).toBe(s.original)
  expect(original.timing).toBeUndefined()
  expect(organizeJob(organizePlan(s, '视觉收藏', { range: undefined })).transcript).toBe('')
})
