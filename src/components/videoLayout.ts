import { nextTick, onBeforeUnmount, ref, type Ref } from 'vue'

/** 只在折叠开始、结束时测量布局。动画中重复点击时从当前显示位置继续。 */
export function useVideoLayout(player: Ref<HTMLVideoElement | undefined>, aspect: Ref<number>) {
  const referencesOpen = ref(false)
  const leaving = ref(false)
  let animations: Animation[] = []
  function stop() {
    for (const animation of animations) animation.cancel()
    animations = []
    leaving.value = false
  }
  onBeforeUnmount(stop)
  async function toggleReferences() {
    const video = player.value
    const root = video?.parentElement
    const expanded = !!root?.closest('dialog[open]')
    const opening = !referencesOpen.value
    if (!root || !video?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stop()
      referencesOpen.value = opening
      return
    }
    const rows = expanded ? Array.from(root.querySelectorAll<HTMLElement>('.video-controls,.frame-navigation')) : []
    const tops = rows.map((row) => row.getBoundingClientRect().top)
    const renderedWidth = () => {
      const rect = video.getBoundingClientRect()
      return Math.min(rect.width, rect.height * aspect.value)
    }
    const before = expanded ? renderedWidth() : 0
    const strip = root.querySelector<HTMLElement>('.reference-grid')
    const opacity = strip ? getComputedStyle(strip).opacity : '0'
    stop()
    leaving.value = !opening
    referencesOpen.value = opening
    await nextTick()
    if (!root.isConnected || referencesOpen.value !== opening) {
      leaving.value = false
      return
    }
    const after = expanded ? renderedWidth() : 0
    const shifts = rows.map((row, i) => tops[i] - row.getBoundingClientRect().top)
    const grid = root.querySelector<HTMLElement>('.reference-grid')
    const timing = { duration: expanded ? (opening ? 340 : 320) : 160, easing: 'cubic-bezier(0.35,0.08,0.35,1)' }
    if (before && after)
      animations.push(video.animate([{ transform: `scale(${before / after})` }, { transform: 'scale(1)' }], timing))
    rows.forEach((row, i) =>
      animations.push(row.animate([{ transform: `translateY(${shifts[i]}px)` }, { transform: 'none' }], timing)),
    )
    if (grid) {
      const frames = [{ opacity }, { opacity: opening ? '1' : '0' }]
      const actions = root.querySelector<HTMLElement>('.reference-actions')
      if (actions) animations.push(actions.animate(frames, timing))
      const fade = grid.animate(frames, timing)
      animations.push(fade)
      fade.onfinish = () => {
        if (animations.includes(fade)) stop()
      }
    } else stop()
  }
  return { referencesOpen, leaving, toggleReferences, stop }
}
