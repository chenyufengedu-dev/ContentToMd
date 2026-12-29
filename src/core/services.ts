// 服务接入层：OpenAI 兼容接口。fetch 由外壳注入，这里不依赖 Tauri（方案第 11、12.1 节）

import type { ServiceConfig, ServiceKind } from './config'
import {
  SERVICE_LABELS,
  checkBaseUrl,
  hasTencentFields,
  isServiceConfigured,
  isTencent,
  providerOf,
  PROVIDERS,
} from './config'
import { appIdRequest, flashRequest, flashResult, readAppId } from './tencentAsr'
import { toWav, cleanTranscript, hasSpeech, testAudio, wavSeconds } from './audio'
import { transcribeTiming } from './transcript'
import { AppError, isAppError } from './errors'
import { usageSchema, type Usage } from './cost'
import { z } from 'zod'
import { redactLocalPaths } from './modelPrivacy'

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** 超时：文字和图片 120 秒，转写 300 秒（方案第 8 节） */
export const TIMEOUT_MS: Record<ServiceKind, number> = { text: 120_000, vision: 120_000, asr: 300_000 }
const TEST_TIMEOUT_MS = 20_000

const join = (base: string, path: string) => base.trim().replace(/\/+$/, '') + path

async function request(
  kind: ServiceKind,
  fetch: Fetch,
  url: string,
  init: RequestInit,
  timeoutMs = TIMEOUT_MS[kind],
  cancel?: AbortSignal,
  responseType: 'json' | 'stream' = 'json',
) {
  const tencent = url.startsWith(PROVIDERS.tencent.url + '/asr/flash/v1/') || url === 'https://cam.tencentcloudapi.com/'
  // 服务或网络库有时会在错误中回显鉴权信息，不能随「复制错误信息」带出去。
  const diagnostic = (text: string) => {
    if (tencent) return ''
    const headers = init.headers
    const token = headers && 'Authorization' in headers ? headers.Authorization.replace(/^Bearer /, '') : ''
    if (!token) return text
    const escaped = JSON.stringify(token).slice(1, -1)
    const masked = escaped === token ? text : text.replaceAll(escaped, '****')
    return masked.replaceAll(token, '****')
  }
  const insecure = checkBaseUrl(tencent ? url.split('?')[0] : url)
  if (insecure) throw new AppError('insecure_url', insecure)
  if (cancel?.aborted) throw new AppError('cancelled', '已取消') // 分段转写时，取消后不再发下一段
  const ctrl = new AbortController()
  // 取消、超时都立刻结束等待：有的请求通道（Tauri 的 http 插件，转写走这条）上传中不理会中止信号，
  // 不能等它自己停下来
  let stop: (e: AppError) => void = () => {}
  const stopped = new Promise<never>((_, reject) => {
    stop = (e) => {
      reject(e)
      ctrl.abort()
    }
  })
  stopped.catch(() => {}) // 没取消、没超时时这个 Promise 一直挂着，不算未处理的错误
  const timer = setTimeout(
    () =>
      stop(
        new AppError(
          'timeout',
          timeoutMs === TEST_TIMEOUT_MS ? '连接超时，请稍后重试。' : '服务响应超时，请稍后重试。',
          `超过 ${timeoutMs / 1000} 秒`,
        ),
      ),
    timeoutMs,
  )
  const onCancel = () => stop(new AppError('cancelled', '已取消'))
  cancel?.addEventListener('abort', onCancel)
  try {
    // 保留外部信号的连接，收到响应头后取消也能停止下载响应体。
    const signal = cancel ? AbortSignal.any([ctrl.signal, cancel]) : ctrl.signal
    const res = await Promise.race([fetch(url, { ...init, redirect: 'error', signal }), stopped])
    if (!res.ok) {
      const body = await Promise.race([res.text(), stopped])
      throw responseError(kind, res.status, diagnostic(body))
    }
    // 流式输出接管计时，普通响应和错误正文共用从发送开始的期限。
    if (responseType === 'stream' && res.body && /event-stream/i.test(res.headers.get('Content-Type') ?? ''))
      return { stream: res.body, diagnostic }
    const data = await Promise.race([res.json(), stopped])
    return { data, diagnostic }
  } catch (e) {
    if (e instanceof AppError) throw e // 上面的取消、超时
    if (cancel?.aborted) throw new AppError('cancelled', '已取消')
    if (e instanceof SyntaxError) throw new AppError('bad_response', '服务返回内容异常，请重试。')
    const timedOut = ctrl.signal.aborted
    throw timedOut
      ? new AppError('timeout', '服务响应超时，请稍后重试。')
      : new AppError('network', '连接失败，请检查网络及接口地址。', diagnostic(String(e)))
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener('abort', onCancel)
  }
}

