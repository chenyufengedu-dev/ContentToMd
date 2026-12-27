import { it, expect } from 'vitest'
import { transcribeTiming, transcriptRows, currentRow } from './transcript'

it('按原稿保留标点空格和重复字，词时间相对于音频段而非短句', () => {
  const text = '晚安！晚安，朋友。'
  const timing = transcribeTiming(
    text,
    {
      segments: [
        { start: 0, end: 1, text: '晚安' },
        { start: 2, end: 4, text: ' 晚安朋友' },
      ],
      words: [
        { word: '晚安', start: 0.1, end: 0.9 },
        { word: '晚安', start: 2.1, end: 2.9 },
        { word: '朋友', start: 3, end: 3.7 },
      ],
    },
    4,
    0,
    0,
  )
  const rows = transcriptRows(text, timing, 4)
  expect(rows.map((x) => x.text)).toEqual(['晚安！', '晚安，朋友。'])
  expect(rows[1].cue?.words?.[1]).toMatchObject({ from: 6, to: 8, start: 3 })
  expect(currentRow(rows, 2.2)).toBe(1)
  expect(currentRow(rows, 1.4)).toBe(-1)
  expect(currentRow(rows, 4)).toBe(-1)
})

it('只有词时间也能分句，错误词序、无时间、倒序或越界不伪造定位', () => {
  const text = '出发。回家。'
  const words = [
    { word: '出发', start: 1, end: 2 },
    { word: '回家', start: 3, end: 4 },
  ]
  expect(transcribeTiming(text, { words }, 5, 0, 0).map((c) => c.start)).toEqual([1, 3])
  expect(transcribeTiming(text, { words: [...words].reverse() }, 5, 0, 0)).toEqual([])
  expect(transcribeTiming(text, {}, 5, 0, 0)).toEqual([])
  for (const start of [-1, NaN, 1, 4, 99]) {
    const segments = [
      { text: '出发', start: 0, end: 2 },
      { text: '回家', start, end: 4 },
    ]
    const rows = transcriptRows(text, transcribeTiming(text, { segments }, 5, 0, 0), 5)
    expect(rows[0].cue?.start).toBe(0)
    expect(rows[1].cue).toBeUndefined()
    expect(rows[1].text).toBe('回家。')
    expect(currentRow(rows, 3)).toBe(-1)
  }
})

it.each([true, false])('同一段中的两句话按词时间分开，停顿不高亮（段内词表 %s）', (nested) => {
  const text = '抵达车站。改乘地铁。'
  const words = [
    { word: '抵达车站', start: 1, end: 2 },
    { word: '改乘地铁', start: 6, end: 7 },
  ]
  const segments = [{ text, start: 1, end: 7, words: nested ? words : undefined }]
  const timing = transcribeTiming(text, { segments, words: nested ? undefined : words }, 8, 3, 10)
  const rows = transcriptRows('之前。' + text, timing, 18).filter((r) => r.cue)
  expect(rows.map((r) => r.text)).toEqual(['抵达车站。', '改乘地铁。'])
  expect(currentRow(rows, 14)).toBe(-1)
  expect(rows[1].cue?.words?.[0]).toMatchObject({ from: 8, to: 12, start: 16 })
})

it('没有与原稿对齐的词时，仍用完整的段时间', () => {
  const timing = transcribeTiming(
    '原话。',
    { segments: [{ text: '原话', start: 1, end: 3 }], words: [{ word: '写错', start: 1.2, end: 2 }] },
    5,
    0,
    0,
  )
  expect(timing).toEqual([{ from: 0, to: 3, start: 1, end: 3 }])
  expect(transcriptRows('原话。', timing, 2)[0].cue).toBeUndefined()
})
