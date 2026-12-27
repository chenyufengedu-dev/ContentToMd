import { describe, expect, it } from 'vitest'
import { fromDraft, toDraft } from './draft'
import { newFrameJob, newImageJob, newJob, newTextJob } from './pipeline'

const note = {
  title: '标题',
  domainId: 1,
  tags: ['a'],
  keywords: ['k'],
  summary: '摘要',
  body: '正文',
  image_captions: [],
}

describe('草稿（F10）', () => {
  it('仅分析画面的任务未完需重选视频，整理完成后可直接恢复笔记且不补做转写', () => {
    const job = newFrameJob('演示.mp4', '要点提炼')
    expect(fromDraft(toDraft(job).data, {}).needsFile).toBe(true)
    job.draft = note
    job.frameTimes = [2]
    job.steps[0].status = 'done'
    const back = fromDraft(toDraft(job).data, {})
    expect(back.atConfirm).toBe(true)
    expect(back.job.steps).toEqual([{ id: 'organize', status: 'done' }])
  })
  it('已转写草稿保留字词偏移，不保存音频，旧草稿不补时间', () => {
    const job = newJob('分享.m4a', '音频', '要点提炼')
    job.transcript = '这是原文。'
    job.transcribedChunks = [job.transcript]
    job.timing = [{ from: 0, to: 5, start: 0, end: 2, words: [{ from: 2, to: 4, start: 0.7, end: 1.7 }] }]
    job.wavChunks = [new Blob(['声音'])]
    const { data, files } = toDraft(job)
    expect(files).toEqual([])
    expect(data.job).not.toHaveProperty('wavChunks')
    expect(fromDraft(JSON.parse(JSON.stringify(data)), {}).job.timing).toEqual(job.timing)
    delete data.job.timing
    const old = fromDraft(data, {}).job
    expect(old.timing).toBeUndefined()
    expect(old.transcript).toBe(job.transcript)
  })
  it('文字文件整理完：存下结果和确认页的修改，恢复后一模一样', () => {
    const job = newTextJob('会议记录.txt', '原文', '原文精修')
    Object.assign(job, { request: '只要决定', source: 'https://a.com', platform: '抖音', author: '小王' })
    job.steps[0].status = 'done'
    job.draft = note
    job.edits = { ...note, title: '改过的标题' }
    const { data, files } = toDraft(job)
    expect(files).toEqual([])
    const back = fromDraft(JSON.parse(JSON.stringify(data)), {})
    expect(back.job).toMatchObject({
      fileName: '会议记录.txt',
      type: '文字',
      transcript: '原文',
      request: '只要决定',
      platform: '抖音',
      edits: { title: '改过的标题' },
    })
    expect(back.atConfirm).toBe(true)
    expect(back.job.steps[0].status).toBe('done')
  })

  it('进行中、失败的步骤恢复成没开始，下次从这一步继续；时间和进度说明不存', () => {
    const job = newJob('a.mp4', '视频', '要点提炼')
    job.steps[0] = { id: 'extract', status: 'done', startedAt: 1, endedAt: 2 }
    job.steps[1] = { id: 'transcribe', status: 'failed', note: '第 2/3 段' }
    job.transcript = undefined
    const back = fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {})
    expect(back.job.steps.map((s) => s.status)).toEqual(['pending', 'pending', 'pending'])
    expect(back.atConfirm).toBe(false)
  })

  it('音视频转写完了就不再需要原文件：前两步算完成', () => {
    const job = newJob('a.mp4', '视频', '要点提炼')
    job.steps[0].status = 'done'
    job.steps[1].status = 'done'
    job.transcript = '周五见。'
    job.duration = 181
    const back = fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {})
    expect(back.job.steps.map((s) => s.status)).toEqual(['done', 'done', 'pending'])
    expect(back.needsFile).toBe(false)
  })

  it('音视频还没转写完：要重新放入原文件', () => {
    const job = newJob('a.mp4', '视频', '要点提炼')
    expect(fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {}).needsFile).toBe(true)
  })

  it('图片：每张存成单独的文件，裁剪框跟着存', () => {
    const job = newImageJob([new File(['x'], '1.png', { type: 'image/png' })], '视觉收藏')
    job.images![0].crop = { x: 1, y: 2, w: 3, h: 4 }
    job.images![0].autoCrop = null
    job.images![0].width = 330
    job.images![0].aiUrls = ['data:很长']
    const { data, files } = toDraft(job)
    expect(files.map((f) => f.name)).toEqual(['image-0'])
    const back = fromDraft(JSON.parse(JSON.stringify(data)), { 'image-0': new Blob(['x'], { type: 'image/png' }) })
    const img = back.job.images![0]
    expect(img.file.name).toBe('1.png')
    expect(img.width).toBe(330)
    expect(img.crop).toEqual({ x: 1, y: 2, w: 3, h: 4 })
    expect(img.autoCrop).toBeNull()
    expect(img.aiUrls).toBeUndefined() // 压缩版很大，不存，需要时重新生成
  })

  it('旧版草稿 JSON 里若残留 bodyImages 字段，恢复时会清掉而不污染任务对象', () => {
    const job = newTextJob('笔记.md', '![图](assets/a.png)', '导入笔记')
    job.imported = { title: '标题', tags: ['a'], keywords: [] }
    job.steps[0].status = 'done'
    job.draft = note
    const { data } = toDraft(job)
    const raw = JSON.parse(JSON.stringify(data))
    raw.job.bodyImages = [{ src: '附件/正文图片-1.png', file: {} }]
    const back = fromDraft(raw, {})
    expect('bodyImages' in back.job).toBe(false)
    expect(back.atConfirm).toBe(true)
  })
})
it('草稿恢复粘贴图、截帧裁剪和移除记录，图片本身不写进 JSON', () => {
  const job = newJob('视频.mp4', '视频', '视觉收藏')
  const file = new File(['picture'], '图.png', { type: 'image/png' })
  job.draftMedia = {
    inlineImages: [{ src: '附件/图.png', file }],
    frames: [{ file, caption: '示例', width: 100, height: 80, crop: { x: 1, y: 2, w: 50, h: 60 } }],
    removed: [1],
  }
  const { data, files } = toDraft(job)
  const restored = fromDraft(JSON.parse(JSON.stringify(data)), Object.fromEntries(files.map((f) => [f.name, f.blob])))
    .job.draftMedia
  expect(restored?.inlineImages?.[0].file.size).toBe(file.size)
  expect(restored?.frames[0].crop?.w).toBe(50)
  expect(restored?.removed).toEqual([1])
})

it('画面整理中断后重新选择视频，保留已完成的转写，完成后无需重选', () => {
  const job = newJob('a.mp4', '视频', '要点提炼')
  job.steps[0].status = job.steps[1].status = 'done'
  job.transcript = '这是一段足以直接整理但仍需要画面辅助理解的转写。'
  job.frameTimes = []
  const back = fromDraft(toDraft(job).data, {})
  expect(back.needsFile).toBe(true)
  expect(back.job.steps[1].status).toBe('done')
  job.steps[2].status = 'done'
  job.frameTimes = [1.11]
  job.draft = note
  expect(fromDraft(toDraft(job).data, {})).toMatchObject({ atConfirm: true, job: { frameTimes: [1.11] } })
})
