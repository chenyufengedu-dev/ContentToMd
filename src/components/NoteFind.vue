<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronDown, Search, X } from './icons'
import { shortcutLabel } from '../shell/platform'
import { clearMatches, noteMatches, paintMatches, targetIndex, type NoteMatch } from './noteMatches'
import type { SearchTarget } from '../core/library'

const props = defineProps<{
  root?: HTMLElement
  ready: boolean
  title: string
  target?: SearchTarget
  extracted: boolean
  revision: number
}>()
const emit = defineEmits<{ reveal: [match: NoteMatch] }>()
const query = ref(props.target?.query ?? '')
const visible = ref(!!props.target)
const bar = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const input = ref<HTMLInputElement>()
const found = shallowRef<NoteMatch[]>([])
const index = ref(0)
const active = computed(() => found.value[index.value])
const moved = ref(false)
let highlighted: HTMLElement | undefined
let frame = 0
let previousFocus: HTMLElement | undefined
let observer: MutationObserver | undefined
let paperOffset: number | undefined

// 多行源码在 textarea 内没有可量取的 Range。用相同字排和内容宽度测出所在行。
function fieldRect(field: HTMLTextAreaElement, item: NoteMatch) {
  const bounds = field.getBoundingClientRect()
  field.setSelectionRange(item.offset, item.offset + item.length)
  if (!field.clientWidth) return bounds
  const style = getComputedStyle(field)
  const mirror = document.createElement('div')
  Object.assign(mirror.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    visibility: 'hidden',
    pointerEvents: 'none',
    boxSizing: 'border-box',
    width: field.clientWidth + 'px',
    padding: style.padding,
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    wordBreak: style.wordBreak,
    tabSize: style.tabSize,
  })
  mirror.textContent = field.value
  document.body.append(mirror)
  const range = new Range()
  range.setStart(mirror.firstChild!, item.offset)
  range.setEnd(mirror.firstChild!, item.offset + item.length)
  const line = range.getBoundingClientRect()
  if (item.area === '收藏时的想法') {
    // 两行框按行定位。焦点留在查找栏，回车继续查找，匹配词用随内容滚动的底色标出。
    const height = parseFloat(style.lineHeight)
    const marks = Array.from(
      range.getClientRects(),
      (r) =>
        `linear-gradient(var(--match-color),var(--match-color)) ${r.left}px ${r.top}px / ${r.width}px ${r.height}px no-repeat local`,
    )
    field.style.setProperty('--find-mark', marks.join(','))
    field.scrollTop = Math.floor(line.top / height) * height
  } else field.scrollTop = line.top + line.height / 2 - field.clientHeight / 2
  mirror.remove()
  return new DOMRect(
    bounds.left + line.left,
    bounds.top + field.clientTop + line.top - field.scrollTop,
    line.width,
    line.height,
  )
}

