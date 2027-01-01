import { describe, expect, it, vi } from 'vitest'
import { SAMPLE_RATE, toWav } from './audio'
import { defaultConfig, OTHER_DOMAIN_ID, parseConfig } from './config'
import { DEFAULT_PROMPTS, resolvePrompts } from './defaultPrompts'
import visualFrames from '../prompts/_视频视觉收藏.md?raw'
import { AppError } from './errors'
import { fromDraft, toDraft } from './draft'
import { organizeJob, organizePlan } from './organize'
import {
  canUseOriginal,
  mediaSource,
  newFrameJob,
  newImageJob,
  newJob,
  newTextJob,
  runJob,
  useOriginal,
  type Job,
  type RunContext,
} from './pipeline'
import type { Fetch } from './services'
import type { UsageRecord } from './cost'

const TRANSCRIPT = '🎼读书笔记的三个重点分享给大家。第一个重点呢叫做记录问题。第二个重点呢叫做摘录线索。'
const CLEANED = '读书笔记的三个重点分享给大家。第一个重点呢叫做记录问题。第二个重点呢叫做摘录线索。'
const AI_RESULT = {
  title: '读书笔记三重点',
  domain_id: 1,
  tags: ['读书笔记'],
  keywords: ['记录问题'],
  summary: '三个重点',
  body: '### 一、记录问题\n\n摘录原句要记出处页码。',
}

/** 假服务：按地址分派，并记下各被调用了几次 */
function fakeServices(chatReplies: (() => Response)[], asrText = TRANSCRIPT) {
  const calls = { asr: 0, chat: 0, bodies: [] as unknown[], urls: [] as string[] }
  const fetch: Fetch = async (url, init) => {
    if (url.endsWith('/audio/transcriptions')) {
      calls.asr++
      return new Response(JSON.stringify({ text: asrText }))
    }
    calls.chat++
    calls.urls.push(url)
    calls.bodies.push(JSON.parse(String(init?.body)))
    return chatReplies[Math.min(calls.chat - 1, chatReplies.length - 1)]()
  }
  return { fetch, calls }
}
const chatRaw = (content: string) => () =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
const chatOk = (content: unknown) => chatRaw(JSON.stringify(content))
const chatStatus = (status: number) => () => new Response('', { status })

it('已转写的草稿无需原文件，缺文字服务时保留原话且零请求，补齐后只整理', async () => {
  const job = jobAfterExtract()
  job.steps[1].status = 'done'
  job.transcript = CLEANED
  const resumed = fromDraft(toDraft(job).data, {})
  expect(resumed.needsFile).toBe(false)
  const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
  const context = ctx(fetch)
  context.config.services.text = { baseUrl: 'https://example.invalid/v1', model: 'example', apiKey: '  ' }
  await expect(runJob(resumed.job, context)).rejects.toMatchObject({ code: 'auth' })
  expect(calls.urls).toEqual([])
  expect(resumed.job.transcript).toBe(CLEANED)
  context.config.services.text.apiKey = 'test'
  await runJob(resumed.job, context)
  expect(calls.chat).toBe(1)
  expect(calls.asr).toBe(0)
})

it('未取到画面且看图回复被截断，分段和合并摘要仍只用本次选择的看图服务', async () => {
  const job = jobAfterExtract()
  job.steps[1].status = 'done'
  job.transcript = '制图前先确认地图比例和坐标。'.repeat(90)
  const { fetch, calls } = fakeServices([
    () => Response.json({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
    chatOk(AI_RESULT),
  ])
  const context = ctx(fetch)
  context.config.services.text = { baseUrl: 'https://example.invalid/v1', model: 'example', apiKey: '' }
  context.config.services.vision.apiKey = 'test'
  context.readVideoFrames = async () => []
  await runJob(job, context)
  expect(calls.asr).toBe(0)
  expect(calls.urls.length).toBeGreaterThanOrEqual(4)
  expect(new Set(calls.urls)).toEqual(new Set([context.config.services.vision.baseUrl + '/chat/completions']))
})

it('付费转写收到损坏的响应，手动重试成功后仍保留漏计提示', async () => {
  const job = jobAfterExtract()
  job.mode = '提取内容'
  job.wavChunks = [toWav(new Int16Array(SAMPLE_RATE))]
  const fetch = vi
    .fn<Fetch>()
    .mockResolvedValueOnce(Response.json({ text: null }))
    .mockResolvedValueOnce(Response.json({ text: '会谈内容。' }))
  const c = ctx(fetch)
  c.config.services.text.apiKey = ''
  c.config.services.asr.price = { perHour: 3.6 }
  const records: UsageRecord[] = []
  c.onUsage = (r) => records.push(r)
  await expect(runJob(job, c)).rejects.toMatchObject({ code: 'bad_response' })
  await runJob(job, c)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(records.map((r) => r.cost)).toEqual([null, 0.001])
  expect(job.costMissed).toBe(true)
  expect(job.costUnknown).toBe(true)
  expect(job.draft?.body).toBe('会谈内容。')
})

it('首次成功响应格式错误、缺用量，自动重试成功也不能只展示第二次的费用', async () => {
  const job = newTextJob('会议.txt', '下周一开会。', '要点提炼')
  const { fetch, calls } = fakeServices([
    chatRaw('无法解析'),
    () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify(AI_RESULT) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1000, completion_tokens: 2000 },
      }),
  ])
  const c = ctx(fetch)
  c.config.services.text.apiKey = 'test'
  c.config.services.text.price = { input: 2, output: 4 }
  const records: UsageRecord[] = []
  await runJob(job, { ...c, onUsage: (r) => records.push(r) })
  expect(calls.chat).toBe(2)
  expect(records.map((r) => r.cost)).toEqual([null, 0.01])
  expect(job.costUnknown).toBe(true)
  expect(job.costMissed).toBe(true)
  expect(job.draft?.title).toBe(AI_RESULT.title)
})

it('误把本地收藏的草稿交给续做流程时也不会请求服务', async () => {
  const job = newTextJob('会议纪要.txt', '尚未公布的议程', '本地收藏')
  const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
  await runJob(job, ctx(fetch))
  expect(calls.urls).toEqual([])
  expect(calls.asr).toBe(0)
  expect(job.steps).toEqual([{ id: 'organize', status: 'pending' }])
  expect(job.transcript).toBe('尚未公布的议程')
})

/** “提取声音”要用 WebView 的解码器，测试里当作已完成，直接给两段音频 */
function jobAfterExtract(): Job {
  const job = newJob('读书笔记.mp4', '视频', '要点提炼')
  job.steps[0].status = 'done'
  job.wavChunks = [new Blob(['a']), new Blob(['b'])]
  return job
}

function ctx(fetch: Fetch): RunContext {
  const config = defaultConfig()
  config.services.text.apiKey = 'test'
  config.services.vision.apiKey = 'test'
  config.services.asr.apiKey = 'test'
  return {
    config,
    prompts: DEFAULT_PROMPTS,
    existingTags: [],
    fetch,
    readFile: async () => new ArrayBuffer(0),
    // 图片工具要用 WebView 的画布，测试里换成假的：AI 版本就是文件名，像素是 100×100 的白图
    toAiUrls: async (b) => [`data:fake,${(b as File).name}`],
    readPixels: async () => ({ data: new Uint8ClampedArray(100 * 100 * 4).fill(255), width: 100, height: 100 }),
    cancel: new AbortController().signal,
    onUpdate: () => {},
    sleep: async () => {},
  }
}

it('技术教程的示例路径只在本地还原，实际目录不外发，原有 local-file 不变', async () => {
  const source =
    "执行 ./install.sh --port 8080\nimport x from './utils'\n编辑 ~/.zshrc 和 /etc/nginx/nginx.conf\nlocal-file"
  const job = newTextJob('教程.txt', source + '\n私人资料 /Users/Alice/日记.md', '原文精修')
  let sent = ''
  await runJob(
    job,
    ctx(async (_, init) => {
      sent = JSON.parse(String(init?.body)).messages.at(-1).content
      return chatOk({ ...AI_RESULT, body: sent.slice(sent.indexOf('执行'), sent.indexOf('\n私人资料')) })()
    }),
  )
  expect(sent).not.toMatch(/install\.sh|utils|zshrc|nginx|Alice|日记/)
  expect(job.draft?.body).toBe(source)
})

it('反引号中的相对脚本和单词参数整体在本机还原，不把疑似文件名的后半截发出去', async () => {
  const command = '执行 `./run.sh prod`'
  const job = newTextJob('步骤.txt', command + '，查看 `/Users/A/My Notes` 和 `./合同.pdf 备份`', '原文精修')
  const { fetch, calls } = fakeServices([chatOk({ ...AI_RESULT, body: '执行 `⟦path1⟧`' })])
  await runJob(job, ctx(fetch))
  const sent = JSON.stringify(calls.bodies)
  expect(sent).toContain('执行 `⟦path1⟧`，查看 `local-file` 和 `local-file`')
  expect(sent).not.toMatch(/run\.sh|prod\b|My Notes|合同\.pdf|备份/)
  expect(job.draft?.body).toBe(command)
})

