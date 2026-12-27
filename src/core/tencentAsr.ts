// 访问管理和极速转写用两套官方鉴权方式。只构造请求，网络、超时和取消由 services 统一处理。
import { z } from 'zod'
import { type ServiceConfig, isServiceConfigured, isTencent, PROVIDERS, validAppId } from './config'
import { AppError } from './errors'

const encode = (value: string) => new TextEncoder().encode(value)
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
const sha = async (text: string) => hex(await crypto.subtle.digest('SHA-256', encode(text)))
async function hmac(key: ArrayBuffer | string, text: string, hash = 'SHA-256') {
  const imported = await crypto.subtle.importKey(
    'raw',
    typeof key === 'string' ? encode(key) : key,
    { name: 'HMAC', hash },
    false,
    ['sign'],
  )
  return crypto.subtle.sign('HMAC', imported, encode(text))
}

function credentials(s: ServiceConfig) {
  const id = s.secretId?.trim()
  if (!isTencent(s) || !id || !/^[a-zA-Z0-9]+$/.test(id) || !s.apiKey.trim())
    throw new AppError('auth', '请检查腾讯云 SecretId 和 SecretKey。')
  return { id, key: s.apiKey.trim(), stamp: String(Math.floor(Date.now() / 1000)) }
}

export async function appIdRequest(s: ServiceConfig) {
  const { id, key, stamp } = credentials(s)
  const day = new Date(Number(stamp) * 1000).toISOString().slice(0, 10)
  const host = 'cam.tencentcloudapi.com'
  const type = 'application/json'
  const body = '{}'
  const fields = 'content-type;host'
  const canonical = ['POST', '/', '', 'content-type:' + type, 'host:' + host, '', fields, await sha(body)].join('\n')
  const algorithm = 'TC3-HMAC-SHA256'
  const scope = day + '/cam/tc3_request'
  const signingKey = await hmac(await hmac(await hmac('TC3' + key, day), 'cam'), 'tc3_request')
  const signature = hex(await hmac(signingKey, [algorithm, stamp, scope, await sha(canonical)].join('\n')))
  return {
    url: 'https://' + host + '/',
    init: {
      method: 'POST',
      body,
      headers: {
        'Content-Type': type,
        'X-TC-Action': 'GetUserAppId',
        'X-TC-Timestamp': stamp,
        'X-TC-Version': '2019-01-16',
        Authorization: `${algorithm} Credential=${id}/${scope}, SignedHeaders=${fields}, Signature=${signature}`,
      },
    },
  }
}

const CAM_RESPONSE = z.object({
  Response: z.object({ AppId: z.number().int().positive(), Error: z.never().optional() }),
})
export function readAppId(data: unknown) {
  const parsed = CAM_RESPONSE.safeParse(data)
  if (!parsed.success || !validAppId(String(parsed.data.Response.AppId)))
    throw new AppError('forbidden', '无法自动获取 AppID，请重试或手动填写。')
  return String(parsed.data.Response.AppId)
}

export async function flashRequest(s: ServiceConfig, wav: Blob) {
  const { id, key, stamp } = credentials(s)
  if (!isServiceConfigured(s)) throw new AppError('rejected', '请检查腾讯云 AppID 和转写模型。')
  const url = new URL('/asr/flash/v1/' + s.appId, PROVIDERS.tencent.url)
  url.search = new URLSearchParams({
    engine_type: s.model,
    secretid: id,
    timestamp: stamp,
    voice_format: 'wav',
    word_info: '3',
    convert_num_mode: '0',
    first_channel_only: '1',
  }).toString()
  url.searchParams.sort()
  const bytes = await hmac(key, 'POST' + url.host + url.pathname + url.search, 'SHA-1')
  const authorization = btoa(String.fromCharCode(...new Uint8Array(bytes)))
  return {
    url: url.href,
    init: {
      method: 'POST',
      body: wav,
      headers: { Authorization: authorization, 'Content-Type': 'application/octet-stream' },
    },
  }
}

const WORD = z.object({ word: z.string(), start_time: z.number(), end_time: z.number() })
const SENTENCE = z.object({
  text: z.string(),
  start_time: z.number(),
  end_time: z.number(),
  word_list: z.array(WORD).optional().catch(undefined),
})
const FLASH = z.object({
  code: z.number(),
  flash_result: z
    .array(z.object({ text: z.string(), sentence_list: z.array(SENTENCE).optional().catch(undefined) }))
    .optional()
    .catch(undefined),
})
function flashError(code: number) {
  const detail = '腾讯云转写错误码 ' + code
  switch (code) {
    case 4002:
      return new AppError('auth', '请检查腾讯云密钥、AppID 和电脑时间。', detail)
    case 4003:
      return new AppError('forbidden', '请在腾讯云开通录音文件识别极速版。', detail)
    case 4004:
    case 4005:
      return new AppError('balance', '请检查腾讯云转写额度和账户余额。', detail)
    case 4006:
      return new AppError('rate_limit', '请求太频繁，请稍后重试。', detail)
    case 4007:
      return new AppError('decode', '腾讯云无法读取这段音频。', detail)
    case 4008:
    case 4009:
      return new AppError('network', '上传中断，请检查网络后重试。', detail)
    case 4011:
      return new AppError('too_large', '音频超过腾讯云的大小限制。', detail)
    case 5001:
    case 5002:
      return new AppError('unavailable', '腾讯云转写暂不可用，请稍后重试。', detail)
    default:
      return new AppError('rejected', '腾讯云未接受转写请求，请检查转写配置。', detail)
  }
}
export function flashResult(data: unknown) {
  const parsed = FLASH.safeParse(data)
  if (parsed.success && parsed.data.code !== 0) throw flashError(parsed.data.code)
  const channel = parsed.success ? parsed.data.flash_result?.[0] : undefined
  if (!channel) throw new AppError('bad_response', '腾讯云转写结果异常，请重试。')
  // 极速版的词时间从本句起算。先换成当前音频段内的秒数，整段偏移由转写流程加一次。
  const segments = channel.sentence_list?.map((sentence) => ({
    text: sentence.text,
    start: sentence.start_time / 1000,
    end: sentence.end_time / 1000,
    words: sentence.word_list?.map((word) => ({
      word: word.word,
      start: (word.start_time + sentence.start_time) / 1000,
      end: (word.end_time + sentence.start_time) / 1000,
    })),
  }))
  return { text: channel.text, segments }
}