// 各家服务的编号用法不统一，先看它返回的说明，看不出来再按编号判断
const SAYS = {
  balance: /insufficient[\s_-]*(balance|quota|funds|credit)|\bbalance\b|_balance|余额|欠费|arrear|quota/i,
  badKey:
    /(invalid|incorrect|expired|无效|错误)[^,.，。]{0,24}(api[\s_-]*key|token|密钥)|(api[\s_-]*key|密钥)[^,.，。]{0,24}(invalid|incorrect|expired|无效|错误|过期)/i,
  tooLong:
    /context[\s_-]*(length|window)|maximum[\s_-]*(context|(input|prompt)[\s_-]*(tokens?|length))|input[^,.，。]{0,20}too long|prompt is too long|range of input length|too many (input )?tokens|(输入|内容|上下文|文本)[^,.，。]{0,12}(过长|超长|超过|超出)/i,
  blocked:
    /content[\s_-]*(exists[\s_-]*risk|filter|policy|moderation)|data[\s_-]*inspection|inappropriate content|内容[^,.，。]{0,10}(审核|违规|安全)|敏感/i,
}

function responseError(kind: ServiceKind, status: number, body: string) {
  const name = SERVICE_LABELS[kind]
  const detail = `HTTP ${status} ${body.slice(0, 500)}`
  if (status === 408 || status >= 500) return new AppError('unavailable', `${name}暂不可用，请稍后重试。`, detail)
  if (status === 402 || SAYS.balance.test(body))
    return new AppError('balance', `${name}余额不足，请充值后重试。`, detail)
  if (status === 429) return new AppError('rate_limit', '请求太频繁，请稍后重试。', detail)
  if (status === 401) return new AppError('auth', `${name}密钥无效，请到设置中检查。`, detail)
  if (SAYS.blocked.test(body)) return new AppError('blocked', '内容未通过服务商审核，无法整理。', detail)
  if (status === 403)
    return SAYS.badKey.test(body)
      ? new AppError('auth', `${name}密钥无效，请到设置中检查。`, detail)
      : new AppError('forbidden', `${name}没有使用权限，请到服务商官网检查实名认证和账号权限。`, detail)
  if (kind !== 'asr' && SAYS.tooLong.test(body))
    return new AppError('too_long', '内容超过模型的长度上限，请缩短内容或更换模型。', detail)
  if (status === 413) return new AppError('too_large', '文件超过服务商的大小限制。', detail)
  if (status === 404 || (status === 400 && /model/i.test(body)))
    return new AppError('not_found', `${name}接口或模型不存在，请检查地址和模型名。`, detail)
  return new AppError('rejected', `${name}不接受此请求，请检查接口地址和模型名。`, detail)
}

// 续做、分段和重试也要检查实际接收材料的服务。获取模型列表时允许尚未选择模型。
function requireService(kind: ServiceKind, s: ServiceConfig) {
  if (isServiceConfigured(s)) return
  const insecure = checkBaseUrl(s.baseUrl)
  if (insecure) throw new AppError('insecure_url', insecure)
  throw new AppError('auth', '请先在设置中配置' + SERVICE_LABELS[kind] + '服务。')
}

function bearer(s: ServiceConfig) {
  if (hasTencentFields(s) || isTencent(s)) throw new AppError('rejected', '请检查服务商和密钥。')
  return { Authorization: 'Bearer ' + s.apiKey.trim() }
}