it('行内命令保留参数，示例路径在生成笔记后统一还原，参数里的私人文件仍隐藏', async () => {
  const command = '运行 `./install.sh --port 8080 --file "/Users/A B/私人 合同.pdf"` 启动'
  const job = newTextJob('配置.txt', command, '原文精修')
  const { fetch, calls } = fakeServices([
    chatOk({
      ...AI_RESULT,
      title: '运行 ⟦path1⟧',
      summary: '给 ⟦path1⟧ 设置端口',
      tags: ['⟦path1⟧'],
      keywords: ['安装', '⟦path1⟧'],
      body: '`⟦path1⟧ --port 8080`',
    }),
  ])
  await runJob(job, ctx(fetch))
  expect(calls.chat).toBe(1)
  const sent = JSON.stringify(calls.bodies)
  expect(sent).toContain('⟦path1⟧ --port 8080 --file')
  expect(sent).not.toMatch(/install\.sh|Users|私人|合同/)
  expect(job.draft).toMatchObject({
    title: '运行 ./install.sh',
    summary: '给 ./install.sh 设置端口',
    tags: ['./install.sh'],
    keywords: ['安装', './install.sh'],
    body: '`./install.sh --port 8080`',
  })
  expect(job.transcript).toBe(command)
})

it('超长转写只发一次有限的摘要材料，正文按本地规则分段，保留末句和全部原文', async () => {
  const original = '今天是一场测试。'.repeat(10000) + '最后决定延期。'
  const job = organizeJob(
    organizePlan({ type: '视频', local: false, original, media: '', body: '', images: [] }, '提取内容'),
  )
  const { fetch, calls } = fakeServices([chatOk({ title: '演示', paragraphs: [1, 2] })])
  await runJob(job, ctx(fetch))
  expect([calls.chat, calls.asr]).toEqual([1, 0])
  const sent = (calls.bodies[0] as { messages: { content: string }[] }).messages[1].content
  expect(sent.length).toBeLessThan(12500)
  expect(sent).toContain('最后决定延期。')
  expect(job.draft?.body.startsWith('今天是一场测试。'.repeat(4) + '\n\n')).toBe(true)
  expect(job.draft?.body.replaceAll('\n\n', '')).toBe(original)
})

describe('runJob', () => {
  it.each([true, false])('只发选段内的采样，转写时间回到原片（分块读取 %s）', async (blob) => {
    const job = newJob('会谈.wav', '音频', '提取内容')
    job.mediaRange = { start: 1, end: 3 }
    const wav = toWav(new Int16Array(5 * SAMPLE_RATE).fill(23000).fill(8123, SAMPLE_RATE, 3 * SAMPLE_RATE))
    const { fetch } = fakeServices([chatOk(AI_RESULT)])
    const sent: Int16Array[] = []
    const context = ctx(async (url, init) => {
      if (!url.endsWith('/audio/transcriptions')) return fetch(url, init)
      const file = (init?.body as FormData).get('file') as Blob
      sent.push(new Int16Array(await file.arrayBuffer(), 44))
      return Response.json({ text: '再见。', segments: [{ start: 0.25, end: 1.5, text: '再见。' }] })
    })
    context.readFile = () => wav.arrayBuffer()
    if (blob) context.systemAudio = { preferred: true, read: async () => wav }
    const usage: UsageRecord[] = []
    await runJob(job, { ...context, onUsage: (r) => usage.push(r) })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toHaveLength(SAMPLE_RATE * 2)
    expect(sent[0].every((s) => s === 8123)).toBe(true)
    expect(job.timing).toMatchObject([{ start: 1.25, end: 2.5 }])
    expect(usage[0]).toMatchObject({ seconds: 2 })
  })

  it('仅分析画面也按选段读取，排除两端之外的图片', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.config.services.vision.apiKey = 'test'
    const job = newFrameJob('课程.mp4', '要点提炼')
    job.mediaRange = { start: 10, end: 15 }
    context.readVideoFrames = vi.fn(async () => [9, 10, 14.9, 15].map((time) => ({ time, url: 'frame-' + time })))
    await runJob(job, context)
    expect(context.readVideoFrames).toHaveBeenCalledWith(context.cancel, job.mode, job.mediaRange)
    expect(job.frameTimes).toEqual([10, 14.9])
    expect(JSON.stringify(calls.bodies)).not.toMatch(/frame-(9|15)/)
    expect(calls.asr).toBe(0)
  })

  it('范围损坏的草稿不退回整段处理', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = jobAfterExtract()
    job.mediaRange = { start: 12, end: 10 }
    await expect(runJob(job, ctx(fetch))).rejects.toMatchObject({ code: 'rejected' })
    expect(calls.asr).toBe(0)
  })

  it('选段从草稿续做只发未完成段，原片偏移和分段偏移各加一次', async () => {
    const job = newJob('演讲.wav', '音频', '提取内容')
    job.mediaRange = { start: 2, end: 7 }
    job.steps[0].status = 'done'
    job.chunkStarts = [0, 2.5 * SAMPLE_RATE]
    job.transcribedChunks = ['开头。']
    job.timing = [{ from: 0, to: 3, start: 2.3, end: 4 }]
    const restored = fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {})
    expect(restored.needsFile).toBe(true)
    const { fetch } = fakeServices([chatOk(AI_RESULT)])
    const sent: number[] = []
    const context = ctx(async (url, init) => {
      if (!url.endsWith('/audio/transcriptions')) return fetch(url, init)
      const wav = (init?.body as FormData).get('file') as Blob
      const pcm = new Int16Array(await wav.arrayBuffer(), 44)
      sent.push(pcm.length, pcm[0], pcm[pcm.length - 1])
      return Response.json({ text: '继续。', segments: [{ start: 0.2, end: 2, text: '继续。' }] })
    })
    context.readFile = () =>
      toWav(new Int16Array(9 * SAMPLE_RATE).fill(1111).fill(8200, 4.5 * SAMPLE_RATE, 7 * SAMPLE_RATE)).arrayBuffer()
    await runJob(restored.job, context)
    expect(sent).toEqual([2.5 * SAMPLE_RATE, 8200, 8200])
    expect(restored.job.timing).toMatchObject([
      { start: 2.3, end: 4 },
      { start: 4.7, end: 6.5 },
    ])
  })

  it.each([undefined, {}])(
    '续做时按实际静音切点叠加时间，只发未转写的一段，不改变原文（旧时间数据 %j）',
    async (timing) => {
      const job = jobAfterExtract()
      Object.assign(job, { timing })
      job.transcribedChunks = ['先说。']
      job.chunkStarts = [0, 577.5 * SAMPLE_RATE]
      job.wavChunks = [new Blob(), toWav(new Int16Array(3 * SAMPLE_RATE))]
      const { fetch } = fakeServices([chatOk(AI_RESULT)])
      let calls = 0
      await runJob(
        job,
        ctx(async (url, init) => {
          if (!url.endsWith('/audio/transcriptions')) return fetch(url, init)
          calls++
          return Response.json({ text: '🎼再见。', segments: [{ start: 0.5, end: 2, text: '再见。' }] })
        }),
      )
      expect(calls).toBe(1)
      expect(job.transcript).toBe('先说。\n再见。')
      expect(job.timing).toMatchObject([{ from: 4, to: 7, start: 578, end: 579.5 }])
    },
  )
  it('重读保存配置后使用所选指令，保留通用格式和导入字体配置', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    const instruction = '优先列出可操作的步骤。'
    const font = { family: 'ctmd-font-test', name: 'Example.ttf', data: 'AA==' }
    context.config = parseConfig(
      JSON.stringify({
        ...context.config,
        interfaceFont: font.family,
        importedFonts: [font],
        promptFiles: [{ id: 'second', mode: '要点提炼', name: 'example.md', text: instruction }],
        promptFileSelections: { 要点提炼: 'second' },
        promptOverrides: { 要点提炼: '过期的另一份指令' },
      }),
    )
    expect(context.config.interfaceFont).toBe(font.family)
    expect(context.config.importedFonts).toEqual([font])
    expect(context.config.promptFileSelections?.要点提炼).toBe('second')
    context.prompts = resolvePrompts(DEFAULT_PROMPTS, context.config)
    await runJob(jobAfterExtract(), context)
    const request = calls.bodies[0] as { messages: { content: string }[] }
    expect(request.messages[0].content).toContain(instruction)
    expect(request.messages[0].content).toContain('JSON')
  })

  it('分段精修时先去除补充材料中的私人想法，再截取参考文字', async () => {
    const { fetch, calls } = fakeServices(
      [chatOk({ ...AI_RESULT, body: '一段完整的整理文字。'.repeat(400) })],
      '语音内容。'.repeat(550),
    )
    const job = jobAfterExtract()
    job.type = '音频'
    job.mode = '原文精修'
    job.supplement = '---\ncollection_thought: "私人想法' + '长'.repeat(4500) + '"\n---\n活动另行通知'
    await runJob(job, ctx(fetch))
    expect(calls.chat).toBeGreaterThan(1)
    const sent = JSON.stringify(calls.bodies)
    expect(sent.includes('私人想法')).toBe(false)
    expect(sent).toContain('活动另行通知')
  })

  it('音频精修区分要求、语音和补充材料，单独保留补充文字', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = jobAfterExtract()
    job.type = '音频'
    job.mode = '原文精修'
    job.supplement = '活动延期到周五'
    job.request = '保留原话'
    await runJob(job, ctx(fetch))
    const request = calls.bodies[0] as { messages: { content: string }[] }
    expect(request.messages[1].content).toMatch(
      /本次要求：保留原话[\s\S]*<<<材料开始>>>[\s\S]*语音转写[\s\S]*补充文字[\s\S]*活动延期到周五[\s\S]*<<<材料结束>>>/,
    )
    expect(job.transcript).not.toContain('延期')
    expect(job.draft?.body).toContain('活动延期到周五')
    expect(calls.chat).toBe(1)
  })

  it('腾讯云分段转写用真实切点定位，未填单价时避免按免费计算', async () => {
    const job = jobAfterExtract()
    job.wavChunks = [toWav(new Float32Array(32000)), toWav(new Float32Array(32000))]
    job.chunkStarts = [0, 32000]
    const replies = vi.fn(async (url: string) =>
      url.endsWith('/chat/completions')
        ? chatOk(AI_RESULT)()
        : Response.json({
            code: 0,
            flash_result: [
              {
                text: '你好。',
                sentence_list: [
                  {
                    text: '你好。',
                    start_time: 200,
                    end_time: 950,
                    word_list: [{ word: '你好', start_time: 110, end_time: 690 }],
                  },
                ],
              },
            ],
          }),
    )
    const context = ctx(replies)
    context.config.services.asr = {
      baseUrl: 'https://asr.cloud.tencent.com',
      model: '16k_zh',
      apiKey: 'test',
      secretId: 'testid',
      appId: '1250000068',
    }
    context.config.services.text.price = { input: 1, output: 2 }
    context.config.services.text.apiKey = ''
    job.mode = '提取内容'
    await runJob(job, context)
    expect(replies).toHaveBeenCalledTimes(2)
    expect(job.timing?.[1].words?.[0].start).toBeCloseTo(2.31)
    expect(job.costUnknown).toBe(true)
  })

  it('逐段转写、去掉标记，再整理成草稿；音频用完就丢掉', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = jobAfterExtract()
    await runJob(job, ctx(fetch))
    expect([calls.asr, calls.chat]).toEqual([2, 1])
    expect(job.transcript).toBe(`${CLEANED}\n${CLEANED}`)
    expect(job.draft?.title).toBe('读书笔记三重点')
    expect(job.wavChunks).toBeUndefined()
    expect(job.steps.map((s) => s.status)).toEqual(['done', 'done', 'done'])
  })

  it('整理失败后重试，只重跑整理，不重新转写（US6）', async () => {
    const { fetch, calls } = fakeServices([chatStatus(422), chatOk(AI_RESULT)])
    const job = jobAfterExtract()
    await expect(runJob(job, ctx(fetch))).rejects.toMatchObject({ code: 'rejected' })
    expect(job.steps.map((s) => s.status)).toEqual(['done', 'done', 'failed'])
    await runJob(job, ctx(fetch))
    expect([calls.asr, calls.chat]).toEqual([2, 2])
    expect(job.draft?.body).toContain('摘录原句')
  })

  it('AI 返回格式不对时自动重试 1 次', async () => {
    const { fetch, calls } = fakeServices([chatRaw('好的'), chatOk(AI_RESULT)])
    const job = jobAfterExtract()
    await runJob(job, ctx(fetch))
    expect(calls.chat).toBe(2)
    expect(job.draft?.title).toBe('读书笔记三重点')
  })

  it('连续两次缺少必填字段就停下，不无限重试', async () => {
    const { fetch, calls } = fakeServices([chatOk({ title: '缺正文' })])
    await expect(runJob(jobAfterExtract(), ctx(fetch))).rejects.toMatchObject({ code: 'format' })
    expect(calls.chat).toBe(2)
  })

  it('密钥错误不自动重试', async () => {
    const { fetch, calls } = fakeServices([chatStatus(401)])
    await expect(runJob(jobAfterExtract(), ctx(fetch))).rejects.toMatchObject({ code: 'auth' })
    expect(calls.chat).toBe(1)
  })

  it('短口播整理失败后改为提取，保留原话且不重复转写', async () => {
    const { fetch, calls } = fakeServices([chatStatus(500)], '周五见。')
    const context = ctx(fetch)
    const job = jobAfterExtract()
    await expect(runJob(job, context)).rejects.toMatchObject({ code: 'unavailable' })
    expect(job.steps[1].status).toBe('done')
    job.mode = '提取内容'
    context.config.services.text.apiKey = ''
    await runJob(job, context)
    expect(job.draft?.body).toBe('周五见。\n周五见。')
    expect([calls.asr, calls.chat]).toEqual([2, 3])
  })

  it('只有标点和音乐标记时，有画面也不把噪声当口播', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)], '🎼？！')
    const context = ctx(fetch)
    context.config.services.vision.apiKey = 'test'
    context.config.services.asr.apiKey = 'test'
    context.readVideoFrames = async () => [{ time: 2, url: 'data:image/jpeg;base64,TEST' }]
    const job = jobAfterExtract()
    await runJob(job, context)
    expect(job.transcript).toBe('')
    expect(JSON.stringify(calls.bodies)).toContain('无口播')
  })

  it('没有识别到语音时停下，不调用文字整理（方案第 8 节）', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)], '🎼嗯。')
    const err = await runJob(jobAfterExtract(), ctx(fetch)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('no_speech')
    expect(calls.chat).toBe(0)
  })
})

