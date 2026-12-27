import { AI_LONG_EDGE, encodeAiImage } from './image'
import { AppError } from './errors'
import type { MediaRange } from './audio'

export type FrameMode = '要点提炼' | '视觉收藏'

export interface VideoFrame {
  time: number
  url: string
}
export const MAX_VIDEO_FRAMES = 9
export const frameSeconds = (time: number) => Number(time.toFixed(2))
const W = 96,
  H = 64
const SIMILAR = 14
const SCENE_CHANGE = 23
const MIN_DIFFERENCE = 3
// 局部加权比通常的去重更严格，给压缩噪点留出半个去重阈值。
const STILL_CHANGE = MIN_DIFFERENCE / 2
const MAX_URL_BYTES = 4 * 1024 * 1024

function feature(time: number, rgba: Uint8ClampedArray) {
  const y = new Uint8Array(W * H)
  let edge = 0
  // 排除底部字幕对清晰度的影响
  const area = W * 55
  for (let j = 0; j < y.length; j++) {
    y[j] = (rgba[4 * j] * 3 + rgba[4 * j + 1] * 6 + rgba[4 * j + 2]) / 10
    if (j % W && j < area) edge += Math.abs(y[j] - y[j - 1])
  }
  return { time, y, edge: edge / area }
}
type Sample = ReturnType<typeof feature>

// 8×8 分块，兼顾局部界面变化和整屏切换，底部字幕降权。
function difference(a: Sample, b: Sample, detail = false) {
  let sum = 0,
    local = 0,
    bodyPeak = 0,
    detailBlocks = 0,
    changed = 0
  for (let r = 0; r < H; r += 8)
    for (let x = 0; x < W; x += 8) {
      let m = 0
      for (let z = 0; z < 8; z++)
        for (let u = 0; u < 8; u++) {
          const j = (r + z) * W + x + u
          m += Math.abs(a.y[j] - b.y[j])
        }
      m /= 64
      if (r >= H * 0.75) m *= 0.25
      else if (detail) {
        bodyPeak = Math.max(bodyPeak, m)
        // 细字可能只占块高的八分之一，分散在几个块里。
        if (m >= 8) detailBlocks++
      }
      if (m > 16) changed++
      sum += m
      local = Math.max(local, m)
    }
  const mean = sum / ((W * H) / 64)
  // 正文里一处强变化或多处细小变化都值得保留，底部字幕不参与额外加权。
  if (detail && mean < 3 && changed <= 8 && (bodyPeak >= 36 || (bodyPeak >= 12 && detailBlocks >= 2))) {
    return Math.max(SCENE_CHANGE, bodyPeak / 2)
  }
  return mean + Math.min(50, local) * 0.06 + changed * 0.12
}

export function selectFrameTimes(samples: Sample[], duration: number, mode: FrameMode) {
  const detail = mode === '要点提炼'
  const middle = samples[Math.floor(samples.length / 2)]
  const still = samples.filter((a) => difference(a, middle) < SCENE_CHANGE).length / samples.length
  const short = duration < 40
  // 静态长视频仍以一张为主，允许明显不同的片段及结尾入选。
  const mostlyStill = !short && still > 0.85
  const limit = short ? 6 : MAX_VIDEO_FRAMES
  const changes = samples.map((a, i) => (i === 0 ? 0 : difference(a, samples[i - 1])))
  let choices = samples.flatMap((a, i) => {
    if (a.edge <= 1) return []
    const next = changes[i + 1] ?? 0
    const change = i === 0 ? next : changes[i]
    const stillNeighbor = change < STILL_CHANGE || (i + 1 < samples.length && next < STILL_CHANGE)
    // 小范围闪动后立即恢复原画面，短片的宽松去重容易把这类光标当作新内容。
    if (detail && !stillNeighbor && i > 0 && i + 1 < samples.length && Math.max(change, next) < SIMILAR) {
      if (difference(samples[i - 1], samples[i + 1]) < STILL_CHANGE) return []
    }
    // 前后都突变的单帧可能是转场，降权但不直接排除。
    const transition = changes[i] > SCENE_CHANGE && next > SCENE_CHANGE
    const stable = Math.min(1, a.edge / 12) * 6 - Math.min(8, change / 6) - (transition ? 8 : 0)
    return {
      ...a,
      stable,
      settled: change < SIMILAR,
      inspectDetail: detail && stillNeighbor,
      dist: Infinity,
      gap: Infinity,
    }
  })
  const times: number[] = []
  type Candidate = (typeof choices)[number]
  const isNewScene = (a: Candidate) => a.settled && a.dist >= SCENE_CHANGE
  const score = (a: Candidate) => {
    if (!times.length) return a.stable
    // 稳定且内容不同的连续页面，只需一半时间间隔就能获得相同的覆盖分。
    const coverage = (a.gap / duration) * 300 * (isNewScene(a) ? 2 : 1)
    return a.stable + Math.min(30, a.dist) + Math.min(34, coverage)
  }
  // 先取清晰稳定的一帧，再同时考虑与已选画面的区别及时间覆盖。
  while (choices.length) {
    // 片尾可能是成果，也可能是片尾广告。只用剩余名额，避免抢占正文中的关键内容。
    const main = choices.filter((a) => a.time < duration * 0.975)
    const best = (main.length ? main : choices).reduce((a, b) => (score(a) >= score(b) ? a : b))
    if (!short && best.dist < SIMILAR && best.gap < duration * 0.09) {
      choices = choices.filter((a) => a !== best)
      continue
    }
    times.push(best.time)
    if (times.length === limit) break
    choices = choices.filter((a) => {
      a.gap = Math.min(a.gap, Math.abs(a.time - best.time))
      if (a.gap <= 0.75) return false
      a.dist = Math.min(a.dist, difference(a, best, a.inspectDetail))
      return a.dist >= (mostlyStill ? SCENE_CHANGE : MIN_DIFFERENCE) && (a.gap > duration / 16 || isNewScene(a))
    })
  }
  return times.sort((a, b) => a - b)
}

