import { expect, it } from 'vitest'
import { selectFrameTimes } from './videoFrames'

// 模拟固定版式的页面切换。
function pages(tones: number[], interval: number) {
  return tones.map((tone, i) => ({
    time: (i + 0.5) * interval,
    y: Uint8Array.from({ length: 96 * 64 }, (_, j) => tone + (j % 16 < 8 ? 34 : 0)),
    edge: 4,
  }))
}

it('口播中短暂连续展示的两张不同卡片都能入选，重复背景只留一次', () => {
  const tones = Array<number>(60).fill(35)
  tones.splice(14, 4, 170, 170, 90, 90)
  const times = selectFrameTimes(pages(tones, 0.5), 30, '要点提炼')
  expect(times.map((t) => tones[Math.floor(t / 0.5)])).toEqual([35, 170, 90])
})

it('邻近的闪屏和轻微亮度变化不挤入已选页面之间', () => {
  const tones = Array<number>(60).fill(35)
  tones.splice(14, 5, 170, 170, 220, 171, 171)
  const times = selectFrameTimes(pages(tones, 1), 60, '视觉收藏')
  expect(times.map((t) => tones[Math.floor(t)])).toEqual([35, 170])
})