describe('runJob：图片', () => {
  const images = () => [
    new File(['1'], 'a.png', { type: 'image/png' }),
    new File(['2'], 'b.png', { type: 'image/png' }),
  ]

  it('多图精修按原图标序，衔接断句并保留不同条目的差异', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = newImageJob(images(), '原文精修')
    job.shareText = '分享标题'
    job.request = '保留编号'
    await runJob(job, ctx(fetch))
    const { messages } = calls.bodies[0] as { messages: { content: unknown }[] }
    expect(messages[0].content).toContain('跨图')
    expect(messages[0].content).toContain('重叠')
    expect(messages[0].content).toContain('跨图引语')
    expect(messages[0].content).toContain('谁做了什么')
    expect(messages[1].content).toEqual([
      { type: 'text', text: expect.stringContaining('分享标题') },
      { type: 'text', text: '第 1 张' },
      { type: 'image_url', image_url: { url: 'data:fake,a.png' } },
      { type: 'text', text: '第 2 张' },
      { type: 'image_url', image_url: { url: 'data:fake,b.png' } },
    ])
    expect(JSON.stringify(messages[1])).toContain('保留编号')
    expect(calls.chat).toBe(1)
  })

  it('正文放在材料内，图文用一次看图请求，要求和来源分开', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = newImageJob(images(), '要点提炼')
    job.transcript = '正文另有补充\n![图](./private.png)'
    job.request = '保留例外'
    await runJob(job, ctx(fetch))
    expect(calls.chat).toBe(1)
    const { messages } = calls.bodies[0] as { messages: { content: unknown }[] }
    expect(messages[0].content).toContain('更正')
    expect(messages[1].content).toContainEqual({
      type: 'text',
      text: expect.stringMatching(/本次要求：保留例外[\s\S]*<<<材料开始>>>[\s\S]*正文另有补充[\s\S]*<<<材料结束>>>/),
    })
    expect(JSON.stringify(messages)).not.toContain('private.png')
  })

  it('满 12 张时每张只发一次，最后几张的图注仍按原图顺序保留', async () => {
    const captions = Array.from({ length: 12 }, (_, i) => `图${i + 1}`)
    const { fetch, calls } = fakeServices([chatOk({ ...AI_RESULT, image_captions: captions })])
    const files = captions.map((name) => new File([name], `${name}.png`, { type: 'image/png' }))
    const job = newImageJob(files, '原文精修')
    const context = ctx(fetch)
    const toAiUrls = vi.fn(context.toAiUrls)
    await runJob(job, { ...context, toAiUrls })
    expect(toAiUrls.mock.calls.map((args) => args[2])).toEqual(Array(12).fill(1))
    expect(calls.chat).toBe(1)
    expect(job.draft?.image_captions).toEqual(captions)
  })

  it('长图分段共用原图序号，提取后仍按原图核对，给后面的图片留出名额', async () => {
    const { fetch, calls } = fakeServices([chatOk({ image_texts: ['上文接下文', '尾页'] })])
    const job = newImageJob(images(), '提取内容')
    job.transcript = '只给其他模式的帖子正文'
    const budgets: number[] = []
    await runJob(job, {
      ...ctx(fetch),
      toAiUrls: async (file, _region, limit) => {
        budgets.push(limit)
        return file === job.images?.[0].file ? ['上', '下'] : ['末']
      },
    })
    expect(budgets).toEqual([11, 10])
    expect(JSON.stringify(calls.bodies)).not.toContain(job.transcript)
    expect(calls.chat).toBe(1)
    expect(JSON.stringify(calls.bodies)).toContain('第 1 张，第 2/2 段')
    expect(job.draft?.body).toBe('### 第 1 张\n\n上文接下文\n\n### 第 2 张\n\n尾页')
    expect(job.draft?.image_texts).toEqual(['上文接下文', '尾页'])
  })

  it.each([{ pieces: ['展期到周五', '周六撤展'] }, { pieces: ['展期到周五', '', null, '周六撤展'] }])(
    '单张长图按段返回时按序合为一张，空槽不占正文，只请求和记账一次（%j）',
    async ({ pieces }) => {
      const { fetch, calls } = fakeServices([chatOk({ image_texts: pieces, body: '' })])
      const job = newImageJob([images()[0]], '提取内容')
      const onUsage = vi.fn()
      await runJob(job, { ...ctx(fetch), onUsage, toAiUrls: async () => pieces.map((_, i) => '图段' + i) })
      expect(calls.chat).toBe(1)
      expect(onUsage).toHaveBeenCalledOnce()
      expect(job.draft?.body).toBe('展期到周五\n\n周六撤展')
      expect(job.draft?.image_texts).toEqual(['展期到周五\n\n周六撤展'])
    },
  )

  it('多张原图按段返回且没有合并正文时，不猜测每段归属', async () => {
    const { fetch, calls } = fakeServices([chatOk({ image_texts: ['展期', '撤展', '票价'], body: '' })])
    const job = newImageJob(images(), '提取内容')
    const context = {
      ...ctx(fetch),
      toAiUrls: async (file: Blob) => (file === job.images?.[0].file ? ['上', '下'] : ['末']),
    }
    await expect(runJob(job, context)).rejects.toMatchObject({ code: 'bad_response' })
    expect(calls.chat).toBe(1)
    expect(job.draft).toBeUndefined()
  })

  it('长图按段返回的说明和裁剪框不能错配到下一张原图', async () => {
    const { fetch } = fakeServices([
      chatOk({
        ...AI_RESULT,
        image_captions: ['上半段', '下半段', '另一张图'],
        image_regions: Array(3).fill([0, 0, 1, 0.7]),
      }),
    ])
    const job = newImageJob(images(), '原文精修')
    await runJob(job, {
      ...ctx(fetch),
      toAiUrls: async (file) => (file === job.images?.[0].file ? ['上', '下'] : ['末']),
    })
    expect(job.draft?.image_captions).toEqual([])
    expect(job.images?.map((img) => img.crop)).toEqual([null, null])
  })

  it('每张图都明确返回空文字时不把模型说明当成正文，也不重复请求', async () => {
    const { fetch, calls } = fakeServices([chatOk({ body: '没有文字', image_texts: ['', ''] })])
    await expect(runJob(newImageJob(images(), '提取内容'), ctx(fetch))).rejects.toMatchObject({ code: 'no_text' })
    expect(calls.chat).toBe(1)
  })

  it('逐图文字已齐时，缺少重复正文和标题也能一次完成', async () => {
    const { fetch, calls } = fakeServices([chatOk({ image_texts: ['', '正文只有第二张'] })])
    const job = newImageJob(images(), '提取内容')
    await runJob(job, ctx(fetch))
    expect(calls.chat).toBe(1)
    expect(job.draft?.title).toBe('正文只有第二张')
    expect(job.draft?.body).toBe('### 第 2 张\n\n正文只有第二张')
  })

  it.each([{}, { image_texts: ['甲'] }])('逐图文字缺失或不齐时保留合并正文，不错配给第一张图（%j）', async (fields) => {
    const { fetch, calls } = fakeServices([chatOk({ ...AI_RESULT, body: '甲和乙的文字', ...fields })])
    const job = newImageJob(images(), '提取内容')
    await runJob(job, ctx(fetch))
    expect(calls.chat).toBe(1)
    expect(job.draft?.body).toBe('甲和乙的文字')
    expect(job.draft?.image_texts).toEqual([])
  })

  it('空字符串以外的无效项不能充当无字图的占位', async () => {
    const { fetch, calls } = fakeServices([chatOk({ image_texts: ['收据', null], body: '  ' })])
    await expect(runJob(newImageJob(images(), '提取内容'), ctx(fetch))).rejects.toMatchObject({ code: 'bad_response' })
    expect(calls.chat).toBe(1)
  })

  it.each(['新建', '库内重做'])('%s时缺一张图的文字且没有合并正文，不自动重发，手动重试可补齐', async (entry) => {
    const source = {
      type: '图片',
      local: true,
      body: '原来保存的正文',
      original: '',
      media: '',
      images: images(),
    } as const
    const job =
      entry === '新建' ? newImageJob(source.images, '提取内容') : organizeJob(organizePlan(source, '提取内容'))
    const { fetch, calls } = fakeServices([
      chatOk({ image_texts: ['上课时间'], body: '' }),
      chatOk({ image_texts: ['上课时间', '延期通知'] }),
    ])
    const onUsage = vi.fn()
    const context = { ...ctx(fetch), onUsage }
    await expect(runJob(job, context)).rejects.toMatchObject({
      code: 'bad_response',
      message: '部分图片的识别结果缺失，请重试。',
    })
    expect(calls.chat).toBe(1)
    expect(onUsage).toHaveBeenCalledOnce()
    expect(job.draft).toBeUndefined()
    expect(job.steps.at(-1)?.status).toBe('failed')
    await runJob(job, context)
    expect(calls.chat).toBe(2)
    expect(onUsage).toHaveBeenCalledTimes(2)
    expect(job.draft?.body).toBe('### 第 1 张\n\n上课时间\n\n### 第 2 张\n\n延期通知')
  })

  it('读取图片 → 看图整理；图片按顺序作为看图服务的输入', async () => {
    const result = { ...AI_RESULT, image_captions: ['首页', '详情'], image_regions: [[0, 0.1, 1, 0.8]] }
    const { fetch, calls } = fakeServices([chatOk(result)])
    const job = newImageJob(images(), '视觉收藏')
    await runJob(job, ctx(fetch))
    expect(job.steps.map((s) => [s.id, s.status])).toEqual([
      ['read', 'done'],
      ['organize', 'done'],
    ])
    expect(calls.asr).toBe(0)
    expect(calls.urls[0]).toContain('/chat/completions')
    const body = calls.bodies[0] as { messages: { content: unknown }[] }
    expect(String(body.messages[0].content)).toContain('## 整理方式：视觉收藏')
    const parts = body.messages[1].content as { type: string; image_url?: { url: string } }[]
    expect(parts.filter((p) => p.type === 'image_url').map((p) => p.image_url!.url)).toEqual([
      'data:fake,a.png',
      'data:fake,b.png',
    ])
    expect(job.draft?.image_captions).toEqual(['首页', '详情'])
  })

  it('整理完按 AI 给的主体区域算出自动裁剪框；没有区域的图只去纯色边', async () => {
    const result = { ...AI_RESULT, image_regions: [[0, 0.1, 1, 0.8]] }
    const { fetch } = fakeServices([chatOk(result)])
    const job = newImageJob(images(), '视觉收藏')
    await runJob(job, ctx(fetch))
    // 假像素是整张白图：第一张按区域裁到 y 10～90，再去纯色边时整块都是纯色，保持区域，上下各留 2 像素；第二张不用裁
    expect(job.images?.map((i) => i.autoCrop)).toEqual([{ x: 0, y: 8, w: 100, h: 84 }, null])
    expect(job.images?.map((i) => i.crop)).toEqual([{ x: 0, y: 8, w: 100, h: 84 }, null])
  })

  it('图片类型默认用看图服务的配置', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const c = ctx(fetch)
    c.config.services.vision.baseUrl = 'https://vision.example.com/v1'
    await runJob(newImageJob(images(), '要点提炼'), c)
    expect(calls.urls[0]).toBe('https://vision.example.com/v1/chat/completions')
  })

  it('每次调用记一笔费用：转写免费，整理按用量估算，加到这一条的花费上（F14）', async () => {
    const usage = { prompt_tokens: 2000, completion_tokens: 1000 }
    const withUsage = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(AI_RESULT) }, finish_reason: 'stop' }],
          usage,
        }),
      )
    const { fetch } = fakeServices([withUsage])
    const job = jobAfterExtract()
    const c = ctx(fetch)
    c.config.services.text.apiKey = 'sk-test'
    c.config.services.text.price = { input: 2, output: 8 }
    const records: UsageRecord[] = []
    await runJob(job, { ...c, onUsage: (r) => records.push(r) })
    expect(records.map((r) => r.service)).toEqual(['asr', 'asr', 'text'])
    expect(records.slice(0, 2).map((r) => r.cost)).toEqual([0, 0])
    expect(records[2]).toMatchObject({ model: 'deepseek-flash', tokens: usage, item: '读书笔记.mp4' })
    expect(records[2].keyId).toHaveLength(8)
    expect(records[2].cost).toBeCloseTo((2000 * 2 + 1000 * 8) / 1e6, 10)
    // 转写没有按 tokens 的价格，不影响这一条的花费
    expect(job.cost).toBeCloseTo(records[2].cost!, 10)
    expect(job.costUnknown).toBeFalsy()
  })

  it('转写按音频时长和用户填的每小时价格算钱，计入这一条的花费（F14）', async () => {
    const withUsage = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(AI_RESULT) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1000, completion_tokens: 1000 },
        }),
      )
    const { fetch } = fakeServices([withUsage])
    const job = jobAfterExtract()
    // 两段各 60 秒的 16kHz 单声道 WAV
    const wav60 = new Blob([new Uint8Array(44 + 16000 * 2 * 60)])
    job.wavChunks = [wav60, wav60]
    const c = ctx(fetch)
    c.config.services.asr.apiKey = 'sk-asr'
    c.config.services.asr.price = { perHour: 3.6 }
    c.config.services.text.apiKey = 'sk-test'
    c.config.services.text.price = { input: 2, output: 8 }
    const records: UsageRecord[] = []
    await runJob(job, { ...c, onUsage: (r) => records.push(r) })
    const asr = records.filter((r) => r.service === 'asr')
    expect(asr.map((r) => r.seconds)).toEqual([60, 60])
    expect(asr[0].cost).toBeCloseTo(0.06, 10)
    // 转写 0.12 元 + 整理 (1000 × 2 + 1000 × 8) / 1e6
    expect(job.cost).toBeCloseTo(0.12 + 0.01, 10)
    expect(job.costUnknown).toBeFalsy()
  })

  it('转写没填价格（比如免费模型）：不算钱也不算“不知道”，整理填了价格这一条就有花费', async () => {
    const withUsage = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(AI_RESULT) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1000, completion_tokens: 1000 },
        }),
      )
    const { fetch } = fakeServices([withUsage])
    const job = jobAfterExtract()
    const c = ctx(fetch)
    c.config.services.text.apiKey = 'sk-test'
    c.config.services.text.price = { input: 2, output: 8 }
    await runJob(job, c)
    expect(job.cost).toBeCloseTo(0.01, 10)
    expect(job.costUnknown).toBeFalsy()
  })

  it('没填价格：只记用量和次数，这一条的花费不知道（F14）', async () => {
    const { fetch } = fakeServices([chatOk(AI_RESULT)])
    const job = jobAfterExtract()
    const records: UsageRecord[] = []
    await runJob(job, { ...ctx(fetch), onUsage: (r) => records.push(r) })
    expect(records.map((r) => r.cost)).toEqual([0, 0, null])
    expect(job.cost).toBeUndefined()
    expect(job.costUnknown).toBe(true)
  })

  it('整理时 429：自动等一会儿再试，成功后不用用户点重试（方案第 8 节）', async () => {
    const { fetch, calls } = fakeServices([chatStatus(429), chatOk(AI_RESULT)])
    const job = newTextJob('会议记录.txt', '决定下周上线', '原文精修')
    const notes: (string | undefined)[] = []
    const c = { ...ctx(fetch), sleep: async () => {}, onUpdate: () => notes.push(job.steps[0].note) }
    await runJob(job, c)
    expect(calls.chat).toBe(2)
    expect(notes).toContain('请求受限，5 秒后自动重试。')
    expect(job.steps[0].note).toBeUndefined()
    expect(job.draft?.title).toBe('读书笔记三重点')
  })

  it('服务临时故障、返回空白时自动再试，每次有用量的调用都记账', async () => {
    const blank = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: ' ' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 7 },
        }),
      )
    const { fetch, calls } = fakeServices([chatStatus(503), blank, chatOk(AI_RESULT)])
    const job = newTextJob('会议记录.txt', '决定下周上线', '原文精修')
    const notes: (string | undefined)[] = []
    const records: UsageRecord[] = []
    await runJob(job, {
      ...ctx(fetch),
      onUpdate: () => notes.push(job.steps[0].note),
      onUsage: (r) => records.push(r),
    })
    expect(calls.chat).toBe(3)
    expect(notes).toContain('服务繁忙，正在重试')
    expect(records.map((r) => r.tokens?.prompt_tokens)).toEqual([7, undefined])
  })

  it('请求发出后取消，标明花费可能没算全；还没发出就取消时不标', async () => {
    for (const sent of [true, false]) {
      const abort = new AbortController()
      const job = newTextJob('会议记录.txt', '决定下周上线', '原文精修')
      const context = {
        ...ctx(async () => {
          abort.abort()
          return new Promise<Response>(() => {})
        }),
        cancel: abort.signal,
      }
      if (!sent) abort.abort()
      await expect(runJob(job, context)).rejects.toMatchObject({ code: 'cancelled' })
      expect(!!job.costMissed).toBe(sent)
    }
  })

  it('文字文件：只有整理一步，原文和本次要求都发给 AI（F07、F04）', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = newTextJob('会议记录.txt', '决定下周上线', '原文精修')
    job.request = '只保留决定事项'
    await runJob(job, ctx(fetch))
    expect(job.steps.map((s) => s.id)).toEqual(['organize'])
    expect(job.transcript).toBe('决定下周上线')
    const user = (calls.bodies[0] as { messages: { content: string }[] }).messages[1].content
    expect(user).toContain('本次要求：只保留决定事项')
    expect(user).toContain('<<<材料开始>>>\n决定下周上线')
    expect(job.draft?.title).toBe('读书笔记三重点')
  })

  it('PDF / Word（文档）：来源标成“文档”，不当成语音转写（F15、F16）', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = newTextJob('合同.pdf', '第一条 甲方', '原文精修', '文档')
    await runJob(job, ctx(fetch))
    expect(job.type).toBe('文档')
    const user = (calls.bodies[0] as { messages: { content: string }[] }).messages[1].content
    expect(user).toContain('文档（合同.pdf）')
    expect(user).not.toContain('语音转写')
  })

  it('提取内容：图片按导入顺序写入正文，没有文字的那张留空；选区只影响识别范围', async () => {
    const result = {
      ...AI_RESULT,
      summary: '',
      body: '这段是整理结果，不应该出现在提取正文里',
      image_captions: ['聊天截图', '白板'],
      image_texts: ['第一条消息\n第二条消息', ''],
      image_regions: [],
    }
    const { fetch, calls } = fakeServices([chatOk(result)])
    const area = { x: 10, y: 20, w: 60, h: 30 }
    const job = newImageJob(
      [
        { file: new File(['1'], '聊天.png', { type: 'image/png' }), region: area },
        { file: new File(['2'], '白板.png', { type: 'image/png' }) },
      ],
      '提取内容',
    )
    const seen: unknown[] = []
    await runJob(job, {
      ...ctx(fetch),
      toAiUrls: async (b, crop) => {
        seen.push(crop ?? null)
        return [`data:fake,${(b as File).name}`]
      },
    })
    expect(seen).toEqual([area, null])
    expect(job.draft?.body).toBe('### 第 1 张\n\n第一条消息\n第二条消息')
    expect(job.draft?.summary).toBe('')
    expect(job.images?.map((i) => i.crop)).toEqual(job.images?.map((i) => i.region ?? null))
    expect(calls.chat).toBe(1)
  })

  it('提取内容：配了文字服务时，AI 只补标题和分段，正文一字不改', async () => {
    const { fetch, calls } = fakeServices([chatOk({ ...AI_RESULT, body: '改写过的正文', paragraphs: [1, 3, 4] })])
    const job = jobAfterExtract()
    job.mode = '提取内容'
    job.supplement = '不参与提取的活动简介'
    const c = ctx(fetch)
    c.config.services.text.apiKey = 'sk-test'
    await runJob(job, c)
    expect(JSON.stringify(calls.bodies)).not.toContain(job.supplement)
    expect(calls.chat).toBe(1)
    expect(job.draft?.title).toBe(AI_RESULT.title)
    expect(job.draft?.tags).toEqual(AI_RESULT.tags)
    expect(job.draft?.body).toBe(
      '读书笔记的三个重点分享给大家。第一个重点呢叫做记录问题。\n\n第二个重点呢叫做摘录线索。\n\n读书笔记的三个重点分享给大家。第一个重点呢叫做记录问题。第二个重点呢叫做摘录线索。',
    )
    expect(job.draft?.body.replace(/\s/g, '')).toBe(`${CLEANED}${CLEANED}`)
  })

  it('提取内容：没配文字服务时，视频把转写直接放进草稿', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const job = jobAfterExtract()
    job.mode = '提取内容'
    const context = ctx(fetch)
    context.config.services.text.apiKey = ''
    await runJob(job, context)
    expect(calls.chat).toBe(0)
    expect(job.draft).toMatchObject({ body: `${CLEANED}\n${CLEANED}`, summary: '', tags: [], keywords: [] })
  })

  it('视频提取复用已存转写，只按原文位置分段，不合并跨行数字或拆开网址', async () => {
    const original = '周一收10\n20件待处理。We need\nmore。见 https://example.org/b?id=10。'
    const plan = organizePlan({ type: '视频', local: false, body: '', original, media: '', images: [] }, '提取内容')
    const job = organizeJob(plan)
    const { fetch, calls } = fakeServices([chatOk({ title: '周报', paragraphs: [1, 5] })])
    await runJob(job, ctx(fetch))
    expect(calls.chat).toBe(1)
    expect(calls.asr).toBe(0)
    expect(JSON.stringify(calls.bodies)).toContain('[5] 见 https://example.org/b?id=10。')
    expect(job.draft?.body).toBe('周一收10\n20件待处理。We need\nmore。\n\n见 https://example.org/b?id=10。')
    expect(job.transcript).toBe(original)
  })

  it.each([
    ['!', '本机文件：/Users/alice/私下资料/考勤.xlsx', '本机文件：local-file'],
    ['!', 'File:/Users/alice/私下资料/考勤.xlsx', 'local-file'],
    ['!', 'D:\\私下资料\\考勤.xlsx', 'local-file'],
    ['!', 'PDF=/Users/alice/私下资料/考勤.xlsx', 'PDF=local-file'],
    ['!', 'File=D:\\私下资料\\考勤.xlsx', 'File=local-file'],
    ['?', '本机文件=/Users/alice/私下资料/考勤.xlsx', '本机文件=local-file'],
  ])('视频提取中网址后紧接本机路径时仍从发送副本中隐藏（%s%s）', async (end, file, hidden) => {
    const original = '官网是https://example.org' + end + file + '。'
    const plan = organizePlan({ type: '视频', local: false, body: '', original, media: '', images: [] }, '提取内容')
    const job = organizeJob(plan)
    const { fetch, calls } = fakeServices([chatOk({ title: '活动材料', paragraphs: [1, 2] })])
    await runJob(job, ctx(fetch))
    const sent = JSON.stringify(calls.bodies)
    expect(sent).not.toMatch(/alice|私下资料|考勤\.xlsx/)
    expect(sent).toContain('[1] 官网是https://example.org' + end)
    expect(sent).toContain('[2] ' + hidden + '。')
    expect(job.draft?.body).toBe(original.replace(end, end + '\n\n'))
    expect(job.transcript).toBe(original)
  })
})
it('长文一段失败后不再开始新的段，已经在跑的做完并留下结果', async () => {
  const job = newTextJob('long.md', '这一段是需要保留的会议记录。\n\n'.repeat(900), '原文精修')
  let sent = 0
  const fetch: Fetch = async () => {
    if (++sent === 1) return chatStatus(422)()
    await new Promise((resolve) => setTimeout(resolve, 5))
    return chatOk({ ...AI_RESULT, body: '会议记录'.repeat(700) })()
  }
  await expect(runJob(job, ctx(fetch))).rejects.toMatchObject({ code: 'rejected' })
  expect(sent).toBe(3)
  expect(Object.keys(job.chunkResults ?? {})).toEqual(['1', '2'])
})

