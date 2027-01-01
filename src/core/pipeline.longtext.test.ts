import { describe, expect, it } from 'vitest'
import { fromDraft, toDraft } from './draft'
import { defaultConfig } from './config'
import { DEFAULT_PROMPTS, initializePrompts, resolvePrompts } from './defaultPrompts'
import { newTextJob, runJob, type RunContext } from './pipeline'
import type { Fetch } from './services'
import wording from '../prompts/_表述规则.md?raw'
import oldCommon from '../../src-tauri/src/legacy-1.3.2-_通用.md?raw'
import { buildSystemPrompt } from './note'

const AI_RESULT = {
  title: '标题',
  domain_id: 1,
  tags: ['标签'],
  keywords: ['关键词'],
  summary: '摘要',
  body: '正文',
}

function ctx(fetch: Fetch): RunContext {
  const config = defaultConfig()
  config.services.text.apiKey = 'test'
  return {
    config,
    prompts: DEFAULT_PROMPTS,
    existingTags: [],
    fetch,
    readFile: async () => new ArrayBuffer(0),
    toAiUrls: async () => [],
    readPixels: async () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
    cancel: new AbortController().signal,
    onUpdate: () => {},
    sleep: async () => {},
  }
}

const reply = (note: unknown) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(note) }, finish_reason: 'stop' }] }))

