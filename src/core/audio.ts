// 从音视频里取出声音：用 WebView2 自带的解码器，转成 16kHz 单声道（方案第 12.2 节，S0 已验证）

export const SAMPLE_RATE = 16000
/** Mac 的网页内核读声音数据超过约 32 MB 的 m4a 会提前结束，留一点余量 */
export const SAFE_DECODE_BYTES = 30 * 1024 ** 2

/** 设置页转写测试专用。用共振峰合成短促的「你好」，不打包录音，也不访问麦克风或用户文件。 */
export function testAudio() {
  const samples = new Float32Array(SAMPLE_RATE * 1.4)
  // 各音素的起始时间、基频、前三个共振峰和响度。气声和鼻音之间保留停顿。
  const frames = [
    [0.08, 130, 260, 1600, 2400, 0],
    [0.14, 124, 260, 1600, 2400, 0.25],
    [0.21, 137, 330, 2290, 3000, 1],
    [0.43, 178, 320, 2360, 3000, 0.8],
    [0.48, 178, 320, 2360, 3000, 0],
    [0.53, 144, 700, 1150, 2400, 0],
    [0.63, 140, 730, 1150, 2400, 1],
    [0.81, 110, 770, 1150, 2490, 1],
    [1.01, 99, 500, 900, 2360, 0.76],
    [1.14, 125, 390, 780, 2300, 0.5],
    [1.24, 142, 390, 780, 2300, 0],
  ]
  let phase = 0
  for (let j = 1; j < frames.length; j++) {
    const a = frames[j - 1],
      b = frames[j]
    for (let i = Math.round(a[0] * SAMPLE_RATE); i < Math.round(b[0] * SAMPLE_RATE); i++) {
      const ratio = (i / SAMPLE_RATE - a[0]) / (b[0] - a[0])
      const at = (n: number) => a[n] + (b[n] - a[n]) * ratio
      const pitch = at(1)
      phase += (2 * Math.PI * pitch) / SAMPLE_RATE
      let wave = 0
      for (let h = 1; h <= 32; h++) {
        const peak = (n: number, width: number) => 1 / (1 + ((pitch * h - at(n)) / width) ** 2)
        wave += Math.sin(phase * h) * (peak(2, 75) + 0.42 * peak(3, 90) + 0.18 * peak(4, 120) + 0.3 / h)
      }
      const air = i / SAMPLE_RATE > 0.53 && i / SAMPLE_RATE < 0.63 ? (Math.random() - 0.5) * 0.26 : 0
      samples[i] = Math.tanh(wave) * at(5) * 0.6 + air
    }
  }
  return toWav(samples)
}
/** 超过服务商的大小限制时按约 10 分钟切段（方案第 12.2 节） */
export const CHUNK_SECONDS = 600

import { AppError } from './errors'
import { z } from 'zod'

export function readAudioInput(file: Blob, signal: AbortSignal): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    function cancel() {
      reader.abort()
      reject(new AppError('cancelled', '已取消'))
    }
    if (signal.aborted) return cancel()
    signal.addEventListener('abort', cancel, { once: true })
    reader.onloadend = () => signal.removeEventListener('abort', cancel)
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}

type Samples = Float32Array | Int16Array

export const DECODE_FAILED = '无法读取声音，请转为 MP4 或 MP3 后重试。'
/** 编码器会在首尾各补一小段，解出的时长和文件标的时长相差不到一秒 */
const DURATION_TOLERANCE = 2

