import { expect, it, vi } from 'vitest'
import { makeThumbs } from './thumbs'

it('后台线程报错时结束当前任务，跳过已取消的排队任务并重建线程', async () => {
  let workers = 0
  const posted: Blob[] = []
  const terminate = vi.fn()
  vi.stubGlobal(
    'Worker',
    class {
      instance = ++workers
      terminate = terminate
      onerror?: () => void
      onmessage?: (event: { data: { id: number; thumb: Blob; blurred: Blob } }) => void
      postMessage({ id, blob }: { id: number; blob: Blob }) {
        posted.push(blob)
        if (this.instance === 1) this.onerror?.()
        else this.onmessage?.({ data: { id, thumb: blob, blurred: blob } })
      }
    },
  )
  try {
    const controller = new AbortController()
    const blob = new Blob(['next'])
    const jobs = [makeThumbs(new Blob()), makeThumbs(new Blob(), controller.signal), makeThumbs(blob)]
    controller.abort()
    const settled = Promise.allSettled(jobs)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(terminate).toHaveBeenCalledOnce()
    expect((await settled).map((r) => r.status)).toEqual(['rejected', 'rejected', 'fulfilled'])
    expect(posted).toHaveLength(2)
    expect(posted[1]).toBe(blob)
  } finally {
    vi.unstubAllGlobals()
  }
})
