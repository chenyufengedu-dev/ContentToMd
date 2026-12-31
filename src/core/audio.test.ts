import { describe, expect, it, vi } from 'vitest'
import {
  audioWaveform,
  waveformEnvelope,
  checkComplete,
  formatDuration,
  convertedPcm,
  cleanTranscript,
  hasSpeech,
  SAMPLE_RATE,
  splitChunks,
  findChunkStarts,
  fixedChunkStarts,
  toWav,
  wavSeconds,
} from './audio'

it('选段波形保留正负峰值和能量，长录音分块读取也一致', async () => {
  const controller = new AbortController()
  const raw = new Int16Array([8, -4, 0, 0, -2, 2, -2, 2])
  for (const samples of [raw, new Blob([raw]), Float32Array.from(raw, (v) => v / 8)]) {
    const peaks = await waveformEnvelope(samples, controller.signal, 2)
    expect(peaks[0]).toBe(1)
    expect(peaks[1]).toBe(0.5)
    expect(peaks[2]).toBeCloseTo(Math.sqrt(20) / 8)
    expect([...peaks.slice(3)]).toEqual([0.25, 0.25, 0.25])
  }
  controller.abort()
  await expect(waveformEnvelope(raw, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
})

it('播放器波形和选段波形保留相同的正负峰值及强弱，兼容系统和网页解码并响应取消', async () => {
  const ctrl = new AbortController()
  const a = new Int16Array(4096)
  a.set([8, -4, 0, 0, 8, -4, 0, 0])
  a.set([-2, 2, -2, 2, -2, 2, -2, 2], a.length - 8)
  const reference = await waveformEnvelope(a, ctrl.signal, 512)
  for (const samples of [a, new Blob([a]), Float32Array.from(a, (v) => v / 8)]) {
    const wave = await audioWaveform(samples, ctrl.signal)
    expect(wave?.envelope).toEqual(Array.from(reference, (v) => Math.round(v * 1000) / 1000))
  }
  expect(await audioWaveform(new Int16Array(300), ctrl.signal)).toBeUndefined()
  ctrl.abort()
  await expect(audioWaveform(a, ctrl.signal)).rejects.toMatchObject({ code: 'cancelled' })
})

it('读取波形失败时仍能用普通进度条', async () => {
  const samples = new Blob([new Int16Array(1000)])
  vi.spyOn(samples, 'slice').mockImplementation(() => {
    throw new Error('模拟读取失败')
  })
  expect(await audioWaveform(samples, new AbortController().signal)).toBeUndefined()
})

it('长录音的播放器预览限制读取量，首尾和中间的停顿仍在对应位置', async () => {
  const samples = new Int16Array(SAMPLE_RATE * 240)
  samples.fill(8, 0, SAMPLE_RATE * 3)
  samples.fill(-4, samples.length - SAMPLE_RATE * 3)
  const file = new Blob([samples])
  const slices = vi.spyOn(file, 'slice')
  const wave = await audioWaveform(file, new AbortController().signal)
  const bytes = slices.mock.results.reduce((total, part) => total + part.value.size, 0)
  expect(bytes).toBeLessThanOrEqual(2 * 1024 ** 2)
  expect(wave?.envelope.slice(0, 3)).toEqual([1, 0, 1])
  expect(wave?.envelope.slice(768, 771)).toEqual([0, 0, 0])
  expect(wave?.envelope.slice(-3)).toEqual([0, 0.5, 0.5])
  expect(await audioWaveform(samples, new AbortController().signal)).toEqual(wave)
})

it('长录音只有原先采样点上的短声时，仍能画出对应位置的波峰', async () => {
  const samples = new Int16Array(SAMPLE_RATE * 240)
  const middle = samples.length / 2
  samples.fill(5, middle, middle + SAMPLE_RATE * 0.03)
  const wave = await audioWaveform(samples, new AbortController().signal)
  expect(wave?.envelope[256 * 3]).toBe(1)
})

describe('toWav', () => {
  it('生成 16kHz 单声道 16 位的 WAV 文件头和数据', async () => {
    const wav = toWav(new Float32Array([0, 1, -1, 2]))
    const v = new DataView(await wav.arrayBuffer())
    const str = (o: number, n: number) => String.fromCharCode(...new Uint8Array(v.buffer, o, n))
    expect(wav.size).toBe(44 + 4 * 2)
    expect(str(0, 4)).toBe('RIFF')
    expect(str(8, 4)).toBe('WAVE')
    expect(v.getUint16(22, true)).toBe(1) // 声道数
    expect(v.getUint32(24, true)).toBe(SAMPLE_RATE)
    expect(v.getUint16(34, true)).toBe(16)
    // 超出 [-1, 1] 的采样被截断
    expect([0, 1, 2, 3].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32767, 32767])
  })
})

describe('splitChunks', () => {
  const tenMin = 600 * SAMPLE_RATE
  /** 一直有人说话，只在 pauses（秒）处停半秒 */
  function speech(seconds: number, pauses: number[]) {
    const samples = new Int16Array(seconds * SAMPLE_RATE).fill(3000)
    for (const at of pauses) samples.fill(10, at * SAMPLE_RATE, (at + 0.5) * SAMPLE_RATE)
    return samples
  }

  it('每段不超过 10 分钟，在到点前的停顿处切，内容不多不少', async () => {
    const samples = speech(1300, [300, 585, 1170])
    const starts = await findChunkStarts(samples)
    expect(starts).toHaveLength(3)
    expect(starts[1] / SAMPLE_RATE).toBeGreaterThan(585)
    expect(starts[1] / SAMPLE_RATE).toBeLessThan(585.5)
    expect(starts[2] / SAMPLE_RATE).toBeGreaterThan(1170)
    expect(starts[2] / SAMPLE_RATE).toBeLessThan(1170.5)
    const lengths = splitChunks(samples, starts).map((c) => (c as Int16Array).length)
    expect(Math.max(...lengths)).toBeLessThanOrEqual(tenMin)
    expect(lengths.reduce((a, b) => a + b)).toBe(samples.length)
  })

  it('系统转换出来的声音切点相同', async () => {
    const samples = speech(700, [590])
    const blob = new Blob([samples])
    const starts = await findChunkStarts(blob)
    expect(starts).toEqual(await findChunkStarts(samples))
    const parts = splitChunks(blob, starts) as Blob[]
    expect(parts.map((p) => p.size)).toEqual([starts[1] * 2, blob.size - starts[1] * 2])
  })

  it('不到 10 分钟不切；旧草稿仍按每 10 分钟一段', async () => {
    expect(await findChunkStarts(new Float32Array(100))).toEqual([0])
    expect(fixedChunkStarts(new Float32Array(tenMin * 2 + 5))).toEqual([0, tenMin, tenMin * 2])
  })
})

describe('录音是否读完整', () => {
  it('短了两秒以上时说清读出多少、全长多少，不到两秒不算', () => {
    expect(() => checkComplete(2060, 3625)).toThrow('只能读出录音的前 34:20，全长 60:25。请重新传输或导出文件后重试。')
    expect(() => checkComplete(3623.5, 3625)).not.toThrow()
    expect(() => checkComplete(5, undefined)).not.toThrow()
  })

  it('时长先取整秒再换算，不会出现 0:60', () => {
    expect([5, 59.7, 312, 3625.05].map(formatDuration)).toEqual(['0:05', '1:00', '5:12', '60:25'])
  })
})

describe('转写清理', () => {
  it('去掉 SenseVoice 的情绪和事件标记', () => {
    expect(cleanTranscript('🎼读书笔记的三个重点分享给大家。😊第一个重点呢叫做记录问题。😡')).toBe(
      '读书笔记的三个重点分享给大家。第一个重点呢叫做记录问题。',
    )
  })

  it('短回答、外文和数字也可整理，纯标点和犹豫声不单独整理', () => {
    expect(['好', 'OK', '42', '嗯。啊？', '🎼！'].map(hasSpeech)).toEqual([true, true, true, false, false])
  })
})

describe('wavSeconds', () => {
  it('按 16kHz 单声道 16 位的 WAV 大小算出音频有多少秒', () => {
    expect(wavSeconds(toWav(new Float32Array(SAMPLE_RATE * 3)))).toBe(3)
    expect(wavSeconds(new Blob(['a']))).toBe(0)
  })
})

it('读取文件途中取消会终止读取，且不继续解码', async () => {
  const { readAudioInput } = await import('./audio')
  const controller = new AbortController()
  const abort = vi.fn()
  vi.stubGlobal(
    'FileReader',
    class {
      readAsArrayBuffer() {}
      abort = abort
    },
  )
  try {
    const pending = readAudioInput(new Blob(['test']), controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(abort).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('系统转换后的单声道 WAV 跳过重复解码，跳过填充块并保留原始采样', async () => {
  const { decodeTo16kMono } = await import('./audio')
  const wav = await toWav(new Float32Array([1, -1, 0])).arrayBuffer()
  const padded = new Uint8Array(wav.byteLength + 12)
  padded.set(new Uint8Array(wav, 0, 36))
  padded.set([70, 76, 76, 82, 4, 0, 0, 0], 36)
  padded.set(new Uint8Array(wav, 36), 48)
  new DataView(padded.buffer).setUint32(4, padded.length - 8, true)
  const decoded = await decodeTo16kMono(padded.buffer)
  expect(decoded.duration).toBe(3 / SAMPLE_RATE)
  expect([...decoded.samples]).toEqual([32767, -32767, 0])
  expect(new Uint8Array(await toWav(decoded.samples).arrayBuffer())).toEqual(new Uint8Array(wav))
})

it('系统混音超出满幅时整段等比衰减，保留峰值之间的差异', async () => {
  const { decodeTo16kMono } = await import('./audio')
  const bytes = await toWav(new Float32Array(8)).arrayBuffer()
  const v = new DataView(bytes)
  v.setUint16(20, 3, true)
  v.setUint32(28, 4 * SAMPLE_RATE, true)
  v.setUint16(32, 4, true)
  v.setUint16(34, 32, true)
  new Float32Array(bytes, 44).set([1.5, 1.2, -1.5, 0.75])
  const decoded = await decodeTo16kMono(bytes)
  expect(decoded.duration).toBe(4 / SAMPLE_RATE)
  expect([...decoded.samples]).toEqual([32766, 26212, -32766, 16383])
})

it('Windows 转码的 JUNK 和扩展格式头不进入转写，末段原样保留，截断时拒绝', async () => {
  const samples = new Int16Array([0, 32000, -30000])
  const wav = await toWav(samples).arrayBuffer()
  const header = new Uint8Array(82)
  header.set(new Uint8Array(wav, 0, 12))
  header.set(new TextEncoder().encode('JUNK'), 12)
  header.set(new Uint8Array(wav, 12, 24), 48)
  header.set(new Uint8Array(wav, 36, 8), 74)
  const view = new DataView(header.buffer)
  view.setUint32(4, header.length + samples.byteLength - 8, true)
  view.setUint32(16, 28, true)
  view.setUint32(52, 18, true)
  const file = new Blob([header, samples])
  const decoded = await convertedPcm(file)
  expect(decoded.duration).toBe(3 / SAMPLE_RATE)
  expect(new Uint8Array(await toWav(decoded.samples).arrayBuffer())).toEqual(new Uint8Array(wav))
  await expect(convertedPcm(file.slice(0, -2))).rejects.toMatchObject({ code: 'decode' })
})
