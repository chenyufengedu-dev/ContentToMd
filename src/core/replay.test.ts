import { expect, it } from 'vitest'
import { encodeReplay, decodeReplay, timingForText } from './replay'

const source = { text: '开始。继续。', media: '../附件/会议.wav', size: 382, range: { start: 18, end: 70 } }
const timing = [
  { from: 0, to: 3, start: 18, end: 21 },
  { from: 3, to: 6, start: 49, end: 54, words: [{ from: 3, to: 5, start: 49.1, end: 53 }] },
]

it('回听附件只保留位置、时间和校验信息，跨领域移动后仍对得上', async () => {
  const raw = (await encodeReplay(source, timing))!
  expect(raw).not.toMatch(/开始|继续|会议|wav/)
  expect(await decodeReplay({ ...source, media: '附件/会议.wav' }, raw)).toEqual(timing)
  for (const change of [{ text: '开始。结束。' }, { size: 400 }, { media: '附件/记录.wav' }, { range: undefined }])
    expect(await decodeReplay({ ...source, ...change }, raw)).toBeUndefined()
  expect(await decodeReplay(source, raw.replace('49', '48'))).toBeUndefined()
  expect(await decodeReplay(source, '{')).toBeUndefined()
  expect(await encodeReplay(source, [{ ...timing[0], start: 0 }])).toBeUndefined()
})

it('提取内容分段只改变空白时调整位置，删改原话后不猜测时间', () => {
  expect(timingForText(source.text, '开始。\n\n继续。', timing)?.[1]).toMatchObject({
    from: 5,
    to: 8,
    start: 49,
    words: [{ from: 5, to: 7 }],
  })
  expect(timingForText(source.text, '开始。', timing)).toBeUndefined()
  expect(timingForText(source.text, '开始。结束。', timing)).toBeUndefined()
})
