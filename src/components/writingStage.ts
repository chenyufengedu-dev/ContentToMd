// 羽毛笔写出 M、接着写出软件名的书写动画：「关于」卡片和首次引导共用。
// 组件模板里画好笔、墨迹遮罩和每一笔（data-about / data-letter / data-stroke），这里按时间把它们画到第 t 毫秒的样子
import art from '../assets/about-art.json'
import type { TIMELINE } from './aboutWriting'
import {
  clamp,
  easeOut,
  easeInOut,
  inkPolygon,
  makeStroke,
  pairAt,
  pointAt,
  progressAt,
  tiltCurve,
} from './aboutWriting'

/** 原图标里笔尖的位置，也是 M 的最后一个截面 */
const NIB_END = [950, 1073]
const M = makeStroke(art.mPairs)
// 保留每笔原有的转折节奏，按 Content / To / Md 分组换笔。
let cursor = 0
const strokes = art.strokes.map((s, i) => {
  const previous = art.strokes[i - 1]
  const newWord = s.letter === 7 || s.letter === 9
  if (previous) {
    if (previous.letter === s.letter) cursor += 38
    else cursor += newWord ? 130 : 32
  }
  const start = cursor
  const weight = s.letter === 0 || s.letter === 10 ? 1.16 : newWord ? 1.08 : 1
  cursor += s.duration * weight
  return { letter: s.letter, st: makeStroke(s.pairs, s.u), start, end: cursor }
})
export const LETTER_STROKES = art.letters.map((_, i) => strokes.filter((s) => s.letter === i))

export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** 取模板里自己画的元素；取不到说明模板和这里对不上，直接报错 */
function must<T extends Element>(el: HTMLElement, sel: string): T {
  const node = el.querySelector<T>(sel)
  if (!node) throw new Error(`书写动画缺少元素：${sel}`)
  return node
}

/**
 * 取出 el 里的笔、墨迹和每一笔，返回「画出第 t 毫秒的样子」的函数。
 * maskPrefix 是模板里字母遮罩 id 的前缀（同一页面里两处动画不能重名）
 */
function createWriting(el: HTMLElement, maskPrefix: string, timing: typeof TIMELINE): (t: number) => void {
  const { mStart, mDur, mEnd, textStart, textDur } = timing
  const nibAt = (ms: number) => pointAt(M, progressAt(M, ms / mDur))
  const tiltAt = tiltCurve(nibAt, timing)
  const pen = must<SVGGElement>(el, '[data-about="pen"]')
  const inkPoly = must<SVGPolygonElement>(el, '[data-about="ink-poly"]')
  const inkCap = must<SVGCircleElement>(el, '[data-about="ink-cap"]')
  const letters = LETTER_STROKES.map((group, i) => ({
    complete: false,
    g: must<SVGGElement>(el, `[data-letter="${i}"]`),
    strokes: group.map((s, k) => ({
      st: s.st,
      start: textStart + (s.start / cursor) * textDur,
      end: textStart + (s.end / cursor) * textDur,
      poly: must<SVGPolygonElement>(el, `[data-stroke="${i}-${k}"] polygon`),
      cap: must<SVGCircleElement>(el, `[data-stroke="${i}-${k}"] circle`),
      state: '',
    })),
  }))

  let settled = false
  function drawMark(t: number) {
    if (settled && t >= mEnd) return
    settled = t >= mEnd
    const approach = clamp(t / mStart, 0, 1)
    const lift = 1 - easeOut(approach)
    const f = progressAt(M, clamp((t - mStart) / mDur, 0, 1))
    const nib = pointAt(M, f)
    // 斜落时笔杆稍向前倾，触纸后以笔尖为轴缓慢卸力。
    const pressure = easeInOut(approach) * (1 - easeInOut(clamp((t - mStart) / 160, 0, 1)))
    const deg = (tiltAt(t) * 180) / Math.PI + 1.6 * pressure
    pen.setAttribute(
      'transform',
      `translate(${nib[0] - 45 * lift} ${nib[1] - 90 * lift}) rotate(${deg.toFixed(3)}) translate(${-NIB_END[0]} ${-NIB_END[1]})`,
    )
    pen.style.opacity = String(easeInOut(Math.min(1, approach * 2)))
    // 保持同一遮罩，避免收笔时突然加深。
    const head = pairAt(M, f)
    inkPoly.setAttribute('points', f > 0 ? inkPolygon(M, f) : '')
    inkCap.setAttribute('cx', String(nib[0]))
    inkCap.setAttribute('cy', String(nib[1]))
    inkCap.setAttribute('r', String(f > 0 ? Math.hypot(head[0][0] - head[1][0], head[0][1] - head[1][1]) / 2 + 5 : 0))
  }

  return (t: number) => {
    drawMark(t)
    // 软件名：只改正在写的那一笔，没开始和已写完的不每帧重设
    for (const L of letters) {
      let done = true
      for (const s of L.strokes) {
        const u = clamp((t - s.start) / (s.end - s.start), 0, 1)
        if (u < 1) done = false
        const state = u <= 0 ? 'empty' : u >= 1 ? 'full' : 'live'
        if (state !== 'live' && s.state === state) continue
        s.state = state
        if (u <= 0) {
          s.poly.setAttribute('points', '')
          s.cap.setAttribute('r', '0')
          continue
        }
        const f = progressAt(s.st, u)
        const head = pairAt(s.st, f)
        const c = pointAt(s.st, f)
        s.poly.setAttribute('points', inkPolygon(s.st, f))
        s.cap.setAttribute('cx', String(c[0]))
        s.cap.setAttribute('cy', String(c[1]))
        s.cap.setAttribute(
          'r',
          String(u >= 1 ? 0 : Math.hypot(head[0][0] - head[1][0], head[0][1] - head[1][1]) / 2 + 30),
        )
      }
      if (done === L.complete) continue
      L.complete = done
      if (done) L.g.removeAttribute('mask')
      else L.g.setAttribute('mask', `url(#${maskPrefix}${L.g.dataset.letter})`)
    }
  }
}

/** 首播和重播共用一条时间轴。淡出只影响图形，不改变按钮、分隔线和右栏。 */
export function writingPlayer(el: HTMLElement, prefix: string, timing: typeof TIMELINE) {
  const draw = createWriting(el, prefix, timing)
  const pair = must<HTMLElement>(el, '.pair')
  let raf = 0
  let fading = false
  let started = false
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  draw(reduced.matches ? timing.total : 0)
  function play(replay = false) {
    if (replay && (!started || fading)) return
    started = true
    cancelAnimationFrame(raf)
    fading = replay && !reduced.matches
    const start = performance.now()
    const step = (now: number) => {
      const elapsed = Math.max(0, now - start)
      if (fading && elapsed < 120 && !reduced.matches) {
        pair.style.opacity = String(1 - easeInOut(elapsed / 120))
      } else {
        if (fading) pair.style.opacity = ''
        fading = false
        const t = reduced.matches ? timing.total : clamp(elapsed - (replay ? 120 : 0), 0, timing.total)
        draw(t)
        if (t >= timing.total) return
      }
      raf = requestAnimationFrame(step)
    }
    step(start)
  }
  return { play, stop: () => cancelAnimationFrame(raf) }
}