/** 5:12；超过一小时仍按分钟写，如 60:25 */
export function formatDuration(seconds: number): string {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** 播放位置按已经过去的整秒显示，避免时间码跳到下一秒。 */
export function playbackTime(value: number) {
  return formatDuration(Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0)
}

export const cueTime = (seconds: number) => playbackTime(seconds).padStart(5, '0')

export const rangeLabel = ({ start, end }: MediaRange) => `${cueTime(start)} 至 ${cueTime(Math.ceil(end))}`

export function spanLabel(seconds: number) {
  const length = Math.ceil(seconds)
  if (length < 60) return `${length} 秒`
  return `${Math.floor(length / 60)} 分钟${length % 60 ? ' ' + (length % 60) + ' 秒' : ''}`
}

/** 网页内核遇到大的 m4a 会提前结束而不报错，所以解出的声音要和文件自己标的时长核对 */
export function checkComplete(duration: number, expected: number | undefined) {
  if (expected !== undefined && duration < expected - DURATION_TOLERANCE)
    throw new AppError(
      'decode',
      `只能读出录音的前 ${formatDuration(duration)}，全长 ${formatDuration(expected)}。请重新传输或导出文件后重试。`,
    )
}

// 只接受原生的 16 kHz 单声道 PCM16 或浮点 WAV，其他 WAV 仍交给系统解码。
// Windows 在 fmt 前放 JUNK，Mac 在 data 前放 FLLR。
function pcmLayout(data: ArrayBuffer, length: number) {
  if (data.byteLength < 44) return
  const view = new DataView(data)
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(data, offset, 4))
  const size = (offset: number) => view.getUint32(offset, true)
  if (tag(0) !== 'RIFF' || size(4) !== length - 8 || tag(8) !== 'WAVE') return
  const fmt = tag(12) === 'JUNK' ? 20 + size(16) : 12
  if (fmt + 32 > data.byteLength || tag(fmt) !== 'fmt ') return
  const meta = size(fmt + 4)
  if (meta !== 16 && meta !== 18) return
  const format = view.getUint16(fmt + 8, true)
  const width = format === 1 ? 2 : format === 3 ? 4 : 0
  if (
    !width ||
    view.getUint16(fmt + 10, true) !== 1 ||
    size(fmt + 12) !== SAMPLE_RATE ||
    size(fmt + 16) !== SAMPLE_RATE * width ||
    view.getUint16(fmt + 20, true) !== width ||
    view.getUint16(fmt + 22, true) !== width * 8
  )
    return
  let offset = fmt + 8 + meta
  if (offset + 8 > data.byteLength) return
  if (tag(offset) === 'FLLR') offset += 8 + size(offset + 4)
  if (offset % width || offset + 8 > data.byteLength || tag(offset) !== 'data') return
  const bytes = size(offset + 4)
  if (!bytes || bytes % width || offset + 8 + bytes !== length) return
  return { start: offset + 8, width }
}

export async function convertedPcm(wav: Blob) {
  const layout = pcmLayout(await wav.slice(0, 82).arrayBuffer(), wav.size)
  if (layout?.width !== 2) throw new AppError('decode', '无法读取转换后的声音。')
  const samples = wav.slice(layout.start)
  return { samples, duration: samples.size / (2 * SAMPLE_RATE) }
}

function pcmSamples(data: ArrayBuffer) {
  const layout = pcmLayout(data, data.byteLength)
  if (!layout) return
  const { start, width } = layout
  if (width === 2) return new Int16Array(data, start)
  // 系统合并声道时可能超过满幅。量化前统一衰减，避免逐点截平或分段音量跳变。
  const input = new Float32Array(data, start)
  let peak = 0
  for (let i = 0; i < input.length; i++) peak = Math.max(peak, Math.abs(input[i]))
  if (!Number.isFinite(peak)) return
  const gain = peak > 1 ? 32766 / peak : 32767
  // 从前往后复用已读的空间，每次读 4 字节、写 2 字节。
  const output = new Int16Array(data, start, input.length)
  for (let i = 0; i < input.length; i++) output[i] = input[i] * gain
  return output
}