function position() {
  const item = active.value
  if (!item?.element.isConnected) return
  const view = item.element.closest<HTMLElement>('.paper,.props-area,.text')
  if (!view) return
  const rect =
    item.element instanceof HTMLTextAreaElement
      ? fieldRect(item.element, item)
      : (item.range?.getBoundingClientRect?.() ?? item.element.getBoundingClientRect())
  const box = view.getBoundingClientRect()
  if (!box.height) return
  view.scrollTop += rect.top - box.top + rect.height / 2 - box.height * 0.46
  if (view.classList.contains('paper')) paperOffset = view.scrollTop
  const clip = item.element.closest<HTMLElement>('.file,.chip')
  if (clip && clip.scrollWidth > clip.clientWidth)
    clip.scrollLeft += rect.left - clip.getBoundingClientRect().left - clip.clientWidth / 3
}
function clear() {
  paperOffset = undefined
  if (frame) cancelAnimationFrame(frame)
  highlighted?.classList.remove('find-current')
  highlighted?.style.removeProperty('--find-mark')
  highlighted = undefined
  clearMatches()
}
async function display(scroll: boolean) {
  clear()
  const item = active.value
  if (!item) return
  if (scroll) emit('reveal', item)
  await nextTick()
  if (item !== active.value || !visible.value || !item.element.isConnected) return
  paintMatches(found.value, item)
  if (!item.range) {
    highlighted = item.element.closest<HTMLElement>('.pic') ?? item.element
    highlighted.classList.add('find-current')
  }
  if (scroll) {
    position()
    // 切换对照页、首次载入图片后，按最终的纸面尺寸再校准。
    if (typeof requestAnimationFrame === 'function')
      frame = requestAnimationFrame(() => {
        if (!item.element.closest('.paper') || paperOffset !== undefined) position()
      })
  }
}
function scan(scroll: boolean, target?: SearchTarget) {
  if (!props.root || !props.ready || !visible.value) return
  const before = active.value
  found.value = noteMatches(props.root, query.value, props.extracted)
  index.value = scroll
    ? targetIndex(found.value, target)
    : Math.max(
        0,
        found.value.findIndex((m) => m.element === before?.element && m.offset === before.offset),
      )
  void display(scroll)
}
function step(direction: number) {
  if (!found.value.length) return
  index.value = (index.value + direction + found.value.length) % found.value.length
  void display(true)
}
function onEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  e.preventDefault()
  step(e.shiftKey ? -1 : 1)
}
async function open() {
  if (!visible.value) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    visible.value = true
    await nextTick()
    scan(true)
  }
  input.value?.focus({ preventScroll: true })
  input.value?.select()
}
function close() {
  if (!visible.value) return false
  visible.value = false
  clear()
  found.value = []
  const restore = previousFocus
  previousFocus = undefined
  void nextTick(() => {
    if (restore?.isConnected) restore.focus({ preventScroll: true })
    else trigger.value?.focus({ preventScroll: true })
  })
  return true
}
function onScroll() {
  const top = props.root?.querySelector('.paper')?.scrollTop ?? 0
  moved.value = top > 48
  if (paperOffset !== top) paperOffset = undefined
}
function onTextChange() {
  if (visible.value) scan(false)
}
async function imageReady() {
  await nextTick()
  if (visible.value && paperOffset !== undefined && active.value?.element.closest('.paper')?.scrollTop === paperOffset)
    position()
}
watch(
  () => [props.root, props.ready] as const,
  async ([root, ready], _, cleanup) => {
    if (!root || !ready) return
    const paper = root.querySelector('.paper')
    paper?.addEventListener('scroll', onScroll)
    paper?.addEventListener('load', imageReady, true)
    const changed = () => nextTick(onTextChange)
    root.addEventListener('change', changed)
    observer = new MutationObserver(onTextChange)
    const fields = root.querySelector('.props-area:not(.video-panel)')
    if (fields) observer.observe(fields, { childList: true, subtree: true, characterData: true })
    cleanup(() => {
      paper?.removeEventListener('scroll', onScroll)
      paper?.removeEventListener('load', imageReady, true)
      root.removeEventListener('change', changed)
      observer?.disconnect()
    })
    await nextTick()
    if (props.target) {
      scan(true, props.target)
      // 只在初次打开时接住回车，让正文和属性输入框保留自己的按键行为。
      bar.value?.focus({ preventScroll: true })
    }
  },
  { immediate: true, flush: 'post' },
)
watch(() => [props.revision, props.title], onTextChange, { flush: 'post' })
watch(query, () => scan(true), { flush: 'post' })
onBeforeUnmount(clear)
defineExpose({ open, close })
</script>
<template>
  <div ref="bar" class="reading-bar" tabindex="-1" @keydown.enter.self="onEnter">
    <slot />
    <span class="reading-title"
      ><span v-if="moved">{{ title }}</span></span
    >
    <slot v-if="!visible" name="status" />
    <button
      v-if="!visible"
      ref="trigger"
      class="find-button launch"
      :title="'笔记内查找 ' + shortcutLabel('Ctrl+F')"
      aria-label="笔记内查找"
      @click="open"
    >
      <Search :size="17" />
    </button>
    <div v-else class="find" role="search" aria-label="笔记内查找">
      <Search :size="15" />
      <input
        ref="input"
        v-model="query"
        aria-label="查找内容"
        placeholder="笔记内查找"
        spellcheck="false"
        @keydown.enter="onEnter"
      />
      <span v-if="query.trim()" class="find-count" role="status">{{
        found.length ? index + 1 + ' / ' + found.length : '未找到'
      }}</span>
      <button
        class="find-button prev"
        aria-label="上一处"
        title="上一处 (Shift + Enter)"
        :disabled="found.length < 2"
        @click="step(-1)"
      >
        <ChevronDown :size="16" />
      </button>
      <button
        class="find-button"
        aria-label="下一处"
        title="下一处 (Enter)"
        :disabled="found.length < 2"
        @click="step(1)"
      >
        <ChevronDown :size="16" />
      </button>
      <button class="find-button" aria-label="关闭查找" title="关闭查找 (Esc)" @click="close"><X :size="15" /></button>
    </div>
  </div>
</template>

<style scoped>
.reading-bar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: calc(-1 * var(--sp-5)) 0 0;
  padding: var(--sp-4) 0 var(--sp-2);
  background: var(--card);
  min-height: var(--h-md);
}
.reading-title {
  flex: 1;
  min-width: 0;
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
  font-size: var(--fs-md);
  color: var(--muted);
}
.reading-title span {
  padding-inline-start: var(--sp-4);
  border-left: 1px solid var(--line-strong);
}
.find-button {
  height: var(--h-sm);
  width: var(--h-sm);
  padding: 0;
  border: 0;
  display: inline-grid;
  place-items: center;
  background: none;
  color: var(--muted);
  border-radius: var(--radius-sm);
  flex: none;
}
.find-button:hover:not(:disabled) {
  color: var(--fg);
}
.launch {
  margin-right: calc(-1 * var(--sp-2));
}
.find {
  display: flex;
  align-items: center;
  padding-inline: var(--sp-4) var(--sp-1);
  border-radius: var(--radius-md);
  background: var(--card-muted);
  height: var(--h-md);
  gap: var(--sp-1);
  color: var(--muted);
  max-width: 75%;
}
.find:focus-within {
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 var(--sp-1) var(--accent-soft);
}
.find input {
  font: inherit;
  color: var(--fg);
  background: none;
  border: 0;
  outline: 0;
  width: clamp(6em, 10vw, 12em);
  min-width: 0;
}
.prev {
  transform: rotate(180deg);
}
.find-count {
  font-size: var(--fs-sm);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
<style>
.confirm ::highlight(note-find) {
  background-color: var(--highlight-yellow);
  color: var(--fg-strong);
}
.confirm ::highlight(note-current),
.confirm textarea.find-current:not([data-note-field]) {
  background-color: color-mix(in srgb, var(--highlight-yellow) 64%, var(--attention) 36%);
  color: var(--fg-strong);
}
.confirm .pic.find-current {
  box-shadow: 0 0 0 calc(var(--sp-1) / 2) var(--accent);
}
</style>