describe('长文的整理', () => {
  const para = (c: string) => c.repeat(999) + '。'
  // 6 段每段 1000 字，共 6000 字，每块攒 2 段，分成 3 块
  const LONG = ['甲', '乙', '丙', '丁', '戊', '己'].map(para).join('\n')
  const filler = (n: number) => `正文${n}`.padEnd(2900, '。')

  /** 假服务：看请求里写的是第几段，回对应的内容；seen 记下每次请求的段号，peak 是同时在跑的最多个数 */
  function chunkFetch(bodyFor: (n: number, attempt: number) => string) {
    const seen: number[] = []
    const systems: string[] = []
    const outlines: string[] = []
    const inflight = { now: 0, peak: 0 }
    const fetch: Fetch = async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body))
      systems.push(messages[0].content)
      const msg = messages[1].content
      if (msg.includes('各段的标题和摘要') || msg.startsWith('来源：保留的分段正文')) {
        outlines.push(msg)
        return reply({
          ...AI_RESULT,
          title: '全文标题',
          domain_id: 2,
          tags: ['全文标签'],
          summary: '全文摘要',
          body: '',
        })
      }
      const n = Number(/第 (\d+)\/\d+ 段/.exec(msg)![1])
      seen.push(n)
      const attempt = seen.filter((x) => x === n).length
      inflight.now++
      inflight.peak = Math.max(inflight.peak, inflight.now)
      await new Promise((ok) => setTimeout(ok, 5))
      inflight.now--
      return reply({
        ...AI_RESULT,
        title: `第${n}段标题`,
        tags: [`标签${n}`],
        summary: `第${n}段摘要`,
        body: bodyFor(n, attempt),
      })
    }
    return { fetch, seen, inflight, systems, outlines }
  }

  it('原文精修：分块各自精修再按顺序拼起来；标题、摘要、领域和标签看全文；同时最多 3 块', async () => {
    const { fetch, seen, inflight, outlines } = chunkFetch((n) => filler(n))
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    await runJob(job, ctx(fetch))
    expect([...seen].sort()).toEqual([1, 2, 3])
    expect(inflight.peak).toBeLessThanOrEqual(3)
    expect(job.draft).toMatchObject({ title: '全文标题', summary: '全文摘要', domainId: 99, tags: ['全文标签'] })
    expect(outlines).toHaveLength(1)
    expect(outlines[0]).toContain('第3段摘要')
    const body = job.draft!.body
    expect(body.startsWith('正文1')).toBe(true)
    expect(body.indexOf('正文2')).toBeGreaterThan(body.indexOf('正文1'))
    expect(body.indexOf('正文3')).toBeGreaterThan(body.indexOf('正文2'))
  })

  it('汇总时在材料内附上分段摘要漏掉的决定和例外，不重发全文、个人想法或本机链接', async () => {
    const { fetch, seen, outlines } = chunkFetch((n) => filler(n))
    const decision = '最终决定周日正常开放。'
    const exception = '例外是北门，仅限工作人员通行。'
    const text = [
      '---\ncollection_thought: 最终决定私下询问\n---',
      LONG,
      decision,
      '更正见[附件](file:///Users/private/test.txt)。',
      exception,
    ].join('\n')
    const job = newTextJob('记录.txt', text, '原文精修')
    await runJob(job, ctx(fetch))
    expect(seen).toHaveLength(3)
    expect(outlines).toHaveLength(1)
    const material = outlines[0].split('<<<材料开始>>>')[1].split('<<<材料结束>>>')[0]
    expect(material).toContain('第3段摘要')
    expect(material).toContain(decision)
    expect(material).toContain(exception)
    expect(material.indexOf(decision)).toBeLessThan(material.indexOf(exception))
    expect(outlines[0]).not.toMatch(/甲甲|私下询问|Users|private/)
    expect(job.draft?.body).toBe([1, 2, 3].map(filler).join('\n\n'))
  })

  it('先隐藏路径再切长文，每段、分享文字、要求和汇总都不带出目录，原文不变', async () => {
    const { fetch, seen, outlines } = chunkFetch((n) => filler(n))
    const input =
      '甲'.repeat(2990) + ' 存放在 /Users/内部用户名/机密项目/工资表.xlsx。最终决定周日放假。\n' + '乙'.repeat(2000)
    const job = newTextJob('通知.txt', input, '原文精修')
    job.shareText = '来自 /Volumes/内部卷/资料.md 和 [资料](内部分享/资料.md)'
    job.request = '保留日期，另见 D:/内部资料/日期.txt 和 ![[内部请求/日期.md]]'
    const sent: string[] = []
    await runJob(
      job,
      ctx(async (url, init) => {
        sent.push(String(init?.body))
        return fetch(url, init)
      }),
    )
    expect(seen).toHaveLength(2)
    expect(outlines).toHaveLength(1)
    expect(sent).toHaveLength(3)
    expect(sent.join('')).not.toMatch(/内部|机密项目|工资表|Users|Volumes/)
    expect(sent.join('')).toContain('最终决定周日放假')
    expect(job.transcript).toBe(input)
  })

  it.each(['', '保留操作顺序'])('长文汇总只用编号，最终标题和各段标签在本地还原，要求为「%s」', async (request) => {
    const source =
      '编辑 ~/.zshrc。' + para('甲') + '\n' + para('乙') + '\n' + para('丙') + '\n' + para('丁') + '运行 ./setup.sh。'
    const job = newTextJob('教程.txt', source, '原文精修')
    job.request = request
    const sent: string[] = []
    await runJob(
      job,
      ctx(async (_, init) => {
        const message = JSON.parse(String(init?.body)).messages[1].content
        sent.push(message)
        const part = /第 (\d+)\/\d+ 段/.exec(message)
        if (!part) return reply({ title: '配置 ⟦path1⟧', summary: '再运行 ⟦path2⟧' })
        const token = '⟦path' + part[1] + '⟧'
        return reply({ ...AI_RESULT, title: token, tags: [token], keywords: [token], body: token + filler(1) })
      }),
    )
    expect(sent).toHaveLength(3)
    expect(sent.join('')).not.toMatch(/zshrc|setup\.sh/)
    expect(sent[2]).toContain('⟦path1⟧')
    expect(sent[2]).toContain('⟦path2⟧')
    expect(job.draft).toMatchObject({
      title: '配置 ~/.zshrc',
      summary: '再运行 ./setup.sh',
      tags: ['~/.zshrc', './setup.sh'],
      keywords: ['~/.zshrc', './setup.sh'],
      body: '~/.zshrc' + filler(1) + '\n\n./setup.sh' + filler(1),
    })
  })

  it('汇总补充原句时保留跨行否定，排除以数字开头的本机路径', async () => {
    const { fetch, outlines } = chunkFetch((n) => filler(n))
    const input = '北门不\n取消夜间值班。最终决定保存到 D:/2026年/12月/28日工资表.xlsx。'
    await runJob(newTextJob('值班.txt', LONG + '\n' + input, '原文精修'), ctx(fetch))
    expect(outlines[0]).toMatch(/北门不\s*取消夜间值班。/)
    expect(outlines[0]).not.toContain('工资表')
  })

  it('汇总保留带日期和单价的更正，但不把带数字的目录当日期', async () => {
    const { fetch, seen, outlines } = chunkFetch((n) => filler(n))
    const first = '决定12月28日正常开馆。'
    const correction = '更正：12/28因检修闭馆。'
    const rate = '2027/1/2起票价改为25元/人。'
    const condition = 'Only if paid before 12/28.'
    const input = [
      first,
      LONG,
      correction,
      rate,
      '更正见资料/12/28/内部说明。',
      '最终决定见12/28.xlsx。',
      condition,
    ].join('\n')
    const job = newTextJob('开馆通知.txt', input, '原文精修')
    await runJob(job, ctx(fetch))
    expect(seen).toHaveLength(3)
    expect(outlines).toHaveLength(1)
    expect(outlines[0]).toContain(first)
    expect(outlines[0]).toContain(correction)
    expect(outlines[0]).toContain(rate)
    expect(outlines[0]).toContain(condition)
    expect(outlines[0]).not.toMatch(/内部说明|xlsx/)
    expect(job.transcript).toBe(input)
  })

  it('仅在默认的纯文字整理和需要核对原句的汇总中调整摘要，保留文档与导入的原规则', async () => {
    const systems: string[] = []
    const context = ctx(async (_url, init) => {
      systems.push(JSON.parse(String(init?.body)).messages[0].content)
      return reply(AI_RESULT)
    })
    const content = '仅限团体预约。'
    await runJob(newTextJob('通知.txt', content, '要点提炼'), context)
    await runJob(newTextJob('通知.pdf', content, '要点提炼', '文档'), context)
    await runJob(newTextJob('通知.md', content, '导入笔记'), context)
    context.prompts = { ...DEFAULT_PROMPTS, 要点提炼: '按原文填写' }
    await runJob(newTextJob('通知.txt', content, '要点提炼'), context)
    expect(systems.map((text) => /- summary：[^\n]+只写主题/.test(text))).toEqual([true, false, false, false])
  })

  it('汇总原句有总量限制，保留最后的更正，不截断过长的句子', async () => {
    const { fetch, outlines } = chunkFetch((n) => filler(n))
    const input = '仅限团体报名。'.repeat(110) + '最终讨论' + para('甲') + '更正为个人也能报名。'
    await runJob(newTextJob('须知.txt', LONG + '\n' + input, '原文精修'), ctx(fetch))
    expect(outlines[0]).toContain('更正为个人也能报名。')
    expect(outlines[0]).not.toContain('最终讨论')
    expect(outlines[0].length).toBeLessThan(1000)
  })

  it('自定义整理方式的汇总只使用分段结果', async () => {
    const { fetch, outlines } = chunkFetch((n) => filler(n))
    const context = ctx(fetch)
    context.prompts = { ...DEFAULT_PROMPTS, 原文精修: '只保留问答' }
    await runJob(newTextJob('访谈.txt', LONG + '\n最终决定不报名。', '原文精修'), context)
    expect(outlines[0]).not.toContain('最终决定不报名')
  })

  it('某一块的输出比原文短了四成以上（被改成摘要）就自动重试一次', async () => {
    const { fetch, seen, systems } = chunkFetch((n, attempt) => (n === 2 && attempt === 1 ? '只有摘要' : filler(n)))
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    await runJob(job, ctx(fetch))
    expect(seen.filter((x) => x === 2)).toHaveLength(2)
    expect(job.draft?.body).not.toContain('只有摘要')
    expect(systems.filter((s) => s.includes('上次正文过短'))).toHaveLength(1)
  })

  it('自己写的指令要求精简时，不当成偷懒，每段只发一次', async () => {
    const { fetch, seen } = chunkFetch(() => '精简后')
    const context = ctx(fetch)
    context.prompts = { ...DEFAULT_PROMPTS, 原文精修: '删到三分之一' }
    await runJob(newTextJob('长文.pdf', LONG, '原文精修', '文档'), context)
    expect([...seen].sort()).toEqual([1, 2, 3])
  })

  it('某一段输出被截断时对半拆开重做，按顺序拼回去', async () => {
    const asked: string[] = []
    const fetch: Fetch = async (_url, init) => {
      const msg = JSON.parse(String(init?.body)).messages[1].content as string
      if (msg.includes('各段的标题和摘要')) return reply({ ...AI_RESULT, body: '' })
      const material = /<<<材料开始>>>\n([\s\S]*)\n<<<材料结束>>>/.exec(msg)![1]
      asked.push(/长文的([^，]+)，/.exec(msg)![1])
      if (material.length > 1500)
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"body":"' }, finish_reason: 'length' }] }),
        )
      return reply({ ...AI_RESULT, body: material })
    }
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    await runJob(job, ctx(fetch))
    expect(asked).toContain('第 1/3 段（2/2）')
    expect(job.draft?.body.replace(/\s/g, '')).toBe(LONG.replace(/\s/g, ''))
  })

  it('要点提炼一次装整段被截断时，拆成两半重做；很短还被截断就报错', async () => {
    const fetch: Fetch = async (_url, init) => {
      const msg = JSON.parse(String(init?.body)).messages[1].content as string
      if (msg.includes('各段的标题和摘要')) return reply({ ...AI_RESULT, title: '全文标题', body: '' })
      const n = /长文的第 (\d)\/2 段，只整理这一段/.exec(msg)?.[1]
      if (!n)
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"body":"' }, finish_reason: 'length' }] }),
        )
      return reply({ ...AI_RESULT, body: `要点${n}` })
    }
    const job = newTextJob('长文.txt', LONG, '要点提炼')
    await runJob(job, ctx(fetch))
    expect(job.draft).toMatchObject({ title: '全文标题', body: '要点1\n\n要点2' })
    await expect(runJob(newTextJob('短.txt', '短文', '要点提炼'), ctx(fetch))).rejects.toMatchObject({
      code: 'truncated',
    })
  })

  it('思考用完输出额度、正文是空的：长文拆小重做，短文只发一次，不原样重发', async () => {
    const sent: string[] = []
    const fetch: Fetch = async (_url, init) => {
      const msg = JSON.parse(String(init?.body)).messages[1].content as string
      if (msg.includes('各段的标题和摘要')) return reply({ ...AI_RESULT, body: '' })
      sent.push(msg)
      const n = /长文的第 (\d)\/2 段，只整理这一段/.exec(msg)?.[1]
      if (!n) return new Response(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }))
      return reply({ ...AI_RESULT, body: `要点${n}` })
    }
    const job = newTextJob('长文.txt', LONG, '要点提炼')
    await runJob(job, ctx(fetch))
    expect(job.draft?.body).toBe('要点1\n\n要点2')
    expect(sent).toHaveLength(3)
    sent.length = 0
    await expect(runJob(newTextJob('短.txt', '短文', '要点提炼'), ctx(fetch))).rejects.toMatchObject({
      code: 'truncated',
    })
    expect(sent).toHaveLength(1)
  })

  it('改用默认指令时，已完成的分段也要按默认指令重做', async () => {
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    const custom = ctx(async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body))
      if (messages[1].content.includes('第 1/3 段')) return reply({ ...AI_RESULT, body: filler(1) })
      await new Promise((resolve) => setTimeout(resolve, 5))
      return reply({})
    })
    custom.prompts = { ...DEFAULT_PROMPTS, 原文精修: '自定义指令' }
    await expect(runJob(job, custom)).rejects.toMatchObject({ code: 'format' })
    expect(job.chunkResults?.[0]).toMatchObject({ draft: { body: filler(1) } })
    const { fetch, seen } = chunkFetch((n) => '默认' + filler(n))
    await runJob(job, ctx(fetch))
    expect([...seen].sort()).toEqual([1, 2, 3])
    expect(job.draft?.body).toContain('默认正文1')
  })

  it('续做旧版隐藏了示例路径的草稿，不重发没有变化的第二段', async () => {
    const { fetch, seen } = chunkFetch((n) => filler(n))
    const context = ctx(fetch)
    const text = ['甲'.repeat(2200) + ' 执行 ./run.sh', '乙'.repeat(2200), '丙'.repeat(2200)].join('\n')
    const job = newTextJob('长文.txt', text, '原文精修')
    job.organizePrompt = buildSystemPrompt(DEFAULT_PROMPTS, '原文精修', context.config.domains, [])
    job.chunkPlan = { target: 3000, sizes: [2214, 2200, 2200] }
    job.chunkResults = {
      1: { draft: { ...AI_RESULT, domainId: 1, body: '保留中段', image_captions: [] }, domainFallback: false },
    }
    await runJob(job, context)
    expect(seen.sort()).toEqual([1, 3])
    expect(job.draft?.body).toContain('保留中段')
  })

  it('新旧分段等长但命令编号不同，恢复草稿沿用原来的编号，不重发已完成的段落', async () => {
    const text = [
      '甲'.repeat(2200) + '“~/方案.pdf是终版” `./run.sh prod` `./publish.sh`',
      '乙'.repeat(2200),
      '丙'.repeat(2200),
    ].join('\n')
    const job = newTextJob('命令.txt', text, '原文精修')
    const first = ctx(async (_, init) => {
      const msg = JSON.parse(String(init?.body)).messages[1].content
      if (!msg.includes('第 1/3 段')) {
        await new Promise((ok) => setTimeout(ok, 5))
        return reply({})
      }
      return reply({ ...AI_RESULT, body: '示例 ⟦path1⟧' + filler(1) })
    })
    await expect(runJob(job, first)).rejects.toMatchObject({ code: 'format' })
    expect(job.chunkPlan?.sizes).toEqual([2235, 2200, 2200])
    for (const legacy of [true, false]) {
      const restored = fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {}).job
      if (legacy) restored.chunkPlan = { target: 3000, sizes: [2235, 2200, 2200] }
      const { fetch, seen } = chunkFetch((n) => filler(n))
      await runJob(restored, ctx(fetch))
      expect(seen.sort()).toEqual([2, 3])
      expect(restored.draft?.body.startsWith(legacy ? '示例 ./publish.sh' : '示例 ./run.sh prod')).toBe(true)
    }
  })

  it('长句在示例路径中间切段，模型回显后仍能恢复命令', async () => {
    const text = '甲'.repeat(2995) + ' ./run.sh ' + '乙'.repeat(1500)
    const job = newTextJob('脚本教程.txt', text, '原文精修')
    await runJob(
      job,
      ctx(async (_, init) => {
        const msg = JSON.parse(String(init?.body)).messages[1].content
        expect(msg).not.toContain('run.sh')
        return reply({ ...AI_RESULT, body: msg.split('<<<材料开始>>>\n').at(-1).split('\n<<<材料结束>>>')[0] })
      }),
    )
    expect(job.draft?.body).toContain('./run.sh')
  })

  it('旧草稿末段带路径时不重发已完成的首段，分段变动时不沿用错位的结果', async () => {
    const { fetch, seen } = chunkFetch((n) => filler(n))
    const context = ctx(fetch)
    const path = ' /Users/alice/私人目录/文件.pdf'
    const job = newTextJob('长文.txt', LONG.slice(0, -path.length) + path, '原文精修')
    job.organizePrompt = buildSystemPrompt(DEFAULT_PROMPTS, '原文精修', context.config.domains, [])
    job.chunkPlan = { target: 3000, sizes: [2001, 2001, 2001] }
    job.chunkResults = {
      0: { draft: { ...AI_RESULT, domainId: 1, body: '保留首段', image_captions: [] }, domainFallback: false },
    }
    job.chunkPlan.halves = {
      '第 2/3 段': [
        { draft: { ...AI_RESULT, domainId: 1, body: '已处理的前半段', image_captions: [] }, domainFallback: false },
      ],
    }
    const restore = () => fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {}).job
    const resumed = restore()
    await runJob(resumed, context)
    expect(seen.sort()).toEqual([2, 3])
    expect(resumed.draft?.body).toContain('保留首段')
    expect(resumed.draft?.body).toContain('已处理的前半段')
    expect(resumed.transcript).toBe(job.transcript)
    seen.length = 0
    job.chunkPlan.sizes = [1999, 2001, 2001]
    await runJob(restore(), context)
    expect(seen.sort()).toEqual([1, 2, 3])
  })

  it.each(['', '保留每句。\n', '\ufeff  \r\n保留每句。\r\n'])(
    '内置指令升级时复用旧草稿中已付费的段落，手改文件同时迁移 %j',
    async (custom) => {
      const { fetch, seen } = chunkFetch((n) => filler(n))
      const context = ctx(fetch)
      const prior = { ...DEFAULT_PROMPTS, _通用: oldCommon }
      if (custom) {
        prior.原文精修 = custom
        const base = await initializePrompts(context.config, { ...DEFAULT_PROMPTS, 原文精修: prior.原文精修 })
        context.prompts = resolvePrompts(base, context.config)
      }
      const job = newTextJob('会议.txt', LONG, '原文精修')
      job.organizePrompt = buildSystemPrompt(prior, '原文精修', context.config.domains, [])
      job.chunkPlan = { target: 3000, sizes: [2001, 2001, 2001] }
      job.chunkResults = {
        0: { draft: { ...AI_RESULT, domainId: 1, body: '已处理的第一段', image_captions: [] }, domainFallback: false },
      }
      const restore = () => fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {}).job
      const resumed = restore()
      await runJob(resumed, context)
      expect(seen.sort()).toEqual([2, 3])
      expect(resumed.draft?.body).toContain('已处理的第一段')
      seen.length = 0
      job.organizePrompt += '只留日期'
      await runJob(restore(), context)
      expect(seen.sort()).toEqual([1, 2, 3])
    },
  )

  it('限定范围时跳过无关段，按顺序保留正文并基于保留内容生成标题摘要', async () => {
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    job.request = '只保留用法，历史不用写。'
    const seen: string[] = []
    const fetch: Fetch = async (_url, init) => {
      const [system, user] = JSON.parse(String(init?.body)).messages
      seen.push(user.content)
      const section = /第 (\d+)\/\d+ 段/.exec(user.content)?.[1]
      if (!section) {
        expect(system.content).toMatch(/先写 summary.*再写 title/)
        expect(system.content).toContain(wording.trim())
        expect(user.content).toContain('用法 2\n\n用法 3')
        expect(user.content).not.toContain('甲')
        return reply({ title: '操作用法', summary: '包含两项操作。' })
      }
      return reply(section === '1' ? { skip: true } : { ...AI_RESULT, body: `用法 ${section}` })
    }
    await runJob(job, ctx(fetch))
    expect(seen).toHaveLength(4)
    expect(seen.every((message) => message.includes(`本次要求：${job.request}`))).toBe(true)
    expect(job.draft).toMatchObject({ title: '操作用法', summary: '包含两项操作。', body: '用法 2\n\n用法 3' })
  })

  it('各段均与本次要求无关时提示没有符合要求的内容', async () => {
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    job.request = '只保留用法。'
    await expect(
      runJob(
        job,
        ctx(async () => reply({ skip: true })),
      ),
    ).rejects.toMatchObject({
      code: 'no_text',
    })
  })

  it('原文精修 4000 字以内一次整理，不分块', async () => {
    let calls = 0
    const fetch: Fetch = async () => (calls++, reply(AI_RESULT))
    await runJob(newTextJob('短.txt', '短'.repeat(3900), '原文精修'), ctx(fetch))
    expect(calls).toBe(1)
  })

  it('超过上限的内容整理时直接报错，不调用服务', async () => {
    let calls = 0
    const fetch: Fetch = async () => (calls++, reply(AI_RESULT))
    await expect(runJob(newTextJob('太长.txt', '长'.repeat(50001), '原文精修'), ctx(fetch))).rejects.toMatchObject({
      code: 'too_long',
    })
    expect(calls).toBe(0)
  })

  it('要点提炼一次装整段，不分块', async () => {
    let calls = 0
    const fetch: Fetch = async () => (calls++, reply(AI_RESULT))
    await runJob(newTextJob('长.txt', '长'.repeat(30000), '要点提炼'), ctx(fetch))
    expect(calls).toBe(1)
  })
})

