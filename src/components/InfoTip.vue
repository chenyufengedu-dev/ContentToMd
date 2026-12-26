<script setup lang="ts">
// ⓘ 提示：鼠标悬停或用键盘聚焦时显示说明气泡。
// 气泡挂到页面最外层、按图标位置定位，不会被右栏这类可滚动区域的边缘切掉；靠近窗口边缘时自动往里收
import { ref, watch } from 'vue'
import { Info } from './icons'

const props = defineProps<{ text: string; interactive?: boolean }>()

const btn = ref<HTMLElement>()
const pos = ref<{ left: number; top: number; below: boolean } | null>(null)
const MAX_W = 240
const GAP = 8

function show() {
  const r = btn.value?.getBoundingClientRect()
  if (!r) return
  const below = r.top < 72 // 上面放不下时放到下面
  const center = r.left + r.width / 2
  const left = Math.min(Math.max(GAP, center - MAX_W / 2), window.innerWidth - MAX_W - GAP)
  pos.value = { left, top: below ? r.bottom + GAP : r.top - GAP, below }
}
const hide = () => (pos.value = null)

// 可点击的提示在表单滚动后不再指向原位置，关闭时同步移除监听。
watch(
  () => props.interactive && !!pos.value,
  (open, _, onCleanup) => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('scroll', hide, true)
    onCleanup(() => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('scroll', hide, true)
    })
  },
)
</script>

<template>
  <span class="tip">
    <button
      ref="btn"
      type="button"
      class="tip-btn hit-area"
      :aria-label="text"
      @click="interactive && show()"
      @mouseenter="show"
      @mouseleave="hide"
      @focus="show"
      @blur="hide"
    >
      <Info :size="15" aria-hidden="true" />
    </button>
    <Teleport to="body">
      <Transition name="bubble">
        <span
          v-if="pos"
          class="tooltip-bubble bubble"
          :class="{ below: pos.below }"
          role="tooltip"
          :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
          >{{ text }}</span
        >
      </Transition>
    </Teleport>
  </span>
</template>

<style scoped>
.tip {
  display: inline-flex;
}
.tip-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--faint);
  display: grid;
  place-items: center;
  cursor: help;
}
.tip-btn:hover:not(:disabled) {
  background: none;
  color: var(--muted);
}
.bubble-enter-active,
.bubble-leave-active {
  transition: opacity var(--ease);
}
.bubble-enter-from,
.bubble-leave-to {
  opacity: 0;
}
</style>