describe('导入长笔记只补信息', () => {
  async function material(body: string) {
    const job = newTextJob('本机文件.md', body, '导入笔记')
    job.imported = { title: '原题', tags: ['原标签'], keywords: [], collectionThought: '个人想法' }
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    await runJob(job, ctx(fetch))
    expect(calls.urls).toHaveLength(1)
    expect(job.draft?.body === body && job.transcript === body).toBe(true)
    expect(job.draft).toMatchObject({ title: '原题', collectionThought: '个人想法' })
    expect(job.draft?.tags).toContain('原标签')
    expect(JSON.stringify(calls.bodies)).not.toMatch(/个人想法|本机文件|私密目录/)
    const [request] = calls.bodies as { messages: { content: string }[] }[]
    const sent = request.messages[1].content.split('<<<材料开始>>>\n')[1].split('\n<<<材料结束>>>')[0]
    expect(sent.length).toBeLessThanOrEqual(12000)
    return sent
  }

  it('一万二千字以内完整读取，包括旧截断点之后的变更', async () => {
    const body = '记录'.repeat(5998) + '计划作废'
    expect((await material(body)) === body).toBe(true)
  })

  it('中间补充的入场资格与开头的免费说明一起入选', async () => {
    const log = '按计划核对场地物资。'.repeat(1000)
    const sent = await material('全员免费入场。' + log + '只有持票者能入场。' + log + '结束。')
    expect(sent).toMatch(/^全员免费入场。.*只有持票者能入场。.*结束。$/s)
  })

  it('首尾、各节开头和中途更正按原顺序入选，先处理完整的本机引用', async () => {
    const log = '按照原先的安排进行场地测试。\n'.repeat(420)
    const body = [
      '开场',
      log,
      '## 北区\n北区只开放一层。',
      log,
      '更正：活动改到周日。',
      log,
      '## 南区\n南门有台阶。',
      log,
      '![路线][图]\n\n[图]: /私密目录/路线.png',
      '完稿',
    ].join('\n\n')
    const sent = await material(body)
    expect(sent).toMatch(
      /^开场.*## 北区.*北区只开放一层。.*更正：活动改到周日。.*## 南区.*南门有台阶。.*local-file.*完稿$/s,
    )
    expect(sent).toContain('省略')
  })

  it('超过五万字且没有换行也能读到中间的决定，不切坏表情', async () => {
    const body = '前言。' + '当天晴🌤。'.repeat(5400) + '最终决定仅开放东楼。' + '记录🌳。'.repeat(12000) + '尾声'
    const sent = await material(body)
    expect(sent).toMatch(/^前言。.*最终决定仅开放东楼。.*尾声$/s)
    expect(sent).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it('硬切处的更正和后一句一起保留', async () => {
    const change = '更正：活动延期至周日。'
    const body = '甲'.repeat(9359) + change + '乙'.repeat(28000)
    expect((await material(body)).includes(change)).toBe(true)
  })

  it('取到决定时不把前面的否定词切掉', async () => {
    const sent = await material('甲'.repeat(7479) + '不取消活动。' + '乙'.repeat(20000))
    expect(sent.includes('不取消活动。')).toBe(true)
  })

  it('优先保留各章开头和上一章结尾', async () => {
    const sections = Array.from({ length: 5 }, (_, i) =>
      ['## 章节' + i, '开场' + i + '。', '本日的天气情况和场地信息。'.repeat(200), '结尾' + i + '。'].join('\n'),
    )
    const sent = await material(sections.join('\n\n'))
    sections.forEach((_, i) => {
      expect(sent.includes('开场' + i + '。')).toBe(true)
      expect(sent.includes('结尾' + i + '。')).toBe(true)
    })
  })

  it('旧截断点之后的特殊文件链接也要先隐藏路径', async () => {
    const body = [
      '甲'.repeat(28000),
      '![图](/私密目录/图(1).png)',
      '[资料](file:///私密目录/会(2).pdf)',
      '<img src="/私密目录/图.png" height="120">',
      '[[私密目录/文件.md]]',
      '[原网页](https://example.com/a(b))',
    ].join('\n\n')
    const sent = await material(body)
    expect(sent.includes('https://example.com/a(b)')).toBe(true)
  })

  it('章节多时缩短各章摘录，让靠后的章节也能读到标题和首段', async () => {
    const body = Array.from({ length: 60 }, (_, i) =>
      ['## 第' + i + '节', '该节主题为样本' + i + '。', '气象记录。'.repeat(200)].join('\n\n'),
    ).join('\n\n')
    const sent = await material(body)
    expect(sent.match(/^## 第\d+节\n\n该节主题为样本\d+。/gm)).toHaveLength(60)
  })

  it.each([12001, 50000, 50001, 100000])('%i 字的极端长句仍保留首尾，不截断汉字', async (length) => {
    const body = ('首' + '𠮷'.repeat(Math.floor((length - 2) / 2))).padEnd(length - 1, '字') + '末'
    const sent = await material(body)
    expect(sent.startsWith('首') && sent.endsWith('末')).toBe(true)
    expect(sent).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it('没有文字服务时不调用模型，保留完整原文', async () => {
    const body = '原稿'.repeat(50000)
    const job = newTextJob('稿.md', body, '导入笔记')
    const { fetch, calls } = fakeServices([])
    const context = ctx(fetch)
    context.config.services.text.apiKey = ''
    await runJob(job, context)
    expect(calls.urls).toEqual([])
    expect(job.draft?.body === body).toBe(true)
  })
})

describe('AI 失败时先用原文', () => {
  const failed = async (job: Job, status = 402) => {
    const context = ctx(async () => chatStatus(status)())
    context.config.services.text.apiKey = 'sk-test'
    await expect(runJob(job, context)).rejects.toBeInstanceOf(AppError)
    return job
  }

  it('提取内容：标题用文件名，正文一字不改，领域为其他', async () => {
    const job = await failed(newTextJob('会议记录.txt', '\n第一行。\n\n第二行。\n', '提取内容'))
    expect(canUseOriginal(job)).toBe(true)
    useOriginal(job)
    expect(job.draft).toMatchObject({
      title: '会议记录',
      domainId: OTHER_DOMAIN_ID,
      body: '第一行。\n\n第二行。',
      tags: [],
    })
    expect(job.steps.every((s) => s.status === 'done')).toBe(true)
  })

  it('导入笔记：保留笔记自带的标题和标签，正文首尾空行也不动', async () => {
    const job = newTextJob('a.md', '\n正文\n', '导入笔记')
    job.imported = { title: '自己的标题', tags: ['旧标签'], keywords: [], collectionThought: '准备复盘' }
    await failed(job)
    useOriginal(job)
    expect(job.draft).toMatchObject({
      title: '自己的标题',
      tags: ['旧标签'],
      collectionThought: '准备复盘',
      body: '\n正文\n',
    })
  })

  it('要靠 AI 写正文、看图，或还没转写完时没有这个选择', async () => {
    expect(canUseOriginal(newTextJob('a.txt', '正文', '要点提炼'))).toBe(false)
    expect(canUseOriginal(newImageJob([new File(['1'], 'a.png')], '提取内容'))).toBe(false)
    const media = jobAfterExtract()
    media.mode = '提取内容'
    media.transcript = '只转写了一半'
    expect(canUseOriginal(media)).toBe(false)
  })
})

it('分段转写失败后只重试未完成的音频段', async () => {
  const job = jobAfterExtract()
  const calls: number[] = []
  let fail = true
  const fetch: Fetch = async (url, init) => {
    if (!url.endsWith('/audio/transcriptions')) return chatOk(AI_RESULT)()
    const file = (init?.body as FormData).get('file') as Blob
    const part = (await file.text()) === 'a' ? 1 : 2
    calls.push(part)
    if (part === 2 && fail) return chatStatus(422)()
    return new Response(JSON.stringify({ text: part === 1 ? CLEANED : '这是转写得到的第二部分。' }))
  }
  await expect(runJob(job, ctx(fetch))).rejects.toMatchObject({ code: 'rejected' })
  fail = false
  await runJob(job, ctx(fetch))
  expect(calls).toEqual([1, 2, 2])
  expect(job.transcript).toBe(CLEANED + '\n这是转写得到的第二部分。')
})
it('视频解码失败后，用系统提取的音频继续转写和整理', async () => {
  const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
  const fallbackAudio = new ArrayBuffer(16)
  const readFallbackAudio = vi.fn().mockResolvedValue(fallbackAudio)
  const samples = new Float32Array([0.5, -0.5])
  vi.stubGlobal(
    'AudioContext',
    class {
      async decodeAudioData(bytes: ArrayBuffer) {
        if (bytes !== fallbackAudio) throw new Error('MOV audio track unavailable')
        return { duration: 1 }
      }
      async close() {}
    },
  )
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      destination = {}
      createBufferSource() {
        return { connect() {}, start() {} }
      }
      async startRendering() {
        return { getChannelData: () => samples }
      }
    },
  )
  const job = newJob('测试.mov', '视频', '要点提炼')
  try {
    await runJob(job, { ...ctx(fetch), systemAudio: { read: readFallbackAudio, preferred: false } })
  } finally {
    vi.unstubAllGlobals()
  }
  expect(readFallbackAudio).toHaveBeenCalledTimes(1)
  expect(calls.asr).toBe(1)
  expect(job.transcript).toBe(CLEANED)
  expect(job.draft?.title).toBe(AI_RESULT.title)
})

it('区分实际输入、没有选到画面、手动收藏和未使用的补充文字', () => {
  const job = jobAfterExtract()
  job.transcript = ''
  job.frameTimes = [0]
  expect(mediaSource(job)).toBe('视频画面')
  job.supplement = '补充说明'
  expect(mediaSource(job)).toBe('视频画面与补充文字')
  job.frameTimes = []
  job.mode = '视觉收藏'
  expect(mediaSource(job)).toBe('手动收藏（含补充文字）')
  job.transcript = '口播'
  expect(mediaSource(job)).toBe('语音与补充文字（未选到画面）')
  job.mode = '提取内容'
  job.frameTimes = undefined
  expect(mediaSource(job)).toBe('语音转写')
})

describe('视频视觉收藏', () => {
  it('视频有画面但读不到音轨时，不调用服务，直接生成可编辑的说明', async () => {
    const job = newJob('网页动效.mp4', '视频', '视觉收藏')
    const { fetch, calls } = fakeServices([])
    vi.stubGlobal(
      'AudioContext',
      class {
        decodeAudioData = vi.fn().mockRejectedValue(new Error('no audio track'))
        close = vi.fn().mockResolvedValue(undefined)
      },
    )
    try {
      await runJob(job, { ...ctx(fetch), videoHasPicture: Promise.resolve(true) })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(job.steps.every((step) => step.status === 'done')).toBe(true)
    expect(job.draft).toMatchObject({ title: '网页动效', body: '' })
    expect(calls.asr + calls.chat).toBe(0)
  })

  it.each(['有说话内容', '没识别到说话', '转写服务出错'] as const)(
    '%s 时按实际结果进入笔记或报错',
    async (scenario) => {
      const job = jobAfterExtract()
      job.mode = '视觉收藏'
      const { fetch, calls } = fakeServices([chatOk(AI_RESULT)], scenario === '有说话内容' ? TRANSCRIPT : '🎼')
      const context = ctx(scenario === '转写服务出错' ? chatStatusFetch : fetch)
      context.config.services.asr.apiKey = 'test'
      context.config.services.text.apiKey = 'test'
      if (scenario === '转写服务出错') {
        await expect(runJob(job, context)).rejects.toMatchObject({ code: 'unavailable' })
        expect(job.draft).toBeUndefined()
      } else {
        await runJob(job, context)
        expect(job.draft?.body).toBe(
          scenario === '有说话内容' ? '> 以下文字根据视频里的说话内容整理。\n\n' + AI_RESULT.body : '',
        )
        expect(calls.chat).toBe(scenario === '有说话内容' ? 1 : 0)
        if (calls.chat) {
          const system = (calls.bodies[0] as { messages: { content: string }[] }).messages[0].content
          expect(system).toContain('只收到语音转写')
          expect(system).not.toContain('按 3～6 个类别')
        }
      }
    },
  )
})

const chatStatusFetch: Fetch = async () => chatStatus(503)()

it('流式回复中途断开，不把半截 JSON 当作模型格式问题重新发送', async () => {
  const fetch = vi.fn(
    async () =>
      new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '{"title":' } }] }) + '\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
  )
  await expect(runJob(newTextJob('材料.txt', '测试材料', '要点提炼'), ctx(fetch))).rejects.toMatchObject({
    code: 'network',
  })
  expect(fetch).toHaveBeenCalledOnce()
})

