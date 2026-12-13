import { nextTick, onBeforeUnmount, ref, type Ref } from 'vue'

/** 只在折叠开始、结束时测量布局。动画中重复点击时从当前显示位置继续。 */
export function useVideoLayout(dialog: Ref<HTMLDialogElement | undefined>, aspect: Ref<number>) {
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
    const root = dialog.value
    const opening = !referencesOpen.value
    const video = root?.querySelector('video')
    if (!root?.open || !video?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stop()
      referencesOpen.value = opening
      return
    }
    const rows = Array.from(root.querySelectorAll<HTMLElement>('.video-controls,.frame-navigation'))
    const tops = rows.map((row) => row.getBoundingClientRect().top)
    const renderedWidth = () => {
      const rect = video.getBoundingClientRect()
      return Math.min(rect.width, rect.height * aspect.value)
    }
    const before = renderedWidth()
    const strip = root.querySelector<HTMLElement>('.reference-grid')
    const opacity = strip ? getComputedStyle(strip).opacity : '0'
    stop()
    leaving.value = !opening
    referencesOpen.value = opening
    await nextTick()
    if (!root.open || referencesOpen.value !== opening) {
      leaving.value = false
      return
    }
    const after = renderedWidth()
    const shifts = rows.map((row, i) => tops[i] - row.getBoundingClientRect().top)
    const grid = root.querySelector<HTMLElement>('.reference-grid')
    const timing = { duration: opening ? 340 : 320, easing: 'cubic-bezier(0.35,0.08,0.35,1)' }
    if (before && after)
      animations.push(video.animate([{ transform: `scale(${before / after})` }, { transform: 'scale(1)' }], timing))
    rows.forEach((row, i) =>
      animations.push(row.animate([{ transform: `translateY(${shifts[i]}px)` }, { transform: 'none' }], timing)),
    )
    if (grid) {
      const fade = grid.animate([{ opacity }, { opacity: opening ? '1' : '0' }], timing)
      animations.push(fade)
      fade.onfinish = () => {
        if (animations.includes(fade)) stop()
      }
    } else stop()
  }
  return { referencesOpen, leaving, toggleReferences, stop }
}
