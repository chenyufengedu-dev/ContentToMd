import { describe, expect, it, vi } from 'vitest'
import { AppError } from './errors'
import { RETRY_WAITS, retryTransient } from './retry'

const limited = () => new AppError('rate_limit', '请求太频繁，请稍后重试')
const noSleep = async () => {}

describe('retryTransient（方案第 8 节：429 自动重试最多 2 次，间隔加长）', () => {
  it('两次 429 后成功：一共调 3 次，每次等之前告诉界面要等几秒', async () => {
    let n = 0
    const waits: number[] = []
    const r = await retryTransient(
      async () => {
        if (++n < 3) throw limited()
        return 'ok'
      },
      { onWait: (s) => waits.push(s), sleep: noSleep },
    )
    expect([r, n]).toEqual(['ok', 3])
    expect(waits).toEqual(RETRY_WAITS)
    expect(RETRY_WAITS[1]).toBeGreaterThan(RETRY_WAITS[0])
  })

  it('重试 2 次仍然 429：停下，抛出 rate_limit', async () => {
    let n = 0
    const p = retryTransient(
      async () => {
        n++
        throw limited()
      },
      { sleep: noSleep },
    )
    await expect(p).rejects.toMatchObject({ code: 'rate_limit' })
    expect(n).toBe(3)
  })

  it.each(['unavailable', 'empty_reply'] as const)('%s 也自动重试，并告诉界面是哪种情况', async (code) => {
    let n = 0
    const codes: string[] = []
    const r = await retryTransient(
      async () => {
        if (++n < 3) throw new AppError(code, '出错')
        return 'ok'
      },
      { onWait: (_, c) => codes.push(c), sleep: noSleep },
    )
    expect([r, n, codes]).toEqual(['ok', 3, [code, code]])
  })

  it.each(['network', 'timeout', 'rejected'] as const)('%s 可能已经扣费或重试没用，不自动重试', async (code) => {
    const fn = vi.fn().mockRejectedValue(new AppError(code, '出错'))
    await expect(retryTransient(fn, { sleep: noSleep })).rejects.toMatchObject({ code })
    expect(fn).toHaveBeenCalledOnce()
  })

  it('别的错误不重试', async () => {
    let n = 0
    const p = retryTransient(
      async () => {
        n++
        throw new AppError('auth', '密钥无效')
      },
      { sleep: noSleep },
    )
    await expect(p).rejects.toMatchObject({ code: 'auth' })
    expect(n).toBe(1)
  })

  it('等待时点了取消：不再重试，抛出 cancelled', async () => {
    const ctrl = new AbortController()
    let n = 0
    const p = retryTransient(
      async () => {
        n++
        throw limited()
      },
      { cancel: ctrl.signal, sleep: async () => ctrl.abort() },
    )
    await expect(p).rejects.toMatchObject({ code: 'cancelled' })
    expect(n).toBe(1)
  })
})

it('限流倒计时可立即取消，清理定时器且不重发', async () => {
  vi.useFakeTimers()
  try {
    const cancel = new AbortController()
    const send = vi.fn().mockRejectedValue(limited())
    const result = retryTransient(send, { cancel: cancel.signal }).catch((e) => e.code)
    await vi.advanceTimersByTimeAsync(1)
    cancel.abort()
    await vi.advanceTimersByTimeAsync(0)
    expect(await Promise.race([result, Promise.resolve('仍在等待')])).toBe('cancelled')
    expect(send).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