const MODEL_LIST = z.object({
  data: z.array(
    z
      .object({ id: z.string().trim().min(1).max(256) })
      .nullable()
      .catch(null),
  ),
})
function relevantModel(kind: ServiceKind, model: string, provider: ReturnType<typeof providerOf>) {
  if (provider === 'custom' || provider === 'deepseek') return true
  if (kind === 'asr') return /whisper|transcrib|sensevoice|telespeech|\basr\b/i.test(model)
  if (/embed|rerank|moderation|tts|image-|dall-e|whisper|transcrib|realtime|audio|video|sora/i.test(model)) return false
  if (kind === 'text') return true
  return /-vl|vision|omni|glm-\d[.\d]*v|gpt-4[o.]|gpt-[5-9]|^o[134]/i.test(model)
}

export async function listModels(kind: ServiceKind, s: ServiceConfig, fetch: Fetch, cancel?: AbortSignal) {
  const provider = providerOf(s.baseUrl)
  const { data } = await request(
    kind,
    fetch,
    join(s.baseUrl, '/models'),
    { method: 'GET', headers: bearer(s) },
    TEST_TIMEOUT_MS,
    cancel,
  )
  const parsed = MODEL_LIST.safeParse(data)
  const models = new Set<string>()
  const token = s.apiKey.trim()
  if (parsed.success)
    for (const item of parsed.data.data) {
      if (item && !(token && item.id.includes(token)) && relevantModel(kind, item.id, provider)) models.add(item.id)
    }
  if (!models.size) throw new AppError('bad_response', '未能获取模型列表。可手动填写模型名。')
  return [...models]
}

export async function getTencentAppId(s: ServiceConfig, fetch: Fetch, cancel?: AbortSignal) {
  const { url, init } = await appIdRequest(s)
  const { data } = await request('asr', fetch, url, init, TEST_TIMEOUT_MS, cancel)
  return readAppId(data)
}

/** 64×64 白色 PNG，部分看图服务拒绝边长过小的图片。 */
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAXklEQVR4nO3PMQ0AMAzAsPInvYLYYVWKESTzjhsd8KsBrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BbQHKU9LC7/CP1AAAAABJRU5ErkJggg=='

/** 测试连接：用最小的请求确认地址、模型和密钥都能用。 */
export async function testService(
  kind: ServiceKind,
  s: ServiceConfig,
  fetch: Fetch,
  cancel?: AbortSignal,
  detected?: (timing: NonNullable<ServiceConfig['timing']>) => void,
): Promise<void> {
  // 测试连接时密钥框就在旁边，不用叫人去设置里检查。
  const failed = (e: unknown): never => {
    throw isAppError(e, 'auth') && !isTencent(s)
      ? new AppError('auth', `${SERVICE_LABELS[kind]}密钥无效，请检查后重新填写。`, e.detail)
      : e
  }
  if (kind === 'asr') {
    // 引导页仍发送半秒静音。设置页只用内置样音，不读取用户文件。
    const wav = detected ? testAudio() : toWav(new Float32Array(8000))
    const result = await transcribe(s, wav, fetch, cancel, TEST_TIMEOUT_MS).catch(failed)
    const text = cleanTranscript(result.text)
    if (detected) {
      if (!hasSpeech(text)) throw new AppError('bad_response', '语音转写结果异常，请重试。')
      const cues = transcribeTiming(text, result, wavSeconds(wav), 0, 0)
      detected(cues.some((c) => c.words?.length) ? 'word' : cues.length ? 'sentence' : 'text')
    }
    return
  }
  requireService(kind, s)
  const content =
    kind === 'vision'
      ? [
          { type: 'text', text: '回复 OK' },
          { type: 'image_url', image_url: { url: TINY_PNG } },
        ]
      : '回复 OK'
  const { data } = await request(
    kind,
    fetch,
    join(s.baseUrl, '/chat/completions'),
    {
      method: 'POST',
      headers: { ...bearer(s), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: s.model.trim(),
        ...(providerOf(s.baseUrl) === 'openai' ? { max_completion_tokens: 5 } : { max_tokens: 5 }),
        messages: [{ role: 'user', content }],
      }),
    },
    TEST_TIMEOUT_MS,
    cancel,
  ).catch(failed)
  const choice = data?.choices?.[0]
  checkFinish(kind, choice?.finish_reason)
  // 测试只允许少量输出。额度用完可没有可见文字，但仍要有合法的回复结构。
  const answer = choice?.message?.content
  const valid =
    typeof answer === 'string'
      ? answer.trim() !== '' || choice.finish_reason === 'length'
      : answer === null && choice?.finish_reason === 'length'
  if (!valid || data.error || choice.error)
    throw new AppError('bad_response', '服务返回内容异常，请检查接口地址和模型名。')
}