it('默认要点提炼去掉重复总标题，开场反问不单独占一节，指定问答时保留原样', async () => {
  const title = '卡片阴影的做法'
  const method = '### 叠加多层阴影\n\n根据卡片大小调整。'
  const body = `# ${title}\n\n### 为什么单层阴影显得生硬？\n\n${method}`
  const { fetch, calls } = fakeServices([chatOk({ ...AI_RESULT, title, body })])
  const job = newTextJob('教程.txt', '单层阴影显得生硬，可以叠加多层阴影。', '要点提炼')
  await runJob(job, ctx(fetch))
  expect(job.draft?.body).toBe(`为什么单层阴影显得生硬？\n\n${method}`)
  const custom = newTextJob('教程.txt', '单层阴影显得生硬，可以叠加多层阴影。', '要点提炼')
  custom.request = '按问答整理'
  await runJob(custom, ctx(fetch))
  expect(custom.draft?.body).toBe(body)
  expect(calls.chat).toBe(2)
})

it('非教程的标题只去重，保留实质问答和分歧', async () => {
  const title = '社区讨论'
  const content = '### 周末开放吗？\n\n有人建议开放，也有人担心人手不足。尚未决定。'
  const { fetch } = fakeServices([
    chatOk({ ...AI_RESULT, title, body: '# ' + title + '\n\n### ' + title + '\n\n' + content }),
  ])
  const job = newTextJob('讨论.txt', content, '要点提炼')
  await runJob(job, ctx(fetch))
  expect(job.draft?.body).toBe(content)
})

