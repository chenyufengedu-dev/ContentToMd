<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { ChevronDown, FileText, ImageIcon, Plus } from './icons'
import { vPress } from './pressFeedback'

const props = defineProps<{
  full: boolean
  disabled: boolean
  postAction?: string
  imageLabel: string
  dragging: boolean
}>()
const emit = defineEmits<{ image: []; post: [] }>()
const root = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLElement>()
const menuId = useId()
const open = ref(false)
const above = ref(false)
const alignLeft = ref(false)

function focusTrigger() {
  trigger.value?.focus({ preventScroll: true })
}
defineExpose({ focusTrigger })

function close(restore = false) {
  open.value = false
  document.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('resize', onResize)
  if (restore) focusTrigger()
}
function onResize() {
  close(true)
}
function outside(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node)) close()
}
function onBlur(event: FocusEvent) {
  if (!root.value?.contains(event.relatedTarget as Node | null)) close()
}
watch(
  () => [props.postAction, props.disabled, props.dragging],
  () => close(),
)
onBeforeUnmount(() => close())

async function show(last = false) {
  open.value = true
  document.addEventListener('pointerdown', outside, true)
  window.addEventListener('resize', onResize)
  await nextTick()
  if (!menu.value || !root.value) return
  const anchor = root.value.getBoundingClientRect()
  const popup = menu.value.getBoundingClientRect()
  above.value = anchor.bottom + popup.height > window.innerHeight && anchor.top > popup.height
  const rowRight = root.value.parentElement?.getBoundingClientRect().right ?? window.innerWidth
  alignLeft.value = anchor.left + popup.width <= rowRight
  const items = menu.value.querySelectorAll<HTMLButtonElement>('button:enabled')
  items[last ? items.length - 1 : 0]?.focus({ preventScroll: true })
}

function move(direction: number) {
  if (!menu.value) return
  const items = [...menu.value.querySelectorAll<HTMLButtonElement>('button:enabled')]
  if (!items.length) return
  const index = items.findIndex((item) => item === document.activeElement)
  items[(index + direction + items.length) % items.length]?.focus({ preventScroll: true })
}
function choosePost() {
  close()
  emit('post')
}
function chooseImage() {
  close(open.value)
  emit('image')
}
</script>

<template>
  <div ref="root" class="add" :class="{ dragging }" @focusout="onBlur" @keydown.esc.stop.prevent="close(true)">
    <button
      v-press="'ripple'"
      class="pick"
      type="button"
      :aria-label="imageLabel"
      :disabled="disabled || full"
      @click="chooseImage"
    >
      <Plus :size="20" aria-hidden="true" />
    </button>
    <button
      v-if="postAction"
      ref="trigger"
      v-press
      class="more"
      type="button"
      aria-label="更多添加方式"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-controls="open ? menuId : undefined"
      :disabled="disabled"
      @mousedown.prevent
      @click="open ? close(true) : show()"
      @keydown.down.prevent="show()"
      @keydown.up.prevent="show(true)"
    >
      <ChevronDown :size="16" aria-hidden="true" />
    </button>
    <div
      v-if="open"
      :id="menuId"
      ref="menu"
      class="menu"
      :class="{ above, 'align-left': alignLeft }"
      role="menu"
      aria-label="添加材料"
      @mousedown.prevent
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @keydown.enter.stop
    >
      <button v-press role="menuitem" type="button" tabindex="-1" :disabled="full" @click="chooseImage">
        <ImageIcon :size="16" aria-hidden="true" />添加图片
      </button>
      <button
        v-press
        role="menuitem"
        type="button"
        tabindex="-1"
        title="如果图片来自图文帖子，可补充作者在图片之外发布的文字，让 AI 一起整理。"
        @click="choosePost"
      >
        <FileText :size="16" aria-hidden="true" />{{ postAction }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.add {
  display: flex;
}
button {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: transparent;
  color: var(--muted);
  border: 0;
}
.pick {
  flex: 1;
  border-radius: inherit;
}
.pick:not(:last-child) {
  border-start-end-radius: 0;
  border-end-end-radius: 0;
}
.more {
  width: var(--sp-6);
  border-radius: 0 var(--radius-md) var(--radius-md) 0;
}
.more::before {
  content: '';
  position: absolute;
  left: 0;
  height: var(--sp-5);
  border-left: 1px solid var(--line-strong);
}
.pick:hover:enabled,
.more:hover:enabled,
.more[aria-expanded='true'],
.add.dragging {
  color: var(--fg);
  background: var(--hover);
}
.menu {
  position: absolute;
  top: calc(100% + var(--sp-1));
  right: 0;
  z-index: 10;
  width: max-content;
  padding: var(--sp-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--card);
  box-shadow: var(--shadow-pop);
}
.menu.above {
  top: auto;
  bottom: calc(100% + var(--sp-1));
}
.menu.align-left {
  left: 0;
  right: auto;
}
.menu button {
  width: 100%;
  height: var(--h-md);
  padding: 0 var(--px-sm);
  border-radius: var(--radius-sm);
  justify-content: flex-start;
  gap: var(--sp-2);
  color: var(--fg);
}
.menu button:hover:enabled,
.menu button:focus-visible {
  background: var(--accent-soft);
  color: var(--accent);
  outline: none;
}
</style>
