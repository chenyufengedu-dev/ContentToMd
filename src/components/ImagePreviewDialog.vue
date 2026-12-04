<script setup lang="ts">
import { ref } from 'vue'
import { Minus, Plus } from './icons'
import NoticeDialog from './NoticeDialog.vue'
import { vPress } from './pressFeedback'

defineProps<{ src: string }>()
const emit = defineEmits<{ close: [] }>()
const viewport = ref<HTMLElement>()
const image = ref<HTMLImageElement>()
const scale = ref(1)
const offset = ref({ x: 0, y: 0 })
const drag = ref<{ pointer: number; x: number; y: number }>()
const MAX_SCALE = 4

function pan(x: number, y: number) {
  if (!viewport.value || !image.value) return
  const maxX = Math.max(0, (image.value.offsetWidth * scale.value - viewport.value.clientWidth) / 2)
  const maxY = Math.max(0, (image.value.offsetHeight * scale.value - viewport.value.clientHeight) / 2)
  offset.value = { x: Math.max(-maxX, Math.min(x, maxX)), y: Math.max(-maxY, Math.min(y, maxY)) }
}

function zoom(next: number, x = 0, y = 0) {
  const bounded = Math.max(1, Math.min(next, MAX_SCALE))
  const ratio = bounded / scale.value
  scale.value = bounded
  pan(x - (x - offset.value.x) * ratio, y - (y - offset.value.y) * ratio)
}

function zoomBy(direction: number) {
  zoom(scale.value + 0.25 * direction)
}

function onWheel(event: WheelEvent) {
  if (!viewport.value || !event.deltaY || event.ctrlKey || event.metaKey) return
  event.preventDefault()
  const rect = viewport.value.getBoundingClientRect()
  zoom(
    scale.value + (event.deltaY < 0 ? 0.25 : -0.25),
    event.clientX - rect.left - rect.width / 2,
    event.clientY - rect.top - rect.height / 2,
  )
}

function startDrag(event: PointerEvent) {
  if (scale.value === 1 || event.button !== 0 || !viewport.value || drag.value) return
  viewport.value.setPointerCapture(event.pointerId)
  drag.value = { pointer: event.pointerId, x: event.clientX - offset.value.x, y: event.clientY - offset.value.y }
}

function moveDrag(event: PointerEvent) {
  if (drag.value?.pointer === event.pointerId) pan(event.clientX - drag.value.x, event.clientY - drag.value.y)
}

function stopDrag(event: PointerEvent) {
  if (drag.value?.pointer === event.pointerId) drag.value = undefined
}
</script>

<template>
  <NoticeDialog title="查看图片" cancel-text="关闭" close-in-header @cancel="emit('close')">
    <div
      ref="viewport"
      class="image-preview-viewport"
      :class="{ 'is-zoomed': scale > 1, 'is-dragging': drag }"
      @wheel="onWheel"
      @pointerdown="startDrag"
      @pointermove="moveDrag"
      @lostpointercapture="stopDrag"
    >
      <img
        ref="image"
        :src="src"
        alt="图片预览"
        draggable="false"
        class="image-preview"
        :style="{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }"
      />
    </div>
    <div class="preview-tools" role="group" aria-label="图片缩放">
      <span>滚轮缩放，放大后可拖动。</span>
      <button v-press="'icon'" aria-label="缩小" title="缩小" :disabled="scale === 1" @click="zoomBy(-1)">
        <Minus :size="16" aria-hidden="true" />
      </button>
      <button v-press aria-label="适应窗口" title="适应窗口" :disabled="scale === 1" @click="zoom(1)">
        {{ Math.round(scale * 100) }}%
      </button>
      <button v-press="'icon'" aria-label="放大" title="放大" :disabled="scale === MAX_SCALE" @click="zoomBy(1)">
        <Plus :size="16" aria-hidden="true" />
      </button>
    </div>
  </NoticeDialog>
</template>

<style scoped>
.image-preview-viewport {
  display: grid;
  place-items: center;
  overflow: hidden;
  touch-action: none;
  user-select: none;
}
.image-preview-viewport.is-zoomed {
  cursor: grab;
}
.image-preview-viewport.is-dragging {
  cursor: grabbing;
}
.image-preview {
  display: block;
  max-width: 100%;
  max-height: 60vh;
}
.preview-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-1);
  margin-top: var(--sp-2);
  color: var(--muted);
  font-size: var(--fs-sm);
}
.preview-tools span {
  margin-right: auto;
}
.preview-tools button {
  display: grid;
  place-items: center;
  height: var(--h-xs);
  min-width: var(--h-xs);
  padding-inline: var(--sp-1);
  border: 0;
}
</style>