describe('视频画面', () => {
  it('重试未完成的转写时若密钥已移除，不发声音，保留已转写片段', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.config.services.asr.apiKey = ''
    const job = jobAfterExtract()
    job.transcribedChunks = ['已整理的片段。']
    await expect(runJob(job, context)).rejects.toMatchObject({ code: 'auth' })
    expect(calls.asr).toBe(0)
    expect(job.transcribedChunks).toEqual(['已整理的片段。'])
    context.config.services.asr.apiKey = 'test'
    await runJob(job, context)
    expect(calls.asr).toBe(1)
    expect(job.transcript).toBe('已整理的片段。\n' + CLEANED)
  })

  it('纯静音视频无需转写配置就能按画面提炼，有声音时仍要求配置', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.config.services.asr.apiKey = ''
    context.config.services.vision.apiKey = 'test'
    context.readVideoFrames = async () => [{ time: 1, url: 'data:image/jpeg;base64,TEST' }]
    const { toWav } = await import('./audio')
    const samples = new Int16Array(40000)
    context.systemAudio = { read: async () => toWav(samples), preferred: true }
    const run = () => runJob(newJob('录屏.mp4', '视频', '要点提炼'), context)
    await run()
    expect(JSON.stringify(calls.bodies)).toContain('无口播')
    samples[samples.length - 1] = 500
    await expect(run()).rejects.toMatchObject({ code: 'auth' })
    expect([calls.asr, calls.chat]).toEqual([0, 1])
  })

  it('手动截图视频有声音但没配文字整理时，在请求转写前停止', async () => {
    const { fetch, calls } = fakeServices([])
    const context = ctx(fetch)
    context.config.services.text.apiKey = ''
    const job = jobAfterExtract()
    job.mode = '视觉收藏'
    await expect(runJob(job, context)).rejects.toThrow('请先在设置中配置文字整理服务')
    expect(calls.asr).toBe(0)
    expect(job.wavChunks?.length).toBeGreaterThan(0)
  })

  it('视频视觉收藏按特征和状态整理，保留关键数值，省去图片文字框', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.config.services.asr.apiKey = 'test'
    context.config.services.vision.apiKey = 'test'
    context.readVideoFrames = async () => [{ time: 1.11, url: 'data:image/jpeg;base64,TEST' }]
    const job = jobAfterExtract()
    job.mode = '视觉收藏'
    await runJob(job, context)
    const { messages } = calls.bodies[0] as { messages: { content: string }[] }
    const system = messages[0].content
    expect(system).not.toContain('[!info]- 图片中的文字')
    expect(system).toContain(visualFrames.trim())
    expect(system).toContain('保留影响理解的数值、单位和限制')
    expect(system).toContain('只写可见状态')
  })

  it.each(['要点提炼', '视觉收藏'] as const)(
    '仅分析画面的%s跳过取声和转写，补配密钥后也只发截图与补充文字',
    async (mode) => {
      const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
      const context = ctx(fetch)
      context.config.services.vision.apiKey = 'test'
      context.config.services.asr.apiKey = 'test'
      context.readFile = vi.fn()
      context.readVideoFrames = async () => [{ time: 3, url: 'data:image/jpeg;base64,TEST' }]
      const job = newFrameJob('示范.mp4', mode)
      job.supplement = '这是步骤三'
      await runJob(job, context)
      expect(context.readFile).not.toHaveBeenCalled()
      expect(calls.asr).toBe(0)
      expect(calls.chat).toBe(1)
      const body = JSON.stringify(calls.bodies[0])
      expect(body).toContain('这是步骤三')
      expect(body).toContain('data:image/jpeg;base64,TEST')
      expect(body).not.toContain('无口播')
      expect(job.transcript).toBe('')
      expect(mediaSource(job)).toBe('视频画面与补充文字')
    },
  )

  it('仅分析画面没有取得截图时不能偷偷改用声音或发送空请求', async () => {
    const { fetch, calls } = fakeServices([])
    const context = ctx(fetch)
    context.config.services.vision.apiKey = 'test'
    context.readVideoFrames = async () => []
    await expect(runJob(newFrameJob('课件.mp4', '要点提炼'), context)).rejects.toThrow(/^未选到可用画面/)
    expect(calls).toMatchObject({ chat: 0, asr: 0 })
  })

  it('仅看画面时随同一次请求返回关联，编号和秒数都要与实际截图一致', async () => {
    const link = { frame: 1, seconds: 1.11, quote: '摘录原句要记出处页码', evidence: '出处页码填在右侧' }
    const { fetch, calls } = fakeServices([
      chatOk({
        ...AI_RESULT,
        frame_links: [
          link,
          null,
          { ...link, frame: 2 },
          { ...link, frame: 3, seconds: 8 },
          { ...link, frame: 4, seconds: 4, evidence: '一位演讲者' },
          { ...link, frame: 5, seconds: 5, quote: '' },
          { ...link, frame: 0 },
          { ...link, frame: 19 },
        ],
      }),
    ])
    const context = ctx(fetch)
    context.config.services.vision.apiKey = 'test'
    context.readVideoFrames = async () =>
      [1.112345, 2, 3, 4, 5].map((time) => ({ time, url: 'data:image/jpeg;base64,TEST' }))
    const job = newFrameJob('录屏.mp4', '要点提炼')
    await runJob(job, context)
    expect(calls).toMatchObject({ chat: 1, asr: 0 })
    expect(JSON.stringify(calls.bodies[0])).toContain('frame_links')
    expect(JSON.stringify(calls.bodies[0])).toContain('截图 1，时间 1.11 秒')
    expect(job.frameTimes?.[0]).toBe(1.112345)
    expect(job.frameLinks).toEqual([link])
    expect(job.draft).not.toHaveProperty('frame_links')
    expect(JSON.stringify(job)).not.toContain('base64')
  })

  it('后整理复用转写时沿用实际切段位置标注画面参考时间', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.config.services.vision.apiKey = 'test'
    context.readVideoFrames = async () => [{ time: 590, url: 'data:image/jpeg;base64,TEST' }]
    const range = { start: 10, end: 1000 }
    const cached = {
      transcript: '第一段第二段',
      mediaRange: range,
      transcriptOffsets: [0, 3],
      chunkStarts: [0, 573 * SAMPLE_RATE],
    }
    const job = organizeJob(
      organizePlan(
        { type: '视频', local: true, body: '', media: '示例.mp4', images: [], original: '', range, cached },
        '要点提炼',
        { frames: true },
      ),
    )
    await runJob(job, context)
    expect(calls).toMatchObject({ chat: 1, asr: 0 })
    const body = JSON.stringify(calls.bodies[0])
    expect(body).toContain('第 583 秒起')
    expect(body).not.toContain('第 610 秒起')
  })

  it('一次发送时间、画面和口播，任务只保留时间', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.config.services.vision.apiKey = 'test'
    context.config.services.asr.apiKey = 'test'
    context.readVideoFrames = async (_, mode) => {
      expect(mode).toBe('要点提炼')
      return [{ time: 1.11, url: 'data:image/jpeg;base64,TEST' }]
    }
    const job = jobAfterExtract()
    job.supplement = '工具网址 example.org'
    await runJob(job, context)
    expect(calls.chat).toBe(1)
    const body = JSON.stringify(calls.bodies[0])
    expect(body).toContain('工具网址 example.org')
    expect(body).toContain(CLEANED)
    expect(body).toContain('第 600 秒起')
    expect(job.transcript).toBe(CLEANED + '\n' + CLEANED)
    expect(body).toContain('1.11 秒')
    expect(body).toContain('逐字符')
    expect(body).toContain('只写可见状态')
    expect(body).toContain('data:image/jpeg;base64,TEST')
    expect(job.frameTimes).toEqual([1.11])
    expect(mediaSource(job)).toBe('语音、画面与补充文字')
    expect(JSON.stringify(job)).not.toContain('base64')
  })

  it('选帧中取消不发请求，重试选帧失败仍可复用转写', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.config.services.vision.apiKey = 'test'
    const controller = new AbortController()
    context.cancel = controller.signal
    context.config.services.asr.apiKey = 'test'
    context.readVideoFrames = async () => {
      controller.abort()
      return []
    }
    const job = jobAfterExtract()
    await expect(runJob(job, context)).rejects.toMatchObject({ code: 'cancelled' })
    expect(calls.chat).toBe(0)
    context.cancel = new AbortController().signal
    context.config.services.vision.baseUrl = 'https://vision.example.com'
    context.readVideoFrames = async () => []
    await runJob(job, context)
    expect([calls.asr, calls.chat]).toEqual([2, 1])
    expect(job.frameTimes).toEqual([])
    expect(calls.urls[0]).toContain('https://vision.example.com/')
    expect(JSON.stringify(calls.bodies)).toContain(CLEANED)
    expect(JSON.stringify(calls.bodies)).not.toContain('只写可见状态')
  })
})

