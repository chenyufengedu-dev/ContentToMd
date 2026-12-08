<script lang="ts">
/** 悬停多久才显示（和系统提示的节奏接近，划过按钮时不闪） */
export const TOOLTIP_DELAY_MS = 400
</script>

<script setup lang="ts">
// 全软件统一的悬停提示：在 App 最外层放一个。
// 页面里照常给按钮写 title="说明"；鼠标停留或键盘聚焦时，这里把 title 暂时收起来（浏览器就不弹系统自带的提示），
// 换成和 ⓘ 提示同款的气泡，离开时再把 title 还回去。这样所有按钮不用逐个改，新加的按钮也自动用上。
// 气泡用 popover 放在最上层，弹窗打开时也不会被盖住。
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const MAX_W = 240
const GAP = 8

const bubble = ref<HTMLElement>()
const tip = ref<{ text: string; left: number; top: number; below: boolean } | null>(null)
let owner: { el: HTMLElement; text: string; addedLabel: boolean; display: string } | null = null
let timer: ReturnType<typeof setTimeout> | undefined

function take(el: HTMLElement, keyboard = false) {
  if (owner?.el === el) return
  release()
  const text = el.getAttribute('title')?.trim()
  if (!text) return
  const addedLabel = !el.hasAttribute('aria-label') && !el.textContent?.trim()
  el.removeAttribute('title')
  if (addedLabel) el.setAttribute('aria-label', text) // 只有图标的按钮，读屏时仍有名字
  owner = { el, text, addedLabel, display: keyboard ? el.dataset.focusTitle || text : text }
  timer = setTimeout(show, TOOLTIP_DELAY_MS)
}

function show() {
  if (!owner || !owner.el.isConnected) return release()
  const r = owner.el.getBoundingClientRect()
  const below = r.top < 72 // 上面放不下时放到下面
  const center = r.left + r.width / 2
  // 先按最大宽度估一个位置，显示出来量到实际宽度后再对准按钮中间（短提示不会偏到左边）
  const place = (w: number) => Math.min(Math.max(GAP, center - w / 2), window.innerWidth - w - GAP)
  tip.value = { text: owner.display, left: place(MAX_W), top: below ? r.bottom + GAP : r.top - GAP, below }
  void nextTick(() => {
    const el = bubble.value
    if (!el || !tip.value) return
    if (el.showPopover) {
      if (el.matches(':popover-open')) el.hidePopover()
      el.showPopover()
    }
    tip.value.left = place(el.offsetWidth || MAX_W)
    el.style.left = `${tip.value.left}px` // 同一帧里就挪到位，不闪一下
  })
}

function hide() {
  clearTimeout(timer)
  tip.value = null
}

function release() {
  hide()
  if (!owner) return
  const { el, text, addedLabel } = owner
  owner = null
  // 期间页面自己改过 title 的，以页面为准
  if (!el.hasAttribute('title')) el.setAttribute('title', text)
  if (addedLabel && el.getAttribute('aria-label') === text) el.removeAttribute('aria-label')
}

const target = (event: Event) => (event.target instanceof Element ? event.target.closest<HTMLElement>('[title]') : null)

function onOver(event: MouseEvent) {
  const el = target(event)
  if (el) take(el)
}
function onOut(event: MouseEvent) {
  if (!owner) return
  const next = event.relatedTarget
  if (next instanceof Node && owner.el.contains(next)) return
  release()
}
function onFocusIn(event: FocusEvent) {
  const el = target(event)
  if (el) take(el, el.matches(':focus-visible'))
}
function onFocusOut(event: FocusEvent) {
  if (owner && event.target instanceof Node && owner.el.contains(event.target)) release()
}

const listeners = [
  ['mouseover', onOver],
  ['mouseout', onOut],
  ['focusin', onFocusIn],
  ['focusout', onFocusOut],
  ['mousedown', hide], // 点了就收起，免得挡住点出来的菜单
  ['keydown', hide],
  ['scroll', hide],
] as const

onMounted(() => {
  for (const [name, fn] of listeners) document.addEventListener(name, fn as EventListener, true)
})
onBeforeUnmount(() => {
  for (const [name, fn] of listeners) document.removeEventListener(name, fn as EventListener, true)
  release()
})
</script>

<template>
  <div
    v-if="tip"
    ref="bubble"
    class="tooltip-bubble"
    :class="{ below: tip.below }"
    role="tooltip"
    popover="manual"
    :style="{ left: `${tip.left}px`, top: `${tip.top}px` }"
  >
    {{ tip.text }}
  </div>
</template>