describe('长文精修失败后重试', () => {
  const para = (c: string) => c.repeat(999) + '。'
  const LONG = ['甲', '乙', '丙', '丁', '戊', '己'].map(para).join('\n')

  it('已经精修好的块留着，重试时只补失败的那一块', async () => {
    const seen: number[] = []
    let failSecond = true
    let finishOthers!: () => void
    const othersDone = new Promise<void>((resolve) => (finishOthers = resolve))
    const fetch: Fetch = async (_url, init) => {
      const msg = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages[1].content
      if (msg.includes('各段的标题和摘要')) return new Response('', { status: 402 })
      const n = Number(/第 (\d+)\/\d+ 段/.exec(msg)![1])
      seen.push(n)
      if (n === 2 && failSecond) {
        await othersDone
        return new Response('', { status: 422 })
      }
      return reply({ ...AI_RESULT, title: `第${n}段标题`, tags: [`标签${n}`], body: `正文${n}`.padEnd(2900, '。') })
    }
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    await expect(
      runJob(job, {
        ...ctx(fetch),
        existingTags: ['旧标签'],
        onUpdate: () => {
          if (Object.keys(job.chunkResults ?? {}).length === 2) finishOthers()
        },
      }),
    ).rejects.toMatchObject({ code: 'rejected' })
    expect([...seen].sort()).toEqual([1, 2, 3])
    seen.length = 0
    failSecond = false
    const { job: resumed } = fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {})
    await runJob(resumed, { ...ctx(fetch), existingTags: ['新增标签'] })
    expect(seen).toEqual([2])
    expect(resumed.draft?.title).toBe('第1段标题') // 汇总失败时用第一段的，不让整条失败
    expect(resumed.draft?.tags).toEqual(['标签1', '标签2', '标签3'])
    expect(resumed.draft?.body.indexOf('正文3')).toBeGreaterThan(resumed.draft!.body.indexOf('正文2'))
  })

  it('拆成两半的段，后一半失败时前一半留着；重试只补后一半，也不再整段发一次', async () => {
    const asked: string[] = []
    let failing = true
    const fetch: Fetch = async (_url, init) => {
      const msg = JSON.parse(String(init?.body)).messages[1].content as string
      if (msg.includes('各段的标题和摘要')) return reply({ ...AI_RESULT, body: '' })
      const label = /长文的([^，]+)，/.exec(msg)![1]
      const material = /<<<材料开始>>>\n([\s\S]*)\n<<<材料结束>>>/.exec(msg)![1]
      asked.push(label)
      // 第 2 段装不下，它的后一半也装不下，要拆两次
      if (label === '第 2/3 段' || label === '第 2/3 段（2/2）')
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"body":"' }, finish_reason: 'length' }] }),
        )
      if (failing && label === '第 2/3 段（2/2）（2/2）') return new Response('', { status: 422 })
      return reply({ ...AI_RESULT, body: material })
    }
    const job = newTextJob('长文.pdf', LONG, '原文精修', '文档')
    await expect(runJob(job, ctx(fetch))).rejects.toMatchObject({ code: 'rejected' })
    expect(asked).toContain('第 2/3 段（2/2）（1/2）')
    asked.length = 0
    failing = false
    const { job: resumed } = fromDraft(JSON.parse(JSON.stringify(toDraft(job).data)), {})
    await runJob(resumed, ctx(fetch))
    expect(asked).toEqual(['第 2/3 段（2/2）（2/2）'])
    expect(resumed.draft?.body.replace(/\s/g, '')).toBe(LONG.replace(/\s/g, ''))
  })
})