it('长视频优先提取音轨，成功不读整段视频，取消不再回退', async () => {
  const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
  const context = ctx(fetch)
  const { toWav } = await import('./audio')
  const wav = await toWav(new Float32Array([0.5, -0.5])).arrayBuffer()
  const readFile = vi.fn().mockResolvedValue(wav)
  const controller = new AbortController()
  const run = () => runJob(newJob('长视频.mp4', '视频', '要点提炼'), context)
  context.readFile = readFile
  context.cancel = controller.signal
  context.systemAudio = { read: async () => wav, preferred: true }
  await run()
  expect(readFile).not.toHaveBeenCalled()
  context.systemAudio.read = async () => {
    throw new Error('不支持')
  }
  await run()
  expect(readFile).toHaveBeenCalledTimes(1)
  context.systemAudio.read = async () => {
    controller.abort()
    throw new Error('取消')
  }
  await expect(run()).rejects.toMatchObject({ code: 'cancelled' })
  expect(readFile).toHaveBeenCalledTimes(1)
  expect(calls.asr).toBe(2)
})

it.each([
  ['草稿记下了切点', [0, SAMPLE_RATE * 590], [611]],
  ['旧草稿没有切点', undefined, [600, 1]],
])('接着转写时%s，只转剩下那一段，不漏也不重复', async (_name, chunkStarts, rest) => {
  const total = SAMPLE_RATE * 1201
  // 第 590 秒前后有停顿：现在重新找切点会切在这里，和旧草稿当时的不一样
  const samples = new Float32Array(total).fill(0.5).fill(0, SAMPLE_RATE * 589, SAMPLE_RATE * 591)
  const wav = await toWav(samples).arrayBuffer()
  const sizes: number[] = []
  const chat = fakeServices([chatOk(AI_RESULT)]).fetch
  const context = ctx(async (url, init) => {
    if (!url.includes('/audio/')) return chat(url, init)
    sizes.push(((init?.body as FormData).get('file') as Blob).size)
    return new Response(JSON.stringify({ text: '这是剩下那一段。' }))
  })
  context.systemAudio = { read: async () => wav, preferred: true }
  const job = newJob('讲座.m4a', '音频', '要点提炼')
  job.transcribedChunks = ['已经转写的第一段。']
  job.chunkStarts = chunkStarts
  await runJob(job, context)
  expect(sizes.map((size) => Math.round((size - 44) / 2 / SAMPLE_RATE))).toEqual(rest)
  expect(job.transcript).toContain('已经转写的第一段。')
})