// 不保留服务返回的诊断、模型或原始响应。时间字段单独验证，坏时间不能让已付费的文字失效。
const TRANSCRIPTION = z.object({ text: z.string(), segments: z.unknown().optional(), words: z.unknown().optional() })

export async function transcribe(
  s: ServiceConfig,
  wav: Blob,
  fetch: Fetch,
  cancel?: AbortSignal,
  timeout = TIMEOUT_MS.asr,
) {
  requireService('asr', s)
  if (isTencent(s)) {
    const { url, init } = await flashRequest(s, wav)
    const { data } = await request('asr', fetch, url, init, timeout, cancel)
    return flashResult(data)
  }
  const url = join(s.baseUrl, '/audio/transcriptions')
  const form = new FormData()
  form.append('model', s.model.trim())
  form.append('file', wav, 'audio.wav')
  if (s.model.trim() === 'whisper-1' && providerOf(s.baseUrl) === 'openai') {
    form.append('response_format', 'verbose_json')
    form.append('timestamp_granularities[]', 'segment')
    form.append('timestamp_granularities[]', 'word')
  }
  const { data } = await request(
    'asr',
    fetch,
    url,
    {
      method: 'POST',
      headers: bearer(s),
      body: form,
    },
    timeout,
    cancel,
  )
  const result = TRANSCRIPTION.safeParse(data)
  if (!result.success || data.error) throw new AppError('bad_response', '语音转写结果异常，请重试。')
  return result.data
}

function checkFinish(kind: ServiceKind, finish: unknown) {
  if (finish === 'content_filter')
    throw new AppError('blocked', '内容未通过服务商审核，无法整理。', 'finish_reason=content_filter')
  if (finish === 'insufficient_system_resource')
    throw new AppError('unavailable', `${SERVICE_LABELS[kind]}暂不可用，请稍后重试。`, `finish_reason=${finish}`)
}

/** 有的模型会在 JSON 外面包一层代码块、思考过程或说明文字，去掉外层再解析 */
function parseJson(content: string): unknown {
  try {
    return JSON.parse(content)
  } catch (e) {
    const text = content.replace(/^\s*<think>[\s\S]*?<\/think>/, '')
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end < start) throw e
    return JSON.parse(text.slice(start, end + 1))
  }
}

// 也覆盖分享文字、本次要求和旧草稿带回的内容。只检查文字，不扫描图片数据。
function modelMessage(user: unknown) {
  if (typeof user === 'string') return redactLocalPaths(user)
  if (!Array.isArray(user)) return user
  return user.map((part) =>
    part?.type === 'text' && typeof part.text === 'string' ? { ...part, text: redactLocalPaths(part.text) } : part,
  )
}

/**
 * 文字整理 / 看图理解：要求返回 JSON 对象，返回解析后的对象。
 * 一律用流式请求：排队或写得慢时服务会不断发信号，只有连续 60 秒没有动静才算超时（方案第 11 节）。
 * 传了 onText 时，边生成边把已生成的内容交出去（处理中的预览框用）；服务商不支持流式、直接返回整段时照常解析
 */
