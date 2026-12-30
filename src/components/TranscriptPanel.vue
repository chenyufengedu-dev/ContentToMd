<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { cueTime } from '../core/audio'
import type { TranscriptRow } from '../core/transcript'
import { AudioLines } from './icons'
import { vPress } from './pressFeedback'

const props = defineProps<{
  rows: TranscriptRow[]
  current?: number
  visible: boolean
  failed: boolean
  ready: boolean
  active: { from: number; to: number } | 'none' | null
}>()
const emit = defineEmits<{ seek: [seconds: number]; scroll: [] }>()
const scroller = ref<HTMLElement>()
const following = ref(true)
const timed = computed(() => props.rows.some((row) => row.cue))
const hint = computed(() => {
  if (props.failed) return '无法播放原文件，仍可阅读转写稿。'
  if (!props.ready) return ''
  if (!timed.value) return '本次转写没有可用时间戳，可拖动进度条回听。'
  return props.rows.every((row) => row.cue) ? '点击文字回听' : '有时间标记的内容可点击回听'
})

function reveal(i: number, smooth = true) {
  const container = scroller.value
  const el = container?.querySelector<HTMLElement>(`[data-i="${i}"]`)
  if (!props.visible || !container || !el || !container.clientHeight) return
  const previous = el.previousElementSibling
  const space = Math.max(0, container.clientHeight - el.offsetHeight)
  const top =
    el.offsetTop -
    (previous instanceof HTMLElement && previous.offsetHeight <= space / 2 ? previous.offsetHeight : space * 0.32)
  const animate = smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  container.scrollTo({ top: Math.max(0, top), behavior: animate ? 'smooth' : 'instant' })
}
function browse() {
  if (!following.value) return
  following.value = false
  const el = scroller.value
  el?.scrollTo?.({ top: el.scrollTop, behavior: 'instant' })
}
function resume() {
  following.value = true
  if (props.current !== undefined) reveal(props.current)
}
function jump(time: number) {
  following.value = true
  emit('seek', time)
  void nextTick(() => {
    if (following.value && props.current !== undefined) reveal(props.current)
  })
}
function clickText(e: MouseEvent, row: TranscriptRow) {
  const selection = window.getSelection()
  if (
    !row.cue ||
    (selection && !selection.isCollapsed && selection.anchorNode && scroller.value?.contains(selection.anchorNode))
  )
    return
  const word = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[data-seconds]') : null
  jump(word ? Number(word.dataset.seconds) : row.cue.start)
}
function keyboard(e: KeyboardEvent) {
  if (['ArrowDown', 'ArrowUp', 'PageUp', 'PageDown', 'Home', 'End', 'Tab'].includes(e.key)) browse()
}
function linked(i: number) {
  const a = props.active
  return a && a !== 'none' && i >= a.from && i <= a.to
}
watch(
  () => props.current,
  (i) => {
    if (following.value && i !== undefined) reveal(i)
  },
  { flush: 'post' },
)
watch(
  () => props.visible,
  (visible) => {
    if (visible && following.value && props.current !== undefined) reveal(props.current, false)
  },
  { flush: 'post' },
)
watch(
  () => props.active,
  (a) => {
    if (!a || a === 'none') return
    browse()
    reveal(a.from)
  },
  { flush: 'post' },
)
function activeRect() {
  const a = props.active
  if (!a || a === 'none') return null
  return scroller.value?.querySelector(`[data-i="${a.from}"]`)?.getBoundingClientRect() ?? null
}
defineExpose({ activeRect, viewportRect: () => scroller.value?.getBoundingClientRect() ?? null, resume })
</script>

<template>
  <aside class="transcription" aria-label="转写稿">
    <div class="transcript-head">
      <span>{{ active === 'none' ? '未找到对应原文。' : hint }}</span>
      <button
        v-if="timed"
        v-press
        class="follow"
        type="button"
        :aria-pressed="following"
        @click="following ? browse() : resume()"
      >
        <template v-if="following"><AudioLines :size="14" />自动跟随</template>
        <template v-else>回到当前句</template>
      </button>
    </div>
    <div
      ref="scroller"
      class="transcript-scroll"
      role="region"
      aria-label="转写内容"
      tabindex="0"
      @wheel.passive="$event.deltaY && browse()"
      @touchmove.passive="browse"
      @keydown="keyboard"
      @pointerdown.self="browse"
      @scroll="emit('scroll')"
    >
      <div
        v-for="(row, i) in rows"
        :key="row.start"
        class="cue"
        :class="{ 'has-time': timed, linked: linked(i) }"
        :data-i="i"
        :aria-current="current === i ? 'true' : undefined"
      >
        <button
          v-if="row.cue"
          v-press
          type="button"
          class="cue-time"
          :aria-label="'从 ' + cueTime(row.cue.start) + ' 回听'"
          @click="jump(row.cue.start)"
        >
          {{ cueTime(row.cue.start) }}
        </button>
        <span class="cue-text" :class="{ seekable: row.cue }" @click="clickText($event, row)">
          <template v-if="row.cue?.words?.length">
            <template v-for="(word, j) in row.cue.words" :key="word.from"
              >{{ row.text.slice((row.cue.words[j - 1]?.to ?? row.start) - row.start, word.from - row.start)
              }}<span class="cue-word" :data-seconds="word.start">{{
                row.text.slice(word.from - row.start, word.to - row.start)
              }}</span></template
            >{{ row.text.slice(row.cue.words[row.cue.words.length - 1].to - row.start) }}
          </template>
          <template v-else>{{ row.text }}</template>
        </span>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.transcription {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.transcript-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  min-height: var(--h-md);
  margin-inline: var(--sp-5);
  font-size: var(--fs-sm);
  color: var(--faint);
  line-height: 1.5;
}
.follow,
.cue-time {
  background: transparent;
  border: 0;
  padding: 0;
  font-size: var(--fs-sm);
  color: var(--muted);
}
.follow {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  height: var(--h-xs);
  white-space: nowrap;
}
.follow[aria-pressed='false'],
.follow:hover,
.cue-time:hover,
.cue[aria-current] .cue-time {
  color: var(--accent);
}
.transcript-scroll {
  min-height: 0;
  overflow-y: auto;
  position: relative;
  overscroll-behavior: contain;
  padding: 0 var(--sp-5) var(--sp-4);
  font-size: var(--fs-reading);
  line-height: var(--reading-line);
  color: var(--muted);
  user-select: text;
  mask-image: linear-gradient(
    transparent,
    currentColor var(--sp-2),
    currentColor calc(100% - var(--sp-2)),
    transparent
  );
  overflow-anchor: none;
}
.cue {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  padding-block: var(--sp-2);
  transition: color var(--ease);
}
.cue.has-time {
  grid-template-columns: var(--sp-7) minmax(0, 1fr);
  gap: var(--sp-2);
}
.cue-time {
  font-variant-numeric: tabular-nums;
  align-self: start;
  height: calc(var(--fs-reading) * var(--reading-line));
  text-align: left;
  font-weight: inherit;
}
.has-time .cue-text {
  grid-column: 2;
}
.cue-text {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  text-wrap: balance;
}
.cue.linked .cue-text {
  color: var(--fg-strong);
}
.cue[aria-current] {
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
}
.seekable {
  cursor: pointer;
}
.cue-word:hover {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 0.24em;
}
</style>
