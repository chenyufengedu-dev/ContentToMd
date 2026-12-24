// 统一的错误类：按 code 判断，不按提示文字判断（《代码规范》第 3 节）

export type ErrorCode =
  | 'insecure_url' // 接口地址不是 https
  | 'network' // 断网、连不上
  | 'timeout' // 服务响应超时
  | 'auth' // 密钥无效（401）
  | 'forbidden' // 密钥有效，但账号没有权限，例如没有实名认证（403）
  | 'balance' // 余额不足
  | 'not_found' // 接口地址或模型名不对
  | 'rate_limit' // 请求太频繁（429）
  | 'unavailable' // 服务临时故障（5xx），自动重试
  | 'rejected' // 服务不接受这个请求，重试也一样
  | 'blocked' // 内容没有通过服务商审核
  | 'too_large' // 文件超过服务商的大小限制
  | 'empty_reply' // 服务返回了空白，自动重试
  | 'bad_response' // 服务返回的结构不对
  | 'truncated' // AI 输出被截断
  | 'format' // AI 返回的不是合法 JSON，或缺少必填字段；自动重试 1 次
  | 'cancelled' // 用户点了取消
  | 'decode' // 音视频解不出声音
  | 'no_speech' // 没有识别到语音
  | 'no_text' // 提取内容时图片里没有识别到文字
  | 'too_long' // 文字太长，这种整理方式或模型装不下

/** message 是给用户看的大白话，detail 可通过“复制错误信息”提供给作者。 */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly detail = '',
  ) {
    super(message)
  }
}

/** 外壳返回的错误：第一行给用户看，其余是系统给的原因，放进「复制错误信息」 */
export class ShellError extends Error {
  readonly detail: string
  constructor(text: string) {
    const [message, ...detail] = text.split('\n')
    super(message)
    this.detail = detail.join('\n')
  }
  /** 页面用 String(e) 取文字时只拿到第一行 */
  override toString() {
    return this.message
  }
}

/** 错误文字接在句子最后时用：保证只有一个句号 */
export const sentence = (e: unknown) => String(e).replace(/。?$/, '。')

/** 重试多少次结果都一样的错误：不给「重试」，只能改内容或改设置 */
const FINAL: readonly ErrorCode[] = [
  'decode',
  'no_speech',
  'no_text',
  'too_long',
  'truncated',
  'blocked',
  'too_large',
  'rejected',
]
export const canRetry = (code?: ErrorCode) => !code || !FINAL.includes(code)

export const isAppError = (e: unknown, code?: ErrorCode): e is AppError =>
  e instanceof AppError && (code === undefined || e.code === code)

/** 把任何错误转成给用户看的一句话 + 详细信息。引导页的推荐配置传入 provider，直接说是哪家服务商 */
export function describeError(e: unknown, provider?: string): { code?: ErrorCode; message: string; detail?: string } {
  if (e instanceof AppError) {
    const named: Partial<Record<ErrorCode, string>> = {
      balance: `${provider} 账户余额不足，请先充值。`,
      auth: `${provider} 密钥无效，请检查后重新填写。`,
    }
    return { code: e.code, message: (provider && named[e.code]) || e.message, detail: e.detail || undefined }
  }
  if (e instanceof ShellError) return { message: e.message, detail: e.detail || undefined }
  return { message: '操作失败，请重试。', detail: e instanceof Error ? e.message : String(e) }
}
