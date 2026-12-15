// 首次引导和关于卡片共用的书写计算，坐标沿用原始 SVG。
// 数据直接来自 JSON，所以点用普通数组表示（[x, y]），截面是 [左边缘点, 右边缘点]
export type Pt = number[]
export type Pair = Pt[]

/** 一段笔画：中线和“写到某个截面要用掉多少时间”的节奏表（0～1） */
export interface Stroke {
  pairs: Pair[]
  mid: Pt[]
  n: number
  rhythm: number[]
}

// 写完 M 后先卸力回正，再按 Content、To、Md 三组写出名称。单位为毫秒。
export const TIMELINE = {
  mStart: 240,
  writeEnd: 1020,
  mEnd: 1090,
  textStart: 1150,
  toStart: 2080,
  mdStart: 2360,
  total: 2900,
  wetInk: false,
}
export const GUIDE_TIMELINE = {
  mStart: 320,
  writeEnd: 1325,
  mEnd: 1420,
  textStart: 1500,
  toStart: 2650,
  mdStart: 3000,
  total: 3650,
  wetInk: true,
}
export type WritingTimeline = typeof TIMELINE

const lerp = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const distance = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])
export function smooth(value: number) {
  const x = clamp(value)
  return x * x * (3 - 2 * x)
}

/** 转折处慢、直线段快，起笔和收笔放慢；given 是预先按完整数据算好的节奏表 */
export function makeStroke(pairs: Pair[], given?: number[]): Stroke {
  const mid = pairs.map(([a, b]): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
  const n = mid.length
  if (given) return { pairs, mid, n, rhythm: given }
  const len = [0]
  const turn = [0]
  for (let i = 1; i < n; i++) len.push(Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]))
  for (let i = 1; i < n - 1; i++) {
    const a = Math.atan2(mid[i][1] - mid[i - 1][1], mid[i][0] - mid[i - 1][0])
    const b = Math.atan2(mid[i + 1][1] - mid[i][1], mid[i + 1][0] - mid[i][0])
    let d = Math.abs(b - a)
    if (d > Math.PI) d = 2 * Math.PI - d
    turn.push(d / Math.max(len[i], 1e-3))
  }
  turn.push(0)
  // 弯曲程度在前后 10 个截面内取平均，速度不会忽快忽慢
  const curv = turn.map((_, i) => {
    let s = 0
    let c = 0
    for (let j = i - 10; j <= i + 10; j++) {
      if (j >= 0 && j < n) {
        s += turn[j]
        c++
      }
    }
    return s / c
  })
  const acc = [0]
  for (let i = 1; i < n; i++) {
    const p = i / (n - 1)
    let v = 1 / (1 + 140 * curv[i])
    v *= 0.55 + 0.45 * Math.min(1, p / 0.07)
    v *= 0.55 + 0.45 * Math.min(1, (1 - p) / 0.08)
    acc.push(acc[i - 1] + len[i] / v)
  }
  return { pairs, mid, n, rhythm: acc.map((x) => x / acc[n - 1]) }
}

/** 归一化时间 u（0～1）写到第几个截面，带小数 */
export function progressAt(st: Stroke, u: number): number {
  if (u <= 0) return 0
  if (u >= 1) return st.n - 1
  let lo = 0
  let hi = st.n - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (st.rhythm[m] <= u) lo = m
    else hi = m
  }
  return lo + (u - st.rhythm[lo]) / Math.max(st.rhythm[hi] - st.rhythm[lo], 1e-9)
}

export function pointAt(st: Stroke, f: number): Pt {
  const i = Math.floor(f)
  return i >= st.n - 1 ? st.mid[st.n - 1] : lerp(st.mid[i], st.mid[i + 1], f - i)
}

export function pairAt(st: Stroke, f: number): Pair {
  const i = Math.floor(f)
  if (i >= st.n - 1) return st.pairs[st.n - 1]
  return [lerp(st.pairs[i][0], st.pairs[i + 1][0], f - i), lerp(st.pairs[i][1], st.pairs[i + 1][1], f - i)]
}

/** 已写部分的外形（SVG polygon 的 points）：左边缘、前端截面、右边缘倒序 */
export function inkPolygon(st: Stroke, f: number): string {
  const head = pairAt(st, f)
  const left: Pt[] = []
  const right: Pt[] = []
  for (let i = 0; i <= Math.floor(f) && i < st.n; i++) {
    left.push(st.pairs[i][0])
    right.push(st.pairs[i][1])
  }
  left.push(head[0])
  right.push(head[1])
  return left
    .concat(right.reverse())
    .map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`)
    .join(' ')
}

/** 按固定时间步预先算出笔杆和羽毛的惯性，播放时只插值，低帧率下也不会越摆越大。 */
export function quillMotion(mark: Stroke, { mStart, writeEnd, mEnd }: WritingTimeline) {
  const steps = Math.ceil((mEnd * 240) / 1000)
  const dt = mEnd / steps / 1000
  let gripX = 0,
    gripY = 0,
    vx = 0,
    vy = 0
  let position = 0,
    speed = 0,
    bend = 0,
    bendSpeed = 0
  const poses = Array.from({ length: steps + 1 }, (_, i) => {
    const t = (i * mEnd) / steps
    const approach = clamp(t / mStart)
    const u = clamp((t - mStart) / (writeEnd - mStart))
    const rest = 1 - smooth((t - writeEnd) / (mEnd - writeEnd))
    const section = progressAt(mark, 0.72 * u + 0.28 * smooth(u))
    const [px, py] = pointAt(mark, section)
    const lift = 1 - smooth(approach)
    const arc = Math.sin(approach * Math.PI) ** 2
    const x = px + 970 * lift + 85 * arc
    const y = py - 162 * lift - 62 * arc
    // 握笔处稍晚跟上笔尖，沿笔杆法线的偏移决定俯仰角度。
    if (i === 0) {
      gripX = x
      gripY = y
    }
    const wrist = 19
    vx += (wrist * wrist * (x - gripX) - 1.9 * wrist * vx) * dt
    vy += (wrist * wrist * (y - gripY) - 1.9 * wrist * vy) * dt
    gripX += vx * dt
    gripY += vy * dt
    const torque = (gripX - x) * 0.82 - (gripY - y) * 0.57
    const angle = (5.8 * Math.tanh(torque / 132) - 9 * lift - 2.7 * Math.sin(Math.PI * u)) * rest

    // 羽端在转向时滞后，限制尖角处的加速度，避免突然甩动。
    const next = x * 0.79 - y * 0.61 + angle * 17.4
    const velocity = i ? (next - position) / dt : 0
    const acceleration = clamp((velocity - speed) / dt, -85000, 85000)
    position = next
    speed = velocity
    const spring = 28
    bendSpeed += (-acceleration * 0.87 - 1.58 * spring * bendSpeed - spring * spring * bend) * dt
    bend += bendSpeed * dt
    return { x, y, angle, section, opacity: smooth(approach * 3.25), bend: 46 * Math.tanh(bend / 46) * rest }
  })
  return (t: number) => {
    const at = clamp(t / mEnd) * steps
    const i = Math.floor(at)
    const a = poses[i],
      b = poses[Math.min(i + 1, steps)]
    const mix = (key: keyof typeof a) => a[key] + (b[key] - a[key]) * (at - i)
    return {
      x: mix('x'),
      y: mix('y'),
      angle: mix('angle'),
      opacity: mix('opacity'),
      bend: mix('bend'),
      section: t <= mStart ? 0 : mix('section'),
    }
  }
}
