import { describe, expect, it, vi } from 'vitest'
import {
  checkComplete,
  formatDuration,
  windowsPcm,
  cleanTranscript,
  hasSpeech,
  SAMPLE_RATE,
  splitChunks,
  toWav,
  wavSeconds,
} from './audio'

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
  it('按 10 分钟切段，最后一段可以更短', () => {
    const tenMin = 600 * SAMPLE_RATE
    expect(splitChunks(new Float32Array(tenMin * 2 + 5)).map((c) => c.length)).toEqual([tenMin, tenMin, 5])
    expect(splitChunks(new Float32Array(100)).map((c) => c.length)).toEqual([100])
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
  const decoded = await windowsPcm(file)
  expect(decoded.duration).toBe(3 / SAMPLE_RATE)
  expect(new Uint8Array(await toWav(decoded.samples).arrayBuffer())).toEqual(new Uint8Array(wav))
  await expect(windowsPcm(file.slice(0, -2))).rejects.toMatchObject({ code: 'decode' })
})
