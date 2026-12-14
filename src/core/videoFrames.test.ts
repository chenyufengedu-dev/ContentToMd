import { expect, it } from 'vitest'
import { selectFrameTimes, type FrameMode } from './videoFrames'

// 模拟固定版式的页面切换。
function pages(tones: number[], interval: number) {
  return tones.map((tone, i) => ({
    time: (i + 0.5) * interval,
    y: Uint8Array.from({ length: 96 * 64 }, (_, j) => tone + (j % 16 < 8 ? 34 : 0)),
    edge: 4,
  }))
}

it('视频选帧上限独立于多图导入张数', () => {
  const tones = Array.from({ length: 12 }, (_, i) => 15 + 18 * i)
  expect(selectFrameTimes(pages(tones, 5), 60, '视觉收藏')).toHaveLength(9)
  expect(selectFrameTimes(pages(tones, 2), 24, '要点提炼')).toHaveLength(6)
})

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

it('固定版式逐行补充内容时，提炼保留各行，视觉收藏仍按整页去重', () => {
  const samples = pages(Array<number>(60).fill(35), 1)
  // 每行只有几笔细字，变化分散在相邻的几个小块里。
  for (const [i, { y }] of samples.entries()) {
    if (i >= 15) y.fill(170, 18 * 96 + 24, 18 * 96 + 56)
    if (i >= 30) y.fill(190, 26 * 96 + 24, 26 * 96 + 56)
  }
  const states = (mode: FrameMode) => selectFrameTimes(samples, 60, mode).map((t) => (t < 15 ? 0 : t < 30 ? 1 : 2))
  expect(states('要点提炼')).toEqual([0, 1, 2])
  expect(states('视觉收藏')).toEqual([0])
})

it.each([0.5, 1])('每 %s 秒采样时，短暂光标和底部字幕不单独占用参考图', (interval) => {
  const samples = pages(Array<number>(60).fill(35), interval)
  for (let row = 16; row < 20; row++) samples[12].y.fill(245, row * 96 + 8, row * 96 + 12)
  for (const { y } of samples.slice(30, 45)) y.fill(240, 56 * 96, 57 * 96)
  expect(selectFrameTimes(samples, samples.length * interval, '要点提炼')).toEqual([interval / 2])
})
