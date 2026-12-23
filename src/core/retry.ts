// 请求太频繁（429）、服务临时故障（5xx）和返回空白时自动重试（方案第 8 节）：最多 2 次，间隔加长；
// 等的时候告诉界面在等什么，可以取消。连接中断不自动重试：不知道是否已经扣费，由用户决定

import { AppError, isAppError, type ErrorCode } from './errors'

/** 两次重试前各等几秒 */
export const RETRY_WAITS = [5, 15]
const TRANSIENT: readonly ErrorCode[] = ['rate_limit', 'unavailable', 'empty_reply']

function realSleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    function finish() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal?.addEventListener('abort', finish)
  })
}

export async function retryTransient<T>(
  fn: () => Promise<T>,
  opts: {
    onWait?: (seconds: number, code: ErrorCode) => void
    cancel?: AbortSignal
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<T> {
  const sleep = opts.sleep ?? realSleep
  for (let attempt = 0; ; attempt++) {
    if (opts.cancel?.aborted) throw new AppError('cancelled', '已取消')
    try {
      return await fn()
    } catch (e) {
      if (!isAppError(e) || !TRANSIENT.includes(e.code) || attempt >= RETRY_WAITS.length) throw e
      const seconds = RETRY_WAITS[attempt]
      opts.onWait?.(seconds, e.code)
      await sleep(seconds * 1000, opts.cancel)
    }
  }
}
