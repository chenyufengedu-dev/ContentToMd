import { animate, motionValue } from 'motion'
import type { Directive } from 'vue'
import { clamp01 } from './usePull'

// 纸张始终留在原位。三个角标各自保留当前进度，快速换向时不会从头播放。
function bindMarks(el: HTMLElement, dragging: boolean) {
  const marks = Array.from(el.querySelectorAll<SVGPathElement>('[data-mark]'), (path) => {
    const name = path.dataset.mark
    const progress = motionValue(name === 'idle' ? 1 : 0)
    const paint = (value: number) => {
      const p = clamp01(value)
      path.style.opacity = String(p)
      path.style.transform = `scale(${0.86 + 0.14 * p})`
    }
    paint(progress.get())
    progress.on('change', paint)
    return { name, progress }
  })
  let active = 'idle'
  function update() {
    const button =
      el.querySelector<HTMLElement>('[data-action]:hover') ??
      el.querySelector<HTMLElement>('[data-action]:focus-visible')
    const next = dragging ? 'upload' : (button?.dataset.action ?? 'idle')
    if (next === active) return
    active = next
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const { name, progress } of marks) {
      const target = name === next ? 1 : 0
      if (reduced) progress.jump(target)
      else animate(progress, target, { type: 'spring', stiffness: 720, damping: 52 })
    }
  }
  const events = ['pointerover', 'pointerleave', 'focusin', 'focusout']
  for (const event of events) el.addEventListener(event, update)
  update()
  return {
    drag(value: boolean) {
      dragging = value
      update()
    },
    dispose() {
      for (const event of events) el.removeEventListener(event, update)
      for (const { progress } of marks) progress.destroy()
    },
  }
}

const bindings = new WeakMap<HTMLElement, ReturnType<typeof bindMarks>>()
export const vDropMark: Directive<HTMLElement, boolean> = {
  mounted(el, { value }) {
    bindings.set(el, bindMarks(el, value))
  },
  updated(el, { value, oldValue }) {
    if (value !== oldValue) bindings.get(el)?.drag(value)
  },
  beforeUnmount(el) {
    bindings.get(el)?.dispose()
    bindings.delete(el)
  },
}
