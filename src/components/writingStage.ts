// 羽毛笔写出 M、接着写出软件名的书写动画：「关于」卡片和首次引导共用。
// 组件模板里画好笔、墨迹遮罩和每一笔（data-about / data-letter / data-stroke），这里按时间把它们画到第 t 毫秒的样子
import art from '../assets/about-art.json'
import {
  clamp,
  easeOut,
  inkPolygon,
  makeStroke,
  pairAt,
  pointAt,
  progressAt,
  TIMELINE,
  tiltCurve,
} from './aboutWriting'

/** 原图标里笔尖的位置，也是 M 的最后一个截面 */
const NIB_END = [950, 1073]
/** 软件名每个字母的笔画，模板按它画遮罩 */
export const LETTER_STROKES = art.letters.map((_, i) => art.strokes.filter((s) => s.letter === i))
const M = makeStroke(art.mPairs)
const nibAt = (msIntoM: number) => pointAt(M, progressAt(M, msIntoM / TIMELINE.mDur))
const tiltAt = tiltCurve(nibAt)
const T0 = Math.min(...art.strokes.map((s) => s.start))
const T1 = Math.max(...art.strokes.map((s) => s.start + s.duration))
const SCALE = TIMELINE.textDur / (T1 - T0)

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
export function createWriting(el: HTMLElement, maskPrefix: string): (t: number) => void {
  const pen = must<SVGGElement>(el, '[data-about="pen"]')
  const inkPoly = must<SVGPolygonElement>(el, '[data-about="ink-poly"]')
  const inkCap = must<SVGCircleElement>(el, '[data-about="ink-cap"]')
  const letters = art.letters.map((_, i) => ({
    g: must<SVGGElement>(el, `[data-letter="${i}"]`),
    strokes: LETTER_STROKES[i].map((s, k) => ({
      st: makeStroke(s.pairs, s.u),
      start: TIMELINE.textStart + (s.start - T0) * SCALE,
      dur: s.duration * SCALE,
      poly: must<SVGPolygonElement>(el, `[data-stroke="${i}-${k}"] polygon`),
      cap: must<SVGCircleElement>(el, `[data-stroke="${i}-${k}"] circle`),
      state: '',
    })),
  }))

  return (t: number) => {
    const { land, mStart, mDur } = TIMELINE
    // 羽毛笔：从上方减速落下 → 跟着笔尖写 M → 停在原图标的位置
    const lift = t < land ? 90 * (1 - easeOut(t / land)) : 0
    const nib = nibAt(clamp(t - mStart, 0, mDur))
    const deg = (tiltAt(t) * 180) / Math.PI
    pen.setAttribute(
      'transform',
      `translate(${nib[0]} ${nib[1] - lift}) rotate(${deg.toFixed(3)}) translate(${-NIB_END[0]} ${-NIB_END[1]})`,
    )
    pen.style.opacity = String(t < land ? clamp(t / land / 0.35, 0, 1) : 1)

    // 从书写到完成都保留同一遮罩，避免收笔时恢复边缘而突然加深。
    const f = progressAt(M, clamp((t - mStart) / mDur, 0, 1))
    const head = pairAt(M, f)
    inkPoly.setAttribute('points', f > 0 ? inkPolygon(M, f) : '')
    inkCap.setAttribute('cx', String(nib[0]))
    inkCap.setAttribute('cy', String(nib[1]))
    inkCap.setAttribute('r', String(f > 0 ? Math.hypot(head[0][0] - head[1][0], head[0][1] - head[1][1]) / 2 + 5 : 0))

    // 软件名：只改正在写的那一笔，没开始和已写完的不每帧重设
    for (const L of letters) {
      let done = true
      for (const s of L.strokes) {
        const u = clamp((t - s.start) / s.dur, 0, 1)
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
      if (done) L.g.removeAttribute('mask')
      else L.g.setAttribute('mask', `url(#${maskPrefix}${L.g.dataset.letter})`)
    }
  }
}