export async function chatJson(
  kind: 'text' | 'vision',
  s: ServiceConfig,
  system: string,
  user: unknown,
  fetch: Fetch,
  cancel?: AbortSignal,
  onText?: (soFar: string) => void,
  /** 这次调用用了多少 tokens（F14 费用记录）；服务没返回用量时不调用 */
  onUsage?: (u: Usage) => void,
): Promise<unknown> {
  requireService(kind, s)
  const res = await request(
    kind,
    fetch,
    join(s.baseUrl, '/chat/completions'),
    {
      method: 'POST',
      headers: { ...bearer(s), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: s.model.trim(),
        response_format: { type: 'json_object' },
        stream: true,
        stream_options: { include_usage: true },
        messages: [
          { role: 'system', content: redactLocalPaths(system) },
          { role: 'user', content: modelMessage(user) },
        ],
      }),
    },
    undefined,
    cancel,
    'stream',
  )
  let content: unknown
  let finish: unknown
  let complete = true
  function recordUsage(raw: unknown) {
    if (!onUsage) return
    const parsed = usageSchema.safeParse(raw)
    if (parsed.success) onUsage(parsed.data)
  }
  if (res.stream) {
    ;({ content, finish, complete } = await readStream(kind, res.stream, res.diagnostic, onText, cancel, recordUsage))
  } else {
    const data = res.data
    if (cancel?.aborted) throw new AppError('cancelled', '已取消')
    content = data?.choices?.[0]?.message?.content
    finish = data?.choices?.[0]?.finish_reason
    if (data?.usage) recordUsage(data.usage)
  }
  checkFinish(kind, finish)
  // 先于空白判断：思考用完输出额度时正文也是空的，原样重发只会再花一次钱
  if (finish === 'length') throw new AppError('truncated', '整理结果被截断，请减少内容后重试。', 'finish_reason=length')
  // 写完了却只有空白：JSON 模式偶尔会这样，再试一次就好。没写完的是连接断了
  if (typeof content === 'string' && !content.trim() && complete)
    throw new AppError('empty_reply', '服务返回内容异常，请重试。', `finish_reason=${res.diagnostic(String(finish))}`)
  if (typeof content !== 'string' || !content.trim()) throw new AppError('bad_response', '服务返回内容异常，请重试。')
  try {
    return parseJson(content)
  } catch {
    if (!complete) throw new AppError('network', '连接已中断，请检查网络后重试。')
    throw new AppError('format', '整理结果格式异常，请重试。', res.diagnostic(content).slice(0, 500))
  }
}

/** 读流式返回（SSE）：每行 data: {...}，内容在 choices[0].delta.content，以 data: [DONE] 结束 */
async function readStream(
  kind: ServiceKind,
  body: ReadableStream<Uint8Array>,
  diagnostic: (text: string) => string,
  onText?: (soFar: string) => void,
  cancel?: AbortSignal,
  onUsage?: (usage: unknown) => void,
): Promise<{ content: string; finish: unknown; complete: boolean }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let content = ''
  let finish: unknown
  let usage: unknown
  let ended = false
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => void reader.cancel().catch(() => {})
  const armTimeout = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      stop()
    }, 60_000)
  }
  const consume = (lines: string[]) => {
    const before = content.length
    for (const line of lines) {
      const m = /^data:\s*(.*)$/.exec(line.trim())
      if (!m) continue
      if (m[1] === '[DONE]') {
        ended = true
        break
      }
      const chunk = JSON.parse(m[1])
      if (chunk?.usage) usage = chunk.usage
      if (chunk?.error)
        throw responseError(
          kind,
          typeof chunk.error.code === 'number' ? chunk.error.code : 500,
          diagnostic(JSON.stringify(chunk.error)),
        )
      const choice = chunk?.choices?.[0]
      if (typeof choice?.delta?.content === 'string') content += choice.delta.content
      if (choice?.finish_reason) finish = choice.finish_reason
    }
    if (content.length !== before) onText?.(content)
  }
  cancel?.addEventListener('abort', stop)
  try {
    if (cancel?.aborted) throw new AppError('cancelled', '已取消')
    armTimeout()
    for (;;) {
      const { done, value } = await reader.read()
      if (cancel?.aborted || timedOut) break
      if (done) {
        consume([buf + decoder.decode()])
        break
      }
      if (value.byteLength) armTimeout()
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      consume(lines)
      if (ended) break
    }
    if (cancel?.aborted) throw new AppError('cancelled', '已取消')
    if (timedOut) throw new AppError('timeout', '连续 60 秒未收到整理结果，请稍后重试。')
  } catch (e) {
    if (cancel?.aborted) throw new AppError('cancelled', '已取消')
    if (e instanceof AppError) throw e
    if (e instanceof SyntaxError) throw new AppError('bad_response', '服务返回内容异常，请重试。')
    throw new AppError('network', '连接已中断，请检查网络后重试。', diagnostic(String(e)))
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener('abort', stop)
    stop()
    if (usage) onUsage?.(usage)
  }
  return { content, finish, complete: ended || finish != null }
}