/** 解码并重采样；解不开时抛 code 为 decode 的 AppError */
export async function decodeTo16kMono(
  data: ArrayBuffer,
  signal?: AbortSignal,
): Promise<{ samples: Samples; duration: number }> {
  if (signal?.aborted) throw new AppError('cancelled', '已取消')
  const pcm = pcmSamples(data)
  if (pcm) return { samples: pcm, duration: pcm.length / SAMPLE_RATE }
  // 优先按转写所需的采样率解码，减少长音频的中间缓冲区。
  let ctx: AudioContext
  try {
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
  } catch {
    ctx = new AudioContext()
  }
  let decoded: AudioBuffer
  try {
    decoded = await ctx.decodeAudioData(data)
  } catch {
    throw new AppError('decode', DECODE_FAILED)
  } finally {
    void ctx.close()
  }
  if (signal?.aborted) throw new AppError('cancelled', '已取消')
  if (decoded.sampleRate === SAMPLE_RATE && decoded.numberOfChannels === 1)
    return { samples: decoded.getChannelData(0), duration: decoded.duration }
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * SAMPLE_RATE)), SAMPLE_RATE)
  const src = off.createBufferSource()
  src.buffer = decoded
  src.connect(off.destination)
  src.start()
  const rendered = await off.startRendering()
  return { samples: rendered.getChannelData(0), duration: decoded.duration }
}

/** 16 位 PCM WAV */
/** toWav 生成的 WAV（16kHz 单声道 16 位，文件头 44 字节）有多少秒；转写按音频时长计费时用 */
export const wavSeconds = (wav: Blob): number => Math.max(0, (wav.size - 44) / (SAMPLE_RATE * 2))

export function toWav(samples: Samples | Blob): Blob {
  // 已分块的 PCM 只拼接文件头，避免把十分钟音频再复制到 JS 堆。
  const bytes = samples instanceof Blob ? samples.size : samples.length * 2
  const v = new DataView(new ArrayBuffer(44 + (samples instanceof Blob ? 0 : bytes)))
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + bytes, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, SAMPLE_RATE, true)
  v.setUint32(28, SAMPLE_RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, bytes, true)
  if (samples instanceof Blob) return new Blob([v, samples], { type: 'audio/wav' })
  if (samples instanceof Int16Array) new Int16Array(v.buffer, 44).set(samples)
  else
    for (let i = 0; i < samples.length; i++)
      v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true)
  return new Blob([v], { type: 'audio/wav' })
}

const CHUNK_SIZE = CHUNK_SECONDS * SAMPLE_RATE
/** 切点往前找多远，以及多长一小段算停顿 */
const CUT_SEARCH = 30 * SAMPLE_RATE
const PAUSE = 0.4 * SAMPLE_RATE

const sampleCount = (samples: Samples | Blob) => (samples instanceof Blob ? samples.size / 2 : samples.length)

/** 原片秒数，含起点、不含终点。未指定时沿用整段。 */
export const MediaRangeSchema = z
  .object({ start: z.number().nonnegative(), end: z.number() })
  .refine(({ start, end }) => end > start)
export type MediaRange = z.infer<typeof MediaRangeSchema>

export function validRange(range?: MediaRange) {
  return range === undefined || MediaRangeSchema.safeParse(range).success
}

export function sameRange(a?: MediaRange, b?: MediaRange) {
  return a?.start === b?.start && a?.end === b?.end
}

export function selectedAudio(samples: Samples | Blob, range?: MediaRange) {
  if (!range) return samples
  const start = Math.ceil(range.start * SAMPLE_RATE)
  const end = Math.min(sampleCount(samples), Math.floor(range.end * SAMPLE_RATE))
  if (start >= end) throw new AppError('decode', '所选片段没有可读取的声音。')
  return samples instanceof Blob ? samples.slice(start * 2, end * 2) : samples.subarray(start, end)
}

