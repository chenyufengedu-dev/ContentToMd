// 以原稿的截面控制出墨。笔锋随行笔方向变宽或变细，已写过的位置恢复原轮廓。
import art from '../assets/about-art.json'
import { clamp, distance, makeStroke, pairAt, pointAt, progressAt, smooth } from './aboutWriting'
import type { Pair, WritingTimeline } from './aboutWriting'

function prepare(pairs: Pair[], index: number, rhythm?: number[]) {
  const shape = makeStroke(pairs, rhythm)
  const { mid, n } = shape
  let length = 0
  const arc = mid.map((p, i) => (length += i ? distance(p, mid[i - 1]) : 0))
  const pressure = mid.map((_, i) => {
    const a = mid[Math.max(0, i - 3)],
      b = mid[Math.min(n - 1, i + 3)]
    return clamp(0.58 + (0.4 * (b[1] - a[1])) / Math.max(1, distance(a, b)))
  })
  const mark = index === -1
  const cross = index === 5 || index === 10
  const stem = index === 4 || index === 9 || index === 11
  const rhythmWeight = mark ? 0.64 : cross ? 0.03 : 0.24
  shape.rhythm = arc.map((v, i) => (v / length) * (1 - rhythmWeight) + shape.rhythm[i] * rhythmWeight)
  return {
    ...shape,
    pressure,
    index,
    last: index === 18,
    stride: mark ? 3 : 1,
    pad: mark ? 5 : stem ? 6 : 17,
    trail: ((mark ? 90 : cross ? 356 : 530) * (n - 1)) / length,
    strokeWidth: mark ? 1.8 : stem ? 4 : 9,
  }
}

export const MARK = prepare(art.mPairs, -1)
const STROKES = art.strokes.map((s, i) => {
  // 两个 t 和大写 T 的横竖笔相交，限制各自的遮罩，防止未写的横笔提前漏出来。
  const pairs = s.pairs.map((pair) =>
    pair.map(([x, y]) => {
      if ((i === 4 || i === 9) && y >= 1260 && y <= 1620) {
        const center = 5610 + (i === 9 ? 3992 : 0) - 0.106 * (y - 1380)
        x = clamp(x, center - 110, center + 110)
      }
      if (i === 11 && x > 10700 && x < 11400) y = Math.min(y, 621)
      if (i === 5 || i === 10) y = Math.min(y, 1510)
      return [x, y]
    }),
  )
  return prepare(pairs, i, s.u)
})
export const LETTER_STROKES = art.letters.map((_, i) => STROKES.filter((s) => art.strokes[s.index].letter === i))

// 19 笔按原稿顺序分组。每组内按笔画权重分配时间，抬笔移动越远，停顿越长。
const WEIGHTS = [165, 99, 61, 97, 95, 73, 104, 61, 97, 95, 73, 87, 86, 99, 86, 118, 88, 107, 253]
export function strokeTimes({ textStart, toStart, mdStart, total }: WritingTimeline) {
  const times: { start: number; end: number }[] = []
  for (const [first, limit, from, to] of [
    [0, 11, textStart, toStart],
    [11, 14, toStart, mdStart],
    [14, 19, mdStart, total],
  ]) {
    let cursor = 0
    for (let i = first; i < limit; i++) {
      const prev = STROKES[i - 1]
      if (i === first) cursor += i === 0 ? 0 : 34
      else cursor += Math.min(44, 5 + distance(prev.mid[prev.n - 1], STROKES[i].mid[0]) * 0.01446 * 1.18)
      const start = cursor
      cursor += WEIGHTS[i]
      times.push({ start, end: cursor })
    }
    for (let i = first; i < limit; i++) {
      times[i].start = from + ((to - from) * times[i].start) / cursor
      times[i].end = from + ((to - from) * times[i].end) / cursor
    }
  }
  return times
}

export function letterProgress(shape: typeof MARK, u: number) {
  if (!shape.last) return progressAt(shape, 0.6 * u + 0.4 * smooth(u))
  // d 的末笔单独留出转弯、上挑和提笔的时间。
  if (u < 0.49) {
    const v = u / 0.49
    return progressAt(shape, 0.71 * (0.45 * v + 0.55 * smooth(v)))
  }
  if (u < 0.71) {
    const v = (u - 0.49) / 0.22
    return progressAt(shape, 0.71 + 0.115 * (v + 0.28 * v * (1 - v)))
  }
  const v = (u - 0.71) / 0.29
  return progressAt(shape, 0.825 + 0.175 * (v + 0.58 * v * v * (1 - v)))
}

function point(x: number, y: number) {
  return x.toFixed(1) + ',' + y.toFixed(1)
}

/** 预存干透的两侧边缘，每帧只重算笔尖附近的截面。 */
export function brush(poly: SVGPolygonElement, cap: SVGCircleElement, shape: typeof MARK) {
  const { stride, pad, pressure, trail, last, pairs } = shape
  const count = pairs.length - 1
  function edge([l, r]: Pair, k: number, behind: number) {
    const width = distance(l, r)
    const dry = smooth(behind / trail)
    const force = 0.48 + (0.27 + 0.73 * pressure[Math.round(k)]) * 0.66
    const taper = last ? 1 + (1 - dry) * (0.09 - 0.75 * smooth((k / count - 0.735) / 0.265)) : 1
    const w = ((force * (1 - dry) + dry) * taper) / 2 + (width ? (pad * dry) / width : 0)
    const x = (l[0] + r[0]) / 2,
      y = (l[1] + r[1]) / 2
    const dx = (l[0] - r[0]) * w,
      dy = (l[1] - r[1]) * w
    return [point(x + dx, y + dy), point(x - dx, y - dy)]
  }
  const a: string[] = [],
    b: string[] = []
  for (let j = 0; j <= count; j += stride) {
    const [l, r] = edge(pairs[j], j, trail)
    a.push(l)
    b.push(r)
  }
  poly.style.strokeWidth = String(shape.strokeWidth)
  cap.style.stroke = 'none'
  let previous = -1,
    previousDry = -1
  return (f: number, dry: number) => {
    if (previous === f && previousDry === dry) return
    previous = f
    previousDry = dry
    if (f <= 0) {
      poly.setAttribute('points', '')
      cap.setAttribute('r', '0')
      return
    }
    const head = pairAt(shape, f)
    const [x, y] = pointAt(shape, f)
    const end = dry * trail
    const fixed = Math.max(0, Math.ceil((f + end - trail) / stride))
    const left = a.slice(0, fixed),
      right = b.slice(0, fixed)
    for (let j = fixed * stride; j < f; j += stride) {
      const [l, r] = edge(pairs[j], j, f - j + end)
      left.push(l)
      right.push(r)
    }
    left.push(...edge(head, f, end))
    poly.setAttribute('points', left.concat(right.reverse()).join(' '))
    cap.setAttribute('cx', x.toFixed(1))
    cap.setAttribute('cy', y.toFixed(1))
    const taper = last ? 1 - 0.96 * smooth((f / count - 0.78) / 0.22) : 1
    const radius = distance(head[0], head[1]) * (0.19 + 0.23 * pressure[Math.round(f)]) * taper * (1 - dry)
    cap.setAttribute('r', radius.toFixed(1))
  }
}
