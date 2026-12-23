import { expect, it } from 'vitest'
import { m4aAudioSeconds } from './m4aDuration'

const u32 = (...values: number[]) => values.flatMap((n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
const tag = (s: string) => [...s].map((c) => c.charCodeAt(0))
const box = (type: string, ...body: number[][]) => {
  const data = body.flat()
  return [...u32(data.length + 8), ...tag(type), ...data]
}
const TIMESCALE = 600
const RATE = 44100
const UNKNOWN = 0xffffffff
/** shown 是轨道标的播放时长（含开头的空白），own 是声音数据自己的时长，两处的单位不同 */
const track = (kind: string, shown: number, own = shown) =>
  box(
    'trak',
    box('tkhd', u32(0, 0, 0, 1, 0, shown === UNKNOWN ? UNKNOWN : shown * TIMESCALE), u32(0, 0)),
    box(
      'mdia',
      box('mdhd', u32(0, 0, 0, RATE, own === UNKNOWN ? UNKNOWN : own * RATE, 0)),
      box('hdlr', u32(0, 0), tag(kind), u32(0, 0, 0)),
    ),
  )
const moov = (...tracks: number[][]) => box('moov', box('mvhd', u32(0, 0, 0, TIMESCALE, 0)), ...tracks)
const ftyp = box('ftyp', tag('M4A '), u32(0))
const media = box('mdat', new Array<number>(100).fill(7))
const file = (...parts: number[][]) => new Blob([new Uint8Array(parts.flat())])

it('目录在前或在后都能读到声音轨道的时长', async () => {
  expect(await m4aAudioSeconds(file(ftyp, moov(track('soun', 3625)), media))).toBe(3625)
  expect(await m4aAudioSeconds(file(ftyp, media, moov(track('soun', 3625))))).toBe(3625)
})

it('有更长的章节或视频轨道时，仍取声音轨道的时长', async () => {
  expect(await m4aAudioSeconds(file(ftyp, moov(track('text', 3700), track('vide', 3650), track('soun', 3625))))).toBe(
    3625,
  )
})

it('声音晚几秒才开始时，不把开头的空白算进时长', async () => {
  expect(await m4aAudioSeconds(file(ftyp, moov(track('soun', 25, 20)), media))).toBe(20)
})

it('剪短过的录音按剪短后的时长算', async () => {
  expect(await m4aAudioSeconds(file(ftyp, moov(track('soun', 20, 60)), media))).toBe(20)
})

it('一处标成未知时用另一处，两处都未知时返回 undefined', async () => {
  expect(await m4aAudioSeconds(file(ftyp, moov(track('soun', UNKNOWN, 20)), media))).toBe(20)
  expect(await m4aAudioSeconds(file(ftyp, moov(track('soun', 20, 0)), media))).toBe(20)
  expect(await m4aAudioSeconds(file(ftyp, moov(track('soun', UNKNOWN, UNKNOWN)), media))).toBeUndefined()
})

it('没传完的录音按目录里标的时长算', async () => {
  const whole = [ftyp, moov(track('soun', 3625)), media].flat()
  expect(await m4aAudioSeconds(file(whole.slice(0, -60)))).toBe(3625)
})

it('没有目录、没标时长或不是 m4a 时返回 undefined', async () => {
  expect(await m4aAudioSeconds(file(ftyp, media))).toBeUndefined()
  expect(await m4aAudioSeconds(file(ftyp, moov(track('soun', 0)), media))).toBeUndefined()
  expect(await m4aAudioSeconds(new Blob(['这不是录音文件，只是一段文字']))).toBeUndefined()
  expect(await m4aAudioSeconds(new Blob([]))).toBeUndefined()
})