/** 每格依次记录正峰、负峰绝对值和均方根。只保留轮廓，不缓存解码出的整段录音。 */
export async function waveformEnvelope(samples: Samples | Blob, signal: AbortSignal, bins = 4800) {
  const count = sampleCount(samples)
  const size = Math.min(count, bins)
  const envelope = new Float32Array(size * 3)
  let peak = 0
  const block = 512 * 1024
  for (let offset = 0; offset < count; offset += block) {
    signal.throwIfAborted()
    const data =
      samples instanceof Blob
        ? new Int16Array(await samples.slice(2 * offset, 2 * (offset + block)).arrayBuffer())
        : samples.subarray(offset, offset + block)
    for (let j = 0; j < data.length; j++) {
      const i = Math.floor(((offset + j) * size) / count) * 3
      const value = data[j]
      envelope[i] = Math.max(envelope[i], value)
      envelope[i + 1] = Math.max(envelope[i + 1], -value)
      envelope[i + 2] += value * value
      peak = Math.max(peak, Math.abs(value))
    }
    if (offset + block < count) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  signal.throwIfAborted()
  if (peak)
    for (let i = 0; i < size; i++) {
      const n = Math.ceil(((i + 1) * count) / size) - Math.ceil((i * count) / size)
      envelope[i * 3] /= peak
      envelope[i * 3 + 1] /= peak
      envelope[i * 3 + 2] = Math.sqrt(envelope[i * 3 + 2] / n) / peak
    }
  return envelope
}

// 合并同一像素覆盖的采样，外层保留瞬时峰值，内层表现声音强弱。拖动只改变渐变边界。
export function waveformOutline(data: Float32Array | number[] | undefined, width = Infinity) {
  if (!data || data.length % 3 !== 0) return
  const bins = data.length / 3
  const n = Math.min(bins, Math.round(width * 2))
  if (n < 2) return
  const upper: string[] = [],
    lower: string[] = [],
    body: string[] = [],
    base: string[] = []
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * bins) / n),
      to = Math.floor(((i + 1) * bins) / n)
    let high = 0,
      low = 0,
      power = 0
    for (let j = from * 3; j < to * 3; j += 3) {
      high = Math.max(high, data[j])
      low = Math.max(low, data[j + 1])
      power += data[j + 2] ** 2
    }
    const energy = Math.sqrt(power / (to - from)) * 1.53
    const point = (value: number) => i + ',' + Math.round(value * 1000)
    upper.push(point(-high))
    lower.push(point(low))
    body.push(point(-Math.min(high, energy)))
    base.push(point(Math.min(low, energy)))
  }
  return {
    box: '0 -1160 ' + (n - 1) + ' 2320',
    peaks: upper.concat(lower.reverse()).join(' '),
    energy: body.concat(base.reverse()).join(' '),
  }
}

/** 旧草稿只存一组对称的峰值。新草稿保留正负峰值和能量，不保存采样或 SVG。 */
export type PlayerWaveform = number[] | { envelope: number[] }

// 右栏约 240 像素宽，每像素保留两组采样。
const PLAYER_BINS = 512

/** 只给播放器抽样。长录音每格取两小段，最多读取 2 MiB 的 16 位声音。 */
function playerSamples(samples: Samples | Blob) {
  const count = sampleCount(samples)
  const windows = PLAYER_BINS * 2
  const size = 1024
  if (count <= windows * size) return samples
  // 从每段起点取样，覆盖旧版的 64 处取样位置。最后一段贴住末尾。
  const start = (i: number) => (i === windows - 1 ? count - size : Math.floor((i * count) / windows))
  if (samples instanceof Blob) {
    return new Blob(
      Array.from({ length: windows }, (_, i) => {
        const from = start(i)
        return samples.slice(from * 2, (from + size) * 2)
      }),
    )
  }
  const compact = new Float32Array(windows * size)
  for (let i = 0; i < windows; i++) {
    const from = start(i)
    compact.set(samples.subarray(from, from + size), i * size)
  }
  return compact
}

/** 复用转写前的单声道，和选段共用同一种轮廓。 */
export async function audioWaveform(samples: Samples | Blob, cancel: AbortSignal) {
  try {
    cancel.throwIfAborted()
    const data = await waveformEnvelope(playerSamples(samples), cancel, PLAYER_BINS)
    if (!data.some((value) => value > 0)) return
    return { envelope: Array.from(data, (value) => Math.round(value * 1000) / 1000) }
  } catch {
    if (cancel.aborted) throw new AppError('cancelled', '已取消')
    // 波形不可用时仍可用普通进度条，不影响已准备好的转写。
    return undefined
  }
}

