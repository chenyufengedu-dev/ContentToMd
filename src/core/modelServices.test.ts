import { expect, it, vi, afterEach } from 'vitest'
import { defaultConfig, isServiceConfigured, parseConfig } from './config'
import { listModels, getTencentAppId, transcribe, testService, type Fetch } from './services'
import { transcribeTiming } from './transcript'

const tencent = {
  baseUrl: 'https://asr.cloud.tencent.com',
  model: '16k_zh',
  apiKey: 'example-only',
  secretId: 'testid',
  appId: '1250000068',
}
const wav = new Blob(['audio'])
// 固定 UTC 时间，与独立生成的官方协议签名向量比对。
function fixedTime() {
  vi.spyOn(Date, 'now').mockReturnValue(1704067200000)
}
afterEach(() => vi.restoreAllMocks())
it('自动取腾讯云 AppID 只向 CAM 发送签名，不把账号编号当成 AppID', async () => {
  const fetch: Fetch = async (url, init) => {
    expect(url).toBe('https://cam.tencentcloudapi.com/')
    expect(init?.redirect).toBe('error')
    const headers = new Headers(init?.headers)
    expect(headers.get('x-tc-action')).toBe('GetUserAppId')
    expect(headers.get('x-tc-version')).toBe('2019-01-16')
    expect(headers.get('x-tc-timestamp')).toBe('1704067200')
    expect(headers.get('authorization')).toBe(
      'TC3-HMAC-SHA256 Credential=testid/2024-01-01/cam/tc3_request, SignedHeaders=content-type;host, Signature=3b632a0084b5a642f3fe8dd02b4a04c11df7b9953ea5465475155e3bf4ce97a5',
    )
    expect(init?.body).toBe('{}')
    return Response.json({ Response: { Uin: '100000000000', AppId: 1250000068 } })
  }
  fixedTime()
  expect(await getTencentAppId(tencent, fetch)).toBe(tencent.appId)
  await expect(getTencentAppId(tencent, async () => Response.json({ Response: { Uin: '123456' } }))).rejects.toThrow()
})
it('腾讯云使用原始声音、句内词偏移和整段偏移，签名与实际地址一致', async () => {
  const fetch: Fetch = async (url, init) => {
    const target = new URL(url)
    expect(target.origin + target.pathname).toBe(tencent.baseUrl + '/asr/flash/v1/' + tencent.appId)
    expect(target.searchParams.get('word_info')).toBe('3')
    expect(target.searchParams.get('engine_type')).toBe('16k_zh')
    expect(target.searchParams.get('convert_num_mode')).toBe('0')
    expect(init?.body).toBe(wav)
    expect([...target.searchParams.keys()]).toEqual([...target.searchParams.keys()].sort())
    expect(new Headers(init?.headers).get('authorization')).toBe('A3Yn7SbWgcPu/2BT7q4scR6IY2U=')
    return Response.json({
      code: 0,
      flash_result: [
        {
          text: '早。你好！',
          sentence_list: [
            { text: '早。', start_time: 50, end_time: 900 },
            {
              text: '你好！',
              start_time: 1500,
              end_time: 2300,
              word_list: [{ word: '你好', start_time: 200, end_time: 720 }],
            },
          ],
        },
      ],
    })
  }
  fixedTime()
  const data = await transcribe(tencent, wav, fetch)
  expect(transcribeTiming(data.text, data, 3, 5, 600)[1]).toMatchObject({
    start: 601.5,
    from: 7,
    words: [{ start: 601.7, end: 602.22, from: 7 }],
  })
  const plain = await transcribe(tencent, wav, async () =>
    Response.json({ code: 0, flash_result: [{ text: '文字', sentence_list: 'bad' }] }),
  )
  expect(plain.text).toBe('文字')
})
it('腾讯云凭据和暂存配置可重开，损坏的地址或 AppID 不发送请求', async () => {
  const config = defaultConfig()
  config.services.asr = tencent
  const loaded = parseConfig(JSON.stringify({ ...config, pendingServices: config.services }))
  expect(loaded.pendingServices?.asr).toMatchObject(tencent)
  expect(loaded.services.asr).toMatchObject(tencent)
  const fetch = vi.fn()
  for (const s of [
    { ...tencent, baseUrl: 'https://example.org' },
    { ...tencent, appId: '../' },
    { ...tencent, secretId: '' },
  ]) {
    expect(isServiceConfigured(s)).toBe(false)
    await expect(transcribe(s, wav, fetch)).rejects.toThrow()
  }
  await expect(listModels('asr', tencent, fetch)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})
it.each([
  [4002, 'auth'],
  [4003, 'forbidden'],
  [4004, 'balance'],
  [4006, 'rate_limit'],
  [5001, 'unavailable'],
])('腾讯云业务码 %i 不能显示连接成功', async (code, expected) => {
  await expect(
    testService('asr', tencent, async () => Response.json({ code, message: 'private data' })),
  ).rejects.toMatchObject({ code: expected, detail: expect.not.stringContaining('private data') })
})
it('兼容模型列表去重，过滤无关项并允许自定义，关闭跳转', async () => {
  const s = {
    ...defaultConfig().services.vision,
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/',
    apiKey: 'sample',
  }
  const fetch: Fetch = async (url, init) => {
    expect(url).toBe(s.baseUrl + 'models')
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sample')
    return Response.json({ data: [{ id: 'qwen-vl-plus' }, { id: 'qwen-plus' }, { id: 'qwen-vl-plus' }, {}] })
  }
  expect(await listModels('vision', s, fetch)).toEqual(['qwen-vl-plus'])
  await expect(listModels('vision', s, async () => Response.json({ data: [] }))).rejects.toThrow()
})
it('服务回显密钥时，模型候选和可复制的网络错误都不含密钥', async () => {
  const s = { ...defaultConfig().services.text, baseUrl: 'https://example.net/v1', apiKey: 'test-only' }
  const fetch: Fetch = async () => Response.json({ data: [{ id: 'chat' }, { id: 'echo-' + s.apiKey }] })
  expect(await listModels('text', s, fetch)).toEqual(['chat'])
  await expect(
    testService('text', s, async () => {
      throw new Error('failed: Bearer ' + s.apiKey)
    }),
  ).rejects.toMatchObject({ code: 'network', detail: expect.not.stringContaining(s.apiKey) })
})
it('服务在成功响应里明确报错时不启用配置，测试不复制服务返回的凭据', async () => {
  const services = defaultConfig().services
  for (const k of ['text', 'vision', 'asr'] as const) {
    const s = { ...services[k], apiKey: 'test-only' }
    const data =
      k === 'asr'
        ? { text: '', error: { message: 'unauthorized' } }
        : { choices: [{ message: { content: null }, finish_reason: 'insufficient_system_resource' }] }
    await expect(
      testService(
        k,
        s,
        async () => Response.json(data),
        undefined,
        () => {},
      ),
    ).rejects.toMatchObject({ code: k === 'asr' ? 'bad_response' : 'unavailable' })
    await expect(
      testService(k, s, async () => new Response('denied ' + s.apiKey, { status: 401 })),
    ).rejects.toMatchObject({ detail: expect.not.stringContaining(s.apiKey) })
  }
})

it('转写接口返回网页或错误对象不能通过测试，空文字不猜测时间能力', async () => {
  const asr = { ...defaultConfig().services.asr, baseUrl: 'https://example.net/v1', apiKey: 'sample' }
  for (const body of ['<html/>', '{"error":1}'])
    await expect(testService('asr', asr, async () => new Response(body))).rejects.toMatchObject({
      code: 'bad_response',
    })
  const detected = vi.fn()
  // 引导页发的是静音，设置页发的示例语音应当能转写出文字。
  const empty = async () => Response.json({ text: '' })
  await expect(testService('asr', asr, empty)).resolves.toBeUndefined()
  await expect(testService('asr', asr, empty, undefined, detected)).rejects.toMatchObject({ code: 'bad_response' })
  expect(detected).not.toHaveBeenCalled()
  await testService(
    'asr',
    asr,
    async () => Response.json({ text: '你好', segments: [{ text: '你好', start: 0, end: 0.5 }] }),
    undefined,
    detected,
  )
  expect(detected).toHaveBeenCalledWith('sentence')
})
