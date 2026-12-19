import { describe, expect, it } from 'vitest'
import { inkOutline, makeStroke, pointAt, progressAt, TIMELINE, GUIDE_TIMELINE, quillMotion } from './aboutWriting'

// 一段先向右、再向上折的笔画：截面是笔画两侧的边缘点，间距 2，和真实数据的密度相近
const pairs: [number, number][][] = []
for (let x = 0; x <= 120; x += 2)
  pairs.push([
    [x, -4],
    [x, 4],
  ])
for (let y = -2; y >= -120; y -= 2)
  pairs.push([
    [116, y],
    [124, y],
  ])
const CORNER = 60 // 折角处的截面序号

describe('关于卡片的书写计算', () => {
  const st = makeStroke(pairs)

  it('起点和终点：时间 0 在第一个截面，时间 1 在最后一个截面', () => {
    expect(progressAt(st, 0)).toBe(0)
    expect(progressAt(st, 1)).toBe(st.n - 1)
    expect(pointAt(st, progressAt(st, 1))).toEqual([120, -120])
  })

  it('写得越久走得越远，不会倒退', () => {
    let last = -1
    for (let u = 0; u <= 1; u += 0.05) {
      const f = progressAt(st, u)
      expect(f).toBeGreaterThanOrEqual(last)
      last = f
    }
  })

  it('转折处比直线段慢：同样多的截面，走过折角要花更多时间', () => {
    const corner = st.rhythm[CORNER + 3] - st.rhythm[CORNER - 3]
    const straight = st.rhythm[33] - st.rhythm[27]
    expect(corner).toBeGreaterThan(straight * 1.5)
  })

  it('有预先算好的节奏表时直接用它', () => {
    const given = pairs.map((_, i) => i / (pairs.length - 1))
    expect(makeStroke(pairs, given).rhythm).toBe(given)
  })

  it('笔迹沿已写截面返回，收笔时两侧边缘只连接一次', () => {
    const path = inkOutline(st.pairs.slice(0, 3), 2)
    expect(path(1)).toBe('M0.000 -2.000 1.000 -2.000 L1.000 2.000 0.000 2.000Z')
    expect(path(2)).toBe('M0.000 -2.000 1.000 -2.000 2.000 -2.000 L2.000 2.000 1.000 2.000 0.000 2.000Z')
  })

  it('两种速度都在笔尖落下后出墨，收笔后羽毛和笔杆回到原位', () => {
    for (const timing of [TIMELINE, GUIDE_TIMELINE]) {
      const pose = quillMotion(st, timing)
      expect(pose(timing.mStart).section).toBe(0)
      expect(pose(timing.mStart + 100).section).toBeGreaterThan(0)
      const end = pose(timing.mEnd)
      expect(end).toMatchObject({ x: 120, y: -120, angle: 0, bend: 0, opacity: 1 })
      expect(pose(timing.mEnd + 500)).toEqual(end)
    }
  })
})