/** 一小段里最安静处的中点；一样安静时取靠后的 */
function quietest(samples: Samples): number {
  const step = PAUSE / 4
  const energy: number[] = []
  for (let i = 0; i + step <= samples.length; i += step) {
    let sum = 0
    for (let j = i; j < i + step; j++) sum += Math.abs(samples[j])
    energy.push(sum)
  }
  let best = 0
  let least = Infinity
  for (let i = 0; i + 4 <= energy.length; i++) {
    const sum = energy[i] + energy[i + 1] + energy[i + 2] + energy[i + 3]
    if (sum <= least) {
      least = sum
      best = i
    }
  }
  return best * step + PAUSE / 2
}

/** 每段从第几个采样开始。每段不超过 10 分钟，在到点前的 30 秒里挑停顿处切，免得切在一句话中间 */
export async function findChunkStarts(samples: Samples | Blob): Promise<number[]> {
  const total = sampleCount(samples)
  const starts = [0]
  for (let start = 0; total - start > CHUNK_SIZE;) {
    const limit = start + CHUNK_SIZE
    const from = limit - CUT_SEARCH
    const near =
      samples instanceof Blob
        ? new Int16Array(await samples.slice(from * 2, limit * 2).arrayBuffer())
        : samples.subarray(from, limit)
    start = from + quietest(near)
    starts.push(start)
  }
  return starts
}

/** 旧版草稿没有记下切点，当时是每 10 分钟一段 */
export const fixedChunkStarts = (samples: Samples | Blob) =>
  Array.from({ length: Math.max(1, Math.ceil(sampleCount(samples) / CHUNK_SIZE)) }, (_, i) => i * CHUNK_SIZE)

export const splitChunks = (samples: Samples | Blob, starts: number[]): (Samples | Blob)[] =>
  starts.map((start, i) =>
    samples instanceof Blob
      ? samples.slice(start * 2, i + 1 < starts.length ? starts[i + 1] * 2 : undefined)
      : samples.subarray(start, starts[i + 1]),
  )

/** SenseVoice 会插入 🎼😊😡 等情绪、事件标记，由程序去掉，不交给 AI */
export function cleanTranscript(text: string): string {
  return text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim()
}

// 不用时长或字数推断静音。系统转换后的 PCM 按块读，避免复制整段。
export async function hasSound(chunk: Samples | Blob, cancel: AbortSignal) {
  if (!(chunk instanceof Blob)) return chunk.some((sample) => Math.abs(sample) >= 1 / 32767)
  const block = 64 * 1024
  for (let offset = 0; offset < chunk.size; offset += block) {
    if (cancel.aborted) throw new AppError('cancelled', '已取消')
    if (new Uint8Array(await chunk.slice(offset, offset + block).arrayBuffer()).some(Boolean)) return true
  }
  return false
}

/** 单字或数字也可能是有效回答。只排除符号和纯犹豫声。 */
export const hasSpeech = (text: string) => /[\p{L}\p{N}]/u.test(text) && !/^[嗯呃啊\s\p{P}\p{S}]+$/u.test(text)

// 只用于提前确认有声。静音、系统阻止播放、超时均不能证明全片无声，仍以正式解码为准。
export async function probeVideoSound(url: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || typeof AudioContext === 'undefined') return false
  const video = document.createElement('video')
  let context: AudioContext | undefined
  let timer: number | undefined
  let interval: number | undefined
  let stop: (() => void) | undefined
  try {
    const audio = new AudioContext()
    context = audio
    video.playsInline = true
    video.src = url
    const analyser = context.createAnalyser()
    // 采样节点不连接扬声器。
    context.createMediaElementSource(video).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    return await new Promise<boolean>((resolve) => {
      stop = () => resolve(false)
      signal.addEventListener('abort', stop, { once: true })
      timer = window.setTimeout(stop, 1500)
      interval = window.setInterval(() => {
        analyser.getFloatTimeDomainData(samples)
        if (samples.some((v) => Math.abs(v) >= 1 / 32767)) resolve(true)
      }, 32)
      void audio.resume().catch(stop)
      void video.play().catch(stop)
    })
  } catch {
    return false
  } finally {
    window.clearTimeout(timer)
    window.clearInterval(interval)
    if (stop) signal.removeEventListener('abort', stop)
    video.pause()
    video.removeAttribute('src')
    video.load()
    void context?.close().catch(() => {})
  }
}
