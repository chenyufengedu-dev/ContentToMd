import { describe, expect, it, vi } from 'vitest'
import { defaultConfig } from './config'
import { AppError, type ErrorCode } from './errors'
import { chatJson, testService, TIMEOUT_MS, transcribe, type Fetch } from './services'

const text = { ...defaultConfig().services.text, apiKey: 'sk-test' }
const asr = { ...defaultConfig().services.asr, apiKey: 'sk-test' }
const respond =
  (status: number, body: unknown): Fetch =>
  async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

it.each(['text', 'vision', 'asr'] as const)('%s 密钥或模型为空时实际请求也必须被拦下', async (kind) => {
  const fetch = vi.fn()
  for (const field of ['apiKey', 'model']) {
    const service = { ...(kind === 'asr' ? asr : text), [field]: ' ' }
    const task =
      kind === 'asr' ? transcribe(service, new Blob(), fetch) : chatJson(kind, service, '测试', '原文', fetch)
    await expect(task).rejects.toMatchObject({ code: 'auth' })
  }
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['text', 'vision'] as const)('%s 正常结束却只返回空白，不能通过连接测试', async (kind) => {
  const reply = (finish_reason: string) => respond(200, { choices: [{ message: { content: '  \n' }, finish_reason }] })
  await expect(testService(kind, text, reply('stop'))).rejects.toMatchObject({ code: 'bad_response' })
  await expect(testService(kind, text, reply('length'))).resolves.toBeUndefined()
})

it('连接测试只接受确实有正文栏位的截断回复', async () => {
  const reply = (message: unknown) => respond(200, { choices: [{ message, finish_reason: 'length' }] })
  for (const message of [{}, 'not-message', { content: [] }]) {
    await expect(testService('vision', text, reply(message))).rejects.toMatchObject({ code: 'bad_response' })
  }
  await expect(testService('vision', text, reply({ content: null }))).resolves.toBeUndefined()
})

it('流式错误和格式错误都不把密钥带入可复制的详情', async () => {
  const echo = 'Bearer ' + text.apiKey
  const error = { code: 401, message: echo }
  const stream = async () =>
    new Response('data: ' + JSON.stringify({ error }) + '\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    })
  const malformed = respond(200, { choices: [{ message: { content: echo }, finish_reason: 'stop' }] })
  await expect(chatJson('text', text, 's', 'u', stream)).rejects.toMatchObject({
    code: 'auth',
    detail: expect.not.stringContaining(text.apiKey),
  })
  await expect(chatJson('text', text, 's', 'u', malformed)).rejects.toMatchObject({
    code: 'format',
    detail: expect.not.stringContaining(text.apiKey),
  })
})

it('错误里的密钥被 JSON 转义后仍不可复制', async () => {
  const service = { ...text, apiKey: 'local-"example' }
  const error = { code: 401, message: 'Bearer ' + service.apiKey }
  const stream = async () =>
    new Response('data: ' + JSON.stringify({ error }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
  for (const fetch of [stream, respond(401, { error })]) {
    await expect(chatJson('text', service, 's', 'u', fetch)).rejects.toMatchObject({
      code: 'auth',
      detail: expect.not.stringContaining('local-'),
    })
  }
})

it.each([true, false])('只保留约定的数字用量，服务商附加字段不进账本（流式 %s）', async (stream) => {
  const usage = {
    prompt_tokens: 13,
    completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 3, debug: 'extra' },
    extra: 'private',
  }
  const choices = [{ message: { content: '{}' }, delta: { content: '{}' }, finish_reason: 'stop' }]
  const fetch = async () =>
    stream
      ? new Response('data: ' + JSON.stringify({ choices, usage }) + '\n\ndata: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
      : Response.json({ choices, usage })
  const record = vi.fn()
  await chatJson('vision', text, 's', 'u', fetch, undefined, undefined, record)
  expect(record).toHaveBeenCalledExactlyOnceWith({
    prompt_tokens: 13,
    completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 3 },
  })
})

it('用量里的无效数值不写入账本，不影响正文', async () => {
  const record = vi.fn()
  const fetch = respond(200, {
    choices: [{ message: { content: '{}' } }],
    usage: { prompt_tokens: text.apiKey, completion_tokens: -2 },
  })
  await expect(chatJson('text', text, 's', 'u', fetch, undefined, undefined, record)).resolves.toEqual({})
  expect(record).not.toHaveBeenCalled()
})

async function codeOf(p: Promise<unknown>): Promise<ErrorCode | 'no-error'> {
  try {
    await p
    return 'no-error'
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
}

describe('服务返回的错误按错误码分类（方案第 8 节）', () => {
  const cases: [number, unknown, ErrorCode][] = [
    [401, { error: { message: 'Authentication Fails' } }, 'auth'],
    [403, 'forbidden', 'forbidden'],
    [403, { code: 30003, message: 'Real-name verification is required for this model' }, 'forbidden'],
    [403, { code: 30001, message: 'Sorry, your account balance is insufficient' }, 'balance'],
    [403, { message: 'Invalid API key provided' }, 'auth'],
    [400, { error: { message: "This model's maximum context length is 65536 tokens" } }, 'too_long'],
    [400, { error: { message: 'Range of input length should be [1, 30720]' } }, 'too_long'],
    [400, { error: { message: 'Content Exists Risk' } }, 'blocked'],
    [400, { error: { code: 'data_inspection_failed' } }, 'blocked'],
    [413, 'Request Entity Too Large', 'too_large'],
    [422, { error: { message: 'Invalid parameter: temperature' } }, 'rejected'],
    [429, { error: { code: 'insufficient_quota' } }, 'balance'],
    [503, 'no healthy upstream from load balancer', 'unavailable'],
    [402, { error: { message: 'Insufficient Balance' } }, 'balance'],
    [400, { error: { message: 'The supported API model names are deepseek-flash' } }, 'not_found'],
    [404, 'not found', 'not_found'],
    [429, 'too many', 'rate_limit'],
    [500, 'oops', 'unavailable'],
  ]
  for (const [status, body, code] of cases) {
    it(`HTTP ${status} → ${code}`, async () => {
      expect(await codeOf(chatJson('text', text, 's', 'u', respond(status, body)))).toBe(code)
    })
  }

  it('密钥无效的提示写出是哪项服务', async () => {
    await expect(chatJson('text', text, 's', 'u', respond(401, ''))).rejects.toThrow('文字整理密钥无效，请到设置中检查')
  })

  it('测试连接时密钥框就在旁边，不叫人去设置里检查', async () => {
    for (const [kind, service, name] of [
      ['text', text, '文字整理'],
      ['asr', asr, '语音转写'],
    ] as const) {
      await expect(testService(kind, service, respond(401, '原因'))).rejects.toMatchObject({
        code: 'auth',
        message: `${name}密钥无效，请检查后重新填写。`,
        detail: 'HTTP 401 原因',
      })
    }
  })

  it('没有权限时说清要去哪里检查，余额不足不说成密钥无效', async () => {
    await expect(transcribe(asr, new Blob(['x']), respond(403, 'forbidden'))).rejects.toThrow(
      '语音转写没有使用权限，请到服务商官网检查实名认证和账号权限。',
    )
    await expect(transcribe(asr, new Blob(['x']), respond(403, '账户余额不足'))).rejects.toThrow(
      '语音转写余额不足，请充值后重试。',
    )
  })

  it('http 地址不发请求 → insecure_url', async () => {
    let called = false
    const spy: Fetch = async () => {
      called = true
      return new Response('{}')
    }
    const insecure = { ...text, baseUrl: 'http://api.deepseek.com' }
    expect(await codeOf(chatJson('text', insecure, 's', 'u', spy))).toBe('insecure_url')
    expect(called).toBe(false)
  })

  it('断网 → network', async () => {
    const offline: Fetch = async () => {
      throw new TypeError('Failed to fetch')
    }
    expect(await codeOf(chatJson('text', text, 's', 'u', offline))).toBe('network')
  })

  it('用户取消 → cancelled', async () => {
    const ctrl = new AbortController()
    const hang: Fetch = (_url, init) =>
      new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    const p = chatJson('text', text, 's', 'u', hang, ctrl.signal)
    ctrl.abort()
    expect(await codeOf(p)).toBe('cancelled')
  })

  it('请求通道不理会中止信号（软件里转写走的那条）时，点取消也立刻停下', async () => {
    const ctrl = new AbortController()
    const deaf: Fetch = () => new Promise(() => {}) // 永远不结束，也不理 signal
    const p = transcribe(asr, new Blob(['x']), deaf, ctrl.signal)
    ctrl.abort()
    expect(await codeOf(p)).toBe('cancelled')
  })

  it('整理已经在一边生成一边返回时点取消，也立刻停下', async () => {
    const ctrl = new AbortController()
    // 先吐一段，然后一直不结束
    const endless: Fetch = async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '{' } }] })}\n\n`),
            )
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    let seen = false
    const p = chatJson('text', text, 's', 'u', endless, ctrl.signal, () => {
      seen = true
      ctrl.abort()
    })
    expect(await codeOf(p)).toBe('cancelled')
    expect(seen).toBe(true)
  })

  it('请求通道不理会中止信号时，到点也照样算超时', async () => {
    vi.useFakeTimers()
    const deaf: Fetch = () => new Promise(() => {})
    const p = codeOf(transcribe(asr, new Blob(['x']), deaf))
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS.asr)
    expect(await p).toBe('timeout')
    vi.useRealTimers()
  })
})

it.each(['text', 'vision', 'asr'] as const)('测试%s连接只等待20秒，提示连接超时', async (kind) => {
  vi.useFakeTimers()
  try {
    const pending = testService(kind, kind === 'asr' ? asr : text, () => new Promise(() => {})).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(20_000)
    const error = await pending
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code: 'timeout', message: '连接超时，请稍后重试。' })
  } finally {
    vi.useRealTimers()
  }
})

describe('chatJson', () => {
  const ok = (content: string, finish = 'stop') =>
    respond(200, { choices: [{ message: { content }, finish_reason: finish }] })

  it('返回解析后的 JSON', async () => {
    expect(await chatJson('text', text, 's', 'u', ok('{"title":"标题"}'))).toEqual({ title: '标题' })
  })

  it('不是合法 JSON → format', async () => {
    expect(await codeOf(chatJson('text', text, 's', 'u', ok('好的，下面是整理结果')))).toBe('format')
  })

  it.each([
    ['代码块', '```json\n{"title":"标题"}\n```'],
    ['思考过程', '<think>先看 {材料}</think>\n{"title":"标题"}'],
    ['说明文字', '整理结果如下：\n{"title":"标题"}\n以上。'],
  ])('外面包着%s时也能认出 JSON', async (_name, content) => {
    expect(await chatJson('text', text, 's', 'u', ok(content))).toEqual({ title: '标题' })
  })

  it('服务商拦下内容、只返回空白、资源不足，分别说明', async () => {
    expect(await codeOf(chatJson('text', text, 's', 'u', ok('', 'content_filter')))).toBe('blocked')
    expect(await codeOf(chatJson('text', text, 's', 'u', ok('  \n  ')))).toBe('empty_reply')
    expect(await codeOf(chatJson('text', text, 's', 'u', ok('{"a"', 'insufficient_system_resource')))).toBe(
      'unavailable',
    )
  })

  it('输出被截断 → truncated', async () => {
    expect(await codeOf(chatJson('text', text, 's', 'u', ok('{"title":', 'length')))).toBe('truncated')
  })

  it('思考用完输出额度、正文是空的，也算被截断', async () => {
    expect(await codeOf(chatJson('text', text, 's', 'u', ok('', 'length')))).toBe('truncated')
  })

  it('请求里带上 JSON 格式要求、指令、材料和密钥', async () => {
    let sent: RequestInit | undefined
    const spy: Fetch = async (_url, init) => {
      sent = init
      return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }))
    }
    await chatJson('text', text, '系统指令', '材料', spy)
    const body = JSON.parse(String(sent?.body))
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.messages).toEqual([
      { role: 'system', content: '系统指令' },
      { role: 'user', content: '材料' },
    ])
    expect((sent?.headers as Record<string, string>).Authorization).toBe('Bearer sk-test')
  })
})

describe('transcribe', () => {
  it('返回转写文字，地址拼成 /audio/transcriptions', async () => {
    let url = ''
    const f: Fetch = async (u) => {
      url = u
      return new Response(JSON.stringify({ text: '读书笔记的三个重点分享给大家' }))
    }
    expect(await transcribe(asr, new Blob(['x']), f)).toEqual({ text: '读书笔记的三个重点分享给大家' })
    expect(url).toBe('https://api.siliconflow.cn/v1/audio/transcriptions')
  })

  it('只给已知支持的转写接口请求词和段时间，不对其他服务试探或补发', async () => {
    const fields: FormData[] = []
    const f: Fetch = async (_, init) => {
      if (init?.body instanceof FormData) fields.push(init.body)
      return Response.json({ text: '你好', words: [{ word: '你好', start: 0, end: 1 }] })
    }
    for (const s of [
      asr,
      { ...asr, model: 'whisper-1' },
      { ...asr, model: 'whisper-1', baseUrl: 'https://api.openai.com/v1/' },
    ]) {
      expect(await transcribe(s, new Blob(['x']), f)).toMatchObject({ text: '你好', words: [{ word: '你好' }] })
    }
    expect(fields).toHaveLength(3)
    expect(fields.map((field) => field.get('response_format'))).toEqual([null, null, 'verbose_json'])
    expect(fields[2].getAll('timestamp_granularities[]')).toEqual(['segment', 'word'])
  })

  it('返回结构不对 → bad_response', async () => {
    expect(await codeOf(transcribe(asr, new Blob(['x']), respond(200, { result: 'x' })))).toBe('bad_response')
  })
})

describe('chatJson 边生成边返回（方案第 11 节：整理结果一边生成一边显示）', () => {
  /** 按服务商的流式格式（SSE）把内容分几段吐出来 */
  const sse =
    (pieces: string[], finish = 'stop'): Fetch =>
    async () => {
      const lines = pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`)
      lines.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`, 'data: [DONE]\n\n')
      const body = new ReadableStream({
        start(c) {
          // 一行一块送出；第一行再故意拆成两块，模拟网络分包
          const enc = new TextEncoder()
          const first = enc.encode(lines[0])
          c.enqueue(first.slice(0, 7))
          c.enqueue(first.slice(7))
          for (const l of lines.slice(1)) c.enqueue(enc.encode(l))
          c.close()
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }

  it('逐段回调已生成的内容，最后返回解析后的 JSON', async () => {
    const seen: string[] = []
    const r = await chatJson('text', text, 's', 'u', sse(['{"title":', '"读书', '笔记"}']), undefined, (t) =>
      seen.push(t),
    )
    expect(r).toEqual({ title: '读书笔记' })
    expect(seen.at(-1)).toBe('{"title":"读书笔记"}')
    expect(seen.length).toBeGreaterThan(1)
  })

  it('请求里要求流式返回', async () => {
    let body: Record<string, unknown> = {}
    const fetch: Fetch = async (url, init) => {
      body = JSON.parse(String(init?.body))
      return sse(['{}'])(url, init)
    }
    await chatJson('text', text, 's', 'u', fetch, undefined, () => {})
    expect(body.stream).toBe(true)
  })

  it('不需要预览时也用流式：排队超过 120 秒但一直有动静，不算超时', async () => {
    vi.useFakeTimers()
    try {
      let stream!: ReadableStreamDefaultController<Uint8Array>
      const fetch: Fetch = async () =>
        new Response(new ReadableStream({ start: (c) => (stream = c) }), {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      const result = chatJson('text', text, 's', 'u', fetch)
      const send = (line: string) => stream.enqueue(new TextEncoder().encode(line + '\n\n'))
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(50_000)
        send(': keep-alive')
      }
      send('data: ' + JSON.stringify({ choices: [{ delta: { content: '{"a":1}' }, finish_reason: 'stop' }] }))
      send('data: [DONE]')
      expect(await result).toEqual({ a: 1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('流式返回里夹着错误时，按错误说明处理', async () => {
    const fetch: Fetch = async () =>
      new Response('data: {"error":{"code":429,"message":"slow down"}}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    expect(await codeOf(chatJson('text', text, 's', 'u', fetch))).toBe('rate_limit')
  })

  it('流式输出被截断 → truncated', async () => {
    expect(await codeOf(chatJson('text', text, 's', 'u', sse(['{"a":'], 'length'), undefined, () => {}))).toBe(
      'truncated',
    )
  })

  it('流式最后一块里的用量交给 onUsage，请求里要了用量（F14）', async () => {
    let body: Record<string, unknown> = {}
    const usage = { prompt_tokens: 10, completion_tokens: 5, prompt_cache_hit_tokens: 4 }
    const fetch: Fetch = async (url, init) => {
      body = JSON.parse(String(init?.body))
      const res = await sse(['{}'])(url, init)
      const extra = `data: ${JSON.stringify({ choices: [], usage })}\n\n`
      const text = (await res.text()).replace('data: [DONE]', extra + 'data: [DONE]')
      return new Response(text, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    let got: unknown
    await chatJson(
      'text',
      text,
      's',
      'u',
      fetch,
      undefined,
      () => {},
      (u) => (got = u),
    )
    expect(body.stream_options).toEqual({ include_usage: true })
    expect(got).toEqual(usage)
  })

  it('不流式时，用量在返回的 usage 里', async () => {
    let got: unknown
    await chatJson(
      'text',
      text,
      's',
      'u',
      respond(200, { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3 } }),
      undefined,
      undefined,
      (u) => (got = u),
    )
    expect(got).toEqual({ prompt_tokens: 3 })
  })

  it('服务商不支持流式、直接返回整段时照常解析', async () => {
    const r = await chatJson(
      'text',
      text,
      's',
      'u',
      respond(200, { choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }] }),
      undefined,
      () => {},
    )
    expect(r).toEqual({ a: 1 })
  })
})

it('取消引导连接测试时，不等待不响应 AbortSignal 的通道', async () => {
  const controller = new AbortController()
  const fetch: Fetch = () => new Promise<Response>(() => {})
  const result = codeOf(testService('text', text, fetch, controller.signal))
  controller.abort()
  expect(await result).toBe('cancelled')
})
it.each(['cancelled', 'network', 'eof'] as const)('流式用量在 %s 时仍记录一次', async (ending) => {
  const abort = new AbortController()
  const usage = { prompt_tokens: 10, completion_tokens: 2 }
  const onUsage = vi.fn()
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const data = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '{}' } }], usage })
  const fetch: Fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          stream = controller
          controller.enqueue(new TextEncoder().encode(data + (ending === 'eof' ? '' : '\n')))
          if (ending === 'eof') controller.close()
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  const result = codeOf(
    chatJson(
      'text',
      text,
      's',
      'u',
      fetch,
      abort.signal,
      () => {
        if (ending === 'cancelled') abort.abort()
        if (ending === 'network') stream.error(new Error('连接中断'))
      },
      onUsage,
    ),
  )
  expect(await result).toBe(ending === 'eof' ? 'no-error' : ending)
  expect(onUsage).toHaveBeenCalledExactlyOnceWith(usage)
})

it('流式收到新数据后重新计时，连续空闲 60 秒退出', async () => {
  vi.useFakeTimers()
  const abort = new AbortController()
  try {
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const fetch: Fetch = async () =>
      new Response(new ReadableStream({ start: (controller) => (stream = controller) }), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    const result = codeOf(chatJson('text', text, 's', 'u', fetch, abort.signal, () => {}))
    await vi.advanceTimersByTimeAsync(59000)
    stream.enqueue(new TextEncoder().encode(': heartbeat\n'))
    await vi.advanceTimersByTimeAsync(59000)
    let done = false
    void result.then(() => (done = true))
    await vi.advanceTimersByTimeAsync(999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await Promise.race([result, Promise.resolve('still waiting')])).toBe('timeout')
  } finally {
    abort.abort()
    vi.useRealTimers()
  }
})

it.each([200, 503])('连接测试收到 HTTP %i 后正文卡住，仍按原定时间退出', async (status) => {
  vi.useFakeTimers()
  try {
    const pending = codeOf(testService('text', text, async () => new Response(new ReadableStream(), { status })))
    await vi.advanceTimersByTimeAsync(20000)
    expect(await Promise.race([pending, Promise.resolve('仍在等待')])).toBe('timeout')
  } finally {
    vi.useRealTimers()
  }
})

it('非流式正文传输中断时报告网络错误，避免作为格式错误重发', async () => {
  const response = new Response(
    new ReadableStream({
      start(c) {
        c.error(new TypeError('interrupted'))
      },
    }),
  )
  expect(await codeOf(chatJson('text', text, 's', 'u', async () => response))).toBe('network')
})

it('发出前检查指令与图文消息里的路径，图片数据和原消息不改', async () => {
  const image = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/Users/raw' } }
  const input = { type: 'text', text: '本次要求：查看 /Users/private/demo.txt。' }
  let sent: unknown
  await chatJson('vision', text, '参考 C:\\Private\\rule.txt', [input, image], async (_url, init) => {
    sent = JSON.parse(String(init?.body)).messages
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }))
  })
  expect(sent).toEqual([
    { role: 'system', content: '参考 local-file' },
    { role: 'user', content: [{ type: 'text', text: '本次要求：查看 local-file。' }, image] },
  ])
  expect(input.text).toContain('/Users/private/demo.txt')
})
