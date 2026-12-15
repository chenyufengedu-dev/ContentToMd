// 首次引导和设置页共用同一播放器，遮罩前缀由各自的 SVG 模板提供。
import art from '../assets/about-art.json'
import type { WritingTimeline } from './aboutWriting'
import { clamp, inkPolygon, quillMotion, smooth } from './aboutWriting'
import { brush, LETTER_STROKES, letterProgress, MARK, strokeTimes } from './writingInk'

export { LETTER_STROKES }
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

function must<T extends Element>(el: Element, sel: string): T {
  const node = el.querySelector<T>(sel)
  if (!node) throw new Error(`书写动画缺少元素：${sel}`)
  return node
}

// 原画的路径只使用绝对坐标 M/L/C。预先找到羽端的控制点，靠近笔尖的部分保持刚性。
function feather(pen: SVGGElement) {
  const pieces = art.pen
    .map(({ x, y, d }, i) => {
      const segments = d.split(/(-?\d+(?:\.\d+)?)/)
      const flexible = []
      for (let j = 1; j < segments.length - 2; j += 4) {
        const u = Number(segments[j]),
          v = Number(segments[j + 2])
        const position = (950 - x - u) * 0.607 + (1073 - y - v) * 0.795
        const z = clamp((position - 365) / 842)
        if (z > 0) flexible.push({ j, u, v, weight: z * z * (1.35 - 0.35 * z) })
      }
      return { el: pen.children[i], d, segments, flexible }
    })
    .filter((p) => p.flexible.length)
  let previous = 0
  return (bend: number) => {
    const delta = Math.abs(bend) < 0.045 ? 0 : bend
    if (previous === delta) return
    previous = delta
    for (const { el, d, segments, flexible } of pieces) {
      if (delta === 0) {
        el.setAttribute('d', d)
        continue
      }
      for (const { j, u, v, weight } of flexible) {
        segments[j] = (u + delta * weight * 0.795).toFixed(2)
        segments[j + 2] = (v - delta * weight * 0.607).toFixed(2)
      }
      el.setAttribute('d', segments.join(''))
    }
  }
}

function createMark(el: HTMLElement, timing: WritingTimeline) {
  const pen = must<SVGGElement>(el, '[data-about="pen"]')
  const poly = must<SVGPolygonElement>(el, '[data-about="ink-poly"]')
  const cap = must<SVGCircleElement>(el, '[data-about="ink-cap"]')
  const flex = feather(pen)
  const pose = quillMotion(MARK, timing)
  const drawInk = brush(poly, cap, MARK)
  const complete = inkPolygon(MARK, MARK.n - 1)
  let settled = false
  let previousDry = -1
  return (t: number) => {
    if (settled && t >= timing.mEnd) return
    settled = t >= timing.mEnd
    const { x, y, angle, opacity, bend, section } = pose(t)
    flex(bend)
    pen.style.opacity = String(opacity)
    pen.setAttribute('transform', `translate(${x} ${y}) rotate(${angle}) translate(-950 -1073)`)
    const dry = smooth((t - timing.writeEnd) / 45)
    if (dry !== previousDry) {
      if (dry === 1) {
        poly.style.removeProperty('stroke-width')
        poly.setAttribute('points', complete)
        cap.style.removeProperty('stroke')
        cap.setAttribute('cx', '950')
        cap.setAttribute('cy', '1073')
        cap.setAttribute('r', '5')
      } else {
        if (previousDry === 1) {
          poly.setAttribute('points', '')
          cap.setAttribute('r', '0')
        }
        poly.style.strokeWidth = String(MARK.strokeWidth + dry * (40 - MARK.strokeWidth))
        cap.style.stroke = 'none'
      }
      previousDry = dry
    }
    if (dry < 1) drawInk(section, dry)
  }
}

function createWriting(el: HTMLElement, prefix: string, timing: WritingTimeline) {
  const drawMark = createMark(el, timing)
  const times = strokeTimes(timing)
  const letters = LETTER_STROKES.map((group, i) => {
    const g = must<SVGGElement>(el, `[data-letter="${i}"]`)
    const strokes = group.map((shape, k) => {
      const node = must(el, `[data-stroke="${i}-${k}"]`)
      const draw = brush(must(node, 'polygon'), must(node, 'circle'), shape)
      return { ...times[shape.index], shape, draw }
    })
    const start = strokes[0].start,
      end = strokes[strokes.length - 1].end
    // 引导页的字形带描边，刚落下的墨迹略宽，干后恢复原稿。关于页只用填充。
    const path = timing.wetInk ? must<SVGPathElement>(g, 'path') : null
    let complete = false
    let wet = false
    let empty = false
    return (t: number) => {
      if (empty && t <= start) return
      empty = t <= start
      if (path && (wet || (t > start && t < end + 92))) {
        const amount =
          smooth((t - start) / 42) * (1 - smooth((t - end + 8) / 100)) * (1 - smooth((t - timing.total + 95) / 95))
        wet = amount > 0
        if (wet) path.style.strokeWidth = String(9 + 32 * amount)
        else path.style.removeProperty('stroke-width')
      }
      if (t >= end) {
        if (!complete) g.removeAttribute('mask')
        complete = true
        return
      }
      if (complete) g.setAttribute('mask', `url(#${prefix}${i})`)
      complete = false
      for (const s of strokes) {
        const u = clamp((t - s.start) / (s.end - s.start))
        s.draw(letterProgress(s.shape, u), smooth((t - s.end) / 28))
      }
    }
  })
  return (t: number) => {
    drawMark(t)
    for (const draw of letters) draw(t)
  }
}

const REPLAY_FADE = 78
/** 等本轮写完才能重播。淡出只影响图形，不改变按钮、分隔线和右栏。 */
export function writingPlayer(el: HTMLElement, prefix: string, timing: WritingTimeline) {
  const pair = must<HTMLElement>(el, '.pair')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const draw = createWriting(el, prefix, timing)
  let raf: number | undefined
  let started = false
  draw(reduced.matches ? timing.total : 0)
  function play(replay = false) {
    if (raf !== undefined || (replay && !started)) return
    started = true
    const start = performance.now()
    const fade = replay ? REPLAY_FADE : 0
    const step = (now: number) => {
      const elapsed = Math.max(0, now - start)
      if (!reduced.matches && elapsed < fade) {
        pair.style.opacity = String(1 - smooth(elapsed / fade))
      } else {
        if (pair.style.opacity) pair.style.opacity = ''
        const t = reduced.matches ? timing.total : Math.min(elapsed - fade, timing.total)
        draw(t)
        if (t >= timing.total) {
          raf = undefined
          return
        }
      }
      raf = requestAnimationFrame(step)
    }
    step(start)
  }
  function stop() {
    if (raf !== undefined) cancelAnimationFrame(raf)
    raf = undefined
    pair.style.opacity = ''
  }
  return { play, stop }
}
