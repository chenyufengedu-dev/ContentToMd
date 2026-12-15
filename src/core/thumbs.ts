// 收藏库封面共用一个后台线程。一次只解码一张原图，排队时允许跳过已离开预读区的封面。
import type { coverThumbs } from './image'

type Thumbs = Awaited<ReturnType<typeof coverThumbs>>
type Reply = { id: number; error?: string } & Partial<Thumbs>

let worker: Worker | undefined
let nextId = 0
let queue: Promise<unknown> = Promise.resolve()
// 兜底处理后台线程既不回消息也不报错的情况，不能让一张坏图堵住整个列表。
const WORKER_TIMEOUT_MS = 15000

function ask(blob: Blob): Promise<Thumbs> {
  const current = (worker ??= new Worker(new URL('./thumbWorker.ts', import.meta.url), { type: 'module' }))
  const id = ++nextId
  return new Promise((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer)
      current.onmessage = current.onerror = current.onmessageerror = null
    }
    const failed = () => {
      clear()
      current.terminate()
      worker = undefined
      reject(new Error('缩略图处理线程未能完成任务。'))
    }
    const timer = setTimeout(failed, WORKER_TIMEOUT_MS)
    current.onerror = current.onmessageerror = failed
    current.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data?.id !== id) return
      clear()
      if (data.error || !data.thumb || !data.blurred) reject(new Error(data.error ?? '未能生成缩略图。'))
      else resolve({ thumb: data.thumb, blurred: data.blurred })
    }
    try {
      current.postMessage({ id, blob })
    } catch {
      failed()
    }
  })
}

export function makeThumbs(blob: Blob, signal?: AbortSignal): Promise<Thumbs> {
  const job = queue.then(() => {
    signal?.throwIfAborted()
    return ask(blob)
  })
  queue = job.catch(() => {})
  return job
}