function check(cancel: AbortSignal) {
  if (cancel.aborted) throw new AppError('cancelled', '已取消')
}
function waitVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', cancel: AbortSignal, start: () => void) {
  check(cancel)
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener(event, done)
      video.removeEventListener('error', fail)
      cancel.removeEventListener('abort', fail)
    }
    function done() {
      cleanup()
      resolve()
    }
    function fail() {
      cleanup()
      reject(new DOMException('Video frame unavailable', 'NotReadableError'))
    }
    const timer = setTimeout(fail, 5000)
    video.addEventListener(event, done)
    video.addEventListener('error', fail)
    cancel.addEventListener('abort', fail)
    try {
      start()
    } catch {
      fail()
    }
  })
}

async function withVideo<T>(
  url: string,
  cancel: AbortSignal,
  read: (video: HTMLVideoElement, seek: (time: number) => Promise<void>) => Promise<T>,
) {
  check(cancel)
  const video = document.createElement('video')
  video.muted = video.playsInline = true
  video.preload = 'auto'
  const seek = (t: number) =>
    waitVideo(video, 'seeked', cancel, () => {
      video.currentTime = t
    })
  try {
    await waitVideo(video, 'loadeddata', cancel, () => {
      video.src = url
    })
    return await read(video, seek)
  } finally {
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
}

/** 添加参考图时独立读原帧，避免改变可见播放器的时间和播放状态。 */
export async function captureReference(
  url: string,
  time: number,
  cancel: AbortSignal,
  draw: (frame: HTMLVideoElement) => Promise<void>,
) {
  await withVideo(url, cancel, async (video, seek) => {
    if (video.currentTime !== time) await seek(time)
    check(cancel)
    await draw(video)
  })
}

export async function previewVideoFrames(
  url: string,
  times: number[],
  cancel: AbortSignal,
  show: (time: number, data: string) => void,
) {
  await withVideo(url, cancel, async (video, seek) => {
    for (const time of times) {
      if (video.currentTime !== time) await seek(time)
      const data = await encodeAiImage(video, video.videoWidth, video.videoHeight, 192)
      check(cancel)
      show(time, data)
    }
  })
}

/** 只保留最多 160 张灰度小图（960 KiB），选定时间后逐帧压缩。无法解码时返回空数组。 */
export async function readVideoFrames(
  file: File,
  cancel: AbortSignal,
  mode: FrameMode,
  range?: MediaRange,
): Promise<VideoFrame[]> {
  check(cancel)
  const url = URL.createObjectURL(file)
  try {
    return await withVideo(url, cancel, async (video, seek) => {
      // 按选段长度分配采样点，场景覆盖率仍使用段内相对时间。
      const origin = range?.start ?? 0
      const d = (range ? Math.min(range.end, video.duration) : video.duration) - origin
      if (!Number.isFinite(d) || d <= 0 || !video.videoWidth || !video.videoHeight) return []
      const n = Math.min(160, Math.ceil(d / (d < 40 ? 0.45 : d < 180 ? 1.3 : 2)))
      const canvas = new OffscreenCanvas(W, H)
      const g = canvas.getContext('2d', { willReadFrequently: true })
      if (!g) return []
      const samples: Sample[] = []
      for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) * d) / n
        await seek(origin + t)
        if (range && !(video.currentTime >= origin && video.currentTime < range.end)) continue
        g.drawImage(video, 0, 0, W, H)
        samples.push(feature(t, g.getImageData(0, 0, W, H).data))
      }
      if (!samples.length) return []
      const times = selectFrameTimes(samples, d, mode)
      const result: VideoFrame[] = []
      let remaining = MAX_URL_BYTES
      for (const relative of times) {
        const time = origin + relative
        if (video.currentTime !== time) await seek(time)
        if (range && !(video.currentTime >= origin && video.currentTime < range.end)) continue
        for (const edge of [AI_LONG_EDGE, Math.floor(AI_LONG_EDGE / 2)]) {
          check(cancel)
          const data = await encodeAiImage(video, video.videoWidth, video.videoHeight, edge)
          check(cancel)
          if (data.length > remaining) continue
          // 再次读取原视频时必须用采样时的精度，舍入可能越过切镜点。
          result.push({ time, url: data })
          remaining -= data.length
          break
        }
      }
      return result
    })
  } catch (error) {
    check(cancel)
    if (error instanceof DOMException) return []
    throw error
  } finally {
    URL.revokeObjectURL(url)
  }
}
