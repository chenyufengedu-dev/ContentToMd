// 从音视频里取出声音：用 WebView2 自带的解码器，转成 16kHz 单声道（方案第 12.2 节，S0 已验证）

export const SAMPLE_RATE = 16000
/** 超过服务商的大小限制时按约 10 分钟切段（方案第 12.2 节） */
const CHUNK_SECONDS = 600

import { AppError } from './errors'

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

// 只接受原生的 16 kHz 单声道 PCM16 或浮点 WAV，其他 WAV 仍交给系统解码。
// Mac 转换器会在 fmt 和 data 之间放一个 FLLR 填充块。
function pcmSamples(data: ArrayBuffer) {
  if (data.byteLength < 46) return
  const view = new DataView(data)
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(data, offset, 4))
  const size = (offset: number) => view.getUint32(offset, true)
  if (
    tag(0) !== 'RIFF' ||
    size(4) !== data.byteLength - 8 ||
    tag(8) !== 'WAVE' ||
    tag(12) !== 'fmt ' ||
    size(16) !== 16
  )
    return
  const format = view.getUint16(20, true)
  const width = format === 1 ? 2 : format === 3 ? 4 : 0
  if (
    !width ||
    view.getUint16(22, true) !== 1 ||
    size(24) !== SAMPLE_RATE ||
    size(28) !== SAMPLE_RATE * width ||
    view.getUint16(32, true) !== width ||
    view.getUint16(34, true) !== width * 8
  )
    return
  let offset = 36
  if (tag(offset) === 'FLLR') offset += 8 + size(offset + 4)
  if (offset % width || offset + 8 >= data.byteLength || tag(offset) !== 'data') return
  const bytes = size(offset + 4)
  if (bytes % width || offset + 8 + bytes !== data.byteLength) return
  if (width === 2) return new Int16Array(data, offset + 8)
  // 系统合并声道时可能超过满幅。量化前统一衰减，避免逐点截平或分段音量跳变。
  const input = new Float32Array(data, offset + 8)
  let peak = 0
  for (let i = 0; i < input.length; i++) peak = Math.max(peak, Math.abs(input[i]))
  if (!Number.isFinite(peak)) return
  const gain = peak > 1 ? 32766 / peak : 32767
  // 从前往后复用已读的空间，每次读 4 字节、写 2 字节。
  const output = new Int16Array(data, offset + 8, input.length)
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
    throw new AppError('decode', '无法读取声音，请转为 MP4 或 MP3 后重试。')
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

export function toWav(samples: Samples): Blob {
  const v = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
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
  v.setUint32(40, samples.length * 2, true)
  if (samples instanceof Int16Array) new Int16Array(v.buffer, 44).set(samples)
  else
    for (let i = 0; i < samples.length; i++)
      v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true)
  return new Blob([v], { type: 'audio/wav' })
}

/** 切成不超过 10 分钟的段 */
export function splitChunks(samples: Samples): Samples[] {
  const size = CHUNK_SECONDS * SAMPLE_RATE
  const out: Samples[] = []
  for (let i = 0; i < samples.length; i += size) out.push(samples.subarray(i, i + size))
  return out
}

/** SenseVoice 会插入 🎼😊😡 等情绪、事件标记，由程序去掉，不交给 AI */
export function cleanTranscript(text: string): string {
  return text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim()
}

/** 有效字数：去掉空白和标点，用来判断“没有识别到语音”（少于 20 字，方案第 8 节） */
export function effectiveLength(text: string): number {
  return text.replace(/[\s\p{P}\p{S}]/gu, '').length
}

export const hasSpeech = (text: string) => effectiveLength(text) >= 20
