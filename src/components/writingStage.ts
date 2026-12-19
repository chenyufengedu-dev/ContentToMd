// 首次引导和设置页共用同一播放器，遮罩前缀由各自的 SVG 模板提供。
import art from '../assets/about-art.json'
import { handPath, MARK_SCALE } from './brandMark'
import type { WritingTimeline } from './aboutWriting'
import { clamp, makeStroke, quillMotion, smooth } from './aboutWriting'
import { brush, LETTER_STROKES, letterProgress, strokeTimes } from './writingInk'

export { LETTER_STROKES }
export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

function must<T extends Element>(el: Element, sel: string): T {
  const node = el.querySelector<T>(sel)
  if (!node) throw new Error(`书写动画缺少元素：${sel}`)
  return node
}

const mark = makeStroke(art.mPairs)

function createMark(el: HTMLElement, timing: WritingTimeline) {
  const pen = must<SVGPathElement>(el, '[data-about="pen"]')
  const hand = must<SVGPathElement>(el, '[data-about="m"]')
  const pose = quillMotion(mark, timing)
  let settled = false
  return (t: number) => {
    if (settled && t >= timing.mEnd) return
    settled = t >= timing.mEnd
    const { x, y, angle, opacity, bend, section } = pose(t)
    pen.style.opacity = String(opacity)
    // 以笔尖为旋转和倾斜的支点，回正后直接显示静态原稿。
    if (settled) pen.removeAttribute('transform')
    else
      pen.setAttribute(
        'transform',
        `translate(${x / MARK_SCALE} ${y / MARK_SCALE}) rotate(${angle}) skewX(${bend * 0.038}) translate(-22.6 -25.25)`,
      )
    hand.style.opacity = section === 0 ? '0' : '1'
    hand.setAttribute('d', handPath(section))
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