describe('核对录音是否读完整', () => {
  const seconds = async (n: number) => toWav(new Float32Array(SAMPLE_RATE * n).fill(0.5)).arrayBuffer()
  async function runAudio(system: number | null, file: number, expected: number | undefined) {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.readFile = vi.fn(() => seconds(file))
    if (system !== null) context.systemAudio = { read: () => seconds(system), preferred: true }
    context.audioSeconds = Promise.resolve(expected)
    const job = newJob('讲座.m4a', '音频', '要点提炼')
    const error = await runJob(job, context).then(
      () => undefined,
      (e: unknown) => e,
    )
    return { job, error, calls, readFile: context.readFile }
  }

  it('两条路都只读出前半段时报错，不把半截录音拿去转写', async () => {
    const { error, calls } = await runAudio(5, 5, 10)
    expect(error).toMatchObject({ code: 'decode' })
    expect(calls.asr).toBe(0)
  })

  it('没有系统转换时同样核对', async () => {
    const { error, calls } = await runAudio(null, 5, 10)
    expect(error).toMatchObject({ code: 'decode' })
    expect(calls.asr).toBe(0)
  })

  it('系统转换读短了，改用能读完整的那条路', async () => {
    const { job, error, readFile } = await runAudio(5, 10, 10)
    expect(error).toBeUndefined()
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(job.duration).toBe(10)
  })

  it('系统转换失败、又不知道总时长时，小文件仍用原来的读法', async () => {
    const { fetch, calls } = fakeServices([chatOk(AI_RESULT)])
    const context = ctx(fetch)
    context.readFile = vi.fn(() => seconds(5))
    context.systemAudio = { read: () => Promise.reject(new Error('格式不符')), preferred: true }
    context.audioSeconds = Promise.resolve(undefined)
    const job = newJob('其实是wav.m4a', '音频', '要点提炼')
    await runJob(job, context)
    expect(job.duration).toBe(5)
    expect(calls.asr).toBe(1)
  })

  it('系统转换失败、又不知道总时长时，大文件报错，不退回可能读不完整的那条路', async () => {
    const { fetch, calls } = fakeServices([])
    const context = ctx(fetch)
    // 1000 秒的声音约 32 MB
    context.readFile = vi.fn(() => seconds(1000))
    context.systemAudio = { read: () => Promise.reject(new Error('磁盘已满')), preferred: true }
    context.audioSeconds = Promise.resolve(undefined)
    await expect(runJob(newJob('讲座.m4a', '音频', '要点提炼'), context)).rejects.toMatchObject({ code: 'decode' })
    expect(calls.asr).toBe(0)
  })

  it('相差一两秒或不知道总时长时照常处理', async () => {
    expect((await runAudio(9, 9, 10)).job.duration).toBe(9)
    expect((await runAudio(9, 9, undefined)).job.duration).toBe(9)
  })
})
