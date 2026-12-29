<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { cardDate, calendarRange, type LibraryPeriod, type LibraryKind, UNKNOWN_KIND } from '../core/library'
import type { SourceType } from '../core/note'
import { hasPrimaryModifier } from '../shell/platform'
import {
  CalendarDays,
  Check,
  Unorganized,
  FileText,
  Folder,
  Hash,
  ImageIcon,
  Mic,
  Search,
  SlidersHorizontal,
  TextInput,
  Video,
  X,
} from './icons'
import { vPress } from './pressFeedback'
import LibraryFilterChip from './LibraryFilterChip.vue'

const props = defineProps<{ day: string; domain: string | null; tags: string[]; hiddenForNote?: boolean }>()
const query = defineModel<string>('query', { required: true })
const period = defineModel<LibraryPeriod>('period', { required: true })
const localOnly = defineModel<boolean>('localOnly', { default: false })
const types = defineModel<LibraryKind[]>('types', { required: true })
const emit = defineEmits<{ removeDomain: []; removeTag: [tag: string]; clear: [] }>()

const periods = {
  all: ['不限', '不限时间'],
  today: ['今天', '今天'],
  week: ['近 7 天', '最近 7 天'],
  month: ['近 30 天', '最近 30 天'],
}
const icons = { 文字: TextInput, 图片: ImageIcon, 视频: Video, 音频: Mic, 文档: FileText }
const kinds = Object.keys(icons) as SourceType[]
const menuId = useId()
const trayId = useId()
const panel = ref<'filters' | 'tray' | null>(null)
const toolbar = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const more = ref<HTMLButtonElement>()
const input = ref<HTMLInputElement>()
const search = ref<HTMLElement>()
const row = ref<HTMLElement>()
const words = ref<HTMLElement>()

// 只提交有效区间。输入中途暂时缺失的年月日，不参与结果和标签的计算。
const custom = computed(() => typeof period.value === 'object')
const draft = ref({ start: '', end: '' })
const startField = ref<HTMLInputElement>()
const error = computed(() => {
  const { start, end } = draft.value
  if (!start || !end) return '请选择起止日期。'
  if (start > end) return '结束日期不能早于开始日期。'
  if (end > props.day) return '结束日期不能晚于今天。'
  return ''
})
function togglePanel(name: 'filters' | 'tray') {
  if (name === 'filters' && typeof period.value === 'object') draft.value = { ...period.value }
  panel.value = panel.value === name ? null : name
}
async function customDate() {
  if (!custom.value) {
    const range = calendarRange(period.value === 'all' ? 'week' : period.value, props.day)!
    draft.value = { ...range }
    period.value = range
  }
  await nextTick()
  startField.value?.focus({ preventScroll: true })
}
watch(
  draft,
  () => {
    const range = period.value
    if (
      typeof range === 'object' &&
      !error.value &&
      (draft.value.start !== range.start || draft.value.end !== range.end)
    )
      period.value = { ...draft.value }
  },
  { deep: true },
)
const periodLabel = computed(() => {
  if (typeof period.value === 'string') return periods[period.value][1]
  const compact = (date: string) => cardDate(date, Number(props.day.slice(0, 4))).replaceAll('-', '/')
  const { start, end } = period.value
  return start === end ? compact(start) : compact(start) + ' – ' + compact(end)
})

const chips = computed(() => {
  const items = []
  if (props.domain !== null)
    items.push({
      id: 'domain',
      kind: 'domain',
      description: '领域',
      icon: Folder,
      label: props.domain,
      remove: () => emit('removeDomain'),
    })
  for (const tag of props.tags)
    items.push({
      id: 'tag-' + tag,
      kind: 'tag',
      description: '标签',
      icon: Hash,
      label: tag,
      remove: () => emit('removeTag', tag),
    })
  if (period.value !== 'all')
    items.push({
      id: 'period',
      kind: 'period',
      description: '收藏时间',
      icon: CalendarDays,
      label: periodLabel.value,
      remove: () => (period.value = 'all'),
    })
  for (const kind of [...kinds, UNKNOWN_KIND] as const)
    if (types.value.includes(kind))
      items.push({
        id: kind,
        kind: 'type',
        description: '素材类型',
        icon: kind === UNKNOWN_KIND ? FileText : icons[kind],
        label: kind,
        remove: () => (types.value = types.value.filter((t) => t !== kind)),
      })
  if (localOnly.value)
    items.push({
      id: 'local',
      kind: 'local',
      description: '整理状态',
      icon: Unorganized,
      label: '未用 AI 整理',
      remove: () => (localOnly.value = false),
    })
  return items
})
async function removeChip(index: number) {
  const group = panel.value === 'tray' ? '.all-chips' : '.filter-chips'
  const focused = document.activeElement?.closest(group)
  chips.value[index].remove()
  if (!focused) return
  await nextTick()
  const remaining = focused.querySelectorAll<HTMLButtonElement>('.chip:not(.measuring) button')
  const target = remaining[index] ?? remaining[index - 1] ?? input.value
  if (focused.isConnected) target?.focus({ preventScroll: true })
  else input.value?.focus({ preventScroll: true })
}
function onBackspace(e: KeyboardEvent) {
  if (!query.value && !e.isComposing && e.key === 'Backspace') chips.value.at(-1)?.remove()
}
function clearQuery() {
  query.value = ''
  input.value?.focus({ preventScroll: true })
}
function clearFilters() {
  panel.value = null
  emit('clear')
  input.value?.focus({ preventScroll: true })
}

// 超出一行的条件仍保留自然宽度供测量。优先留出关键词的位置，避免横向滚动。
const visible = ref(Infinity)
const extra = computed(() => Math.max(0, chips.value.length - visible.value))
function measure() {
  const box = search.value
  if (!box?.clientWidth || !row.value || !words.value) return
  const style = getComputedStyle(box)
  const gap = parseFloat(style.columnGap)
  const reserve = Math.min(
    Math.max(words.value.offsetWidth + 2 * gap, 7 * parseFloat(style.fontSize)),
    box.clientWidth * 0.38,
  )
  let available = box.clientWidth - 2 * parseFloat(style.paddingLeft) - reserve
  for (const el of box.querySelectorAll(':scope > svg, :scope > .clear-all, :scope > .clear'))
    available -= el.getBoundingClientRect().width + gap
  const widths = Array.from(row.value.children, (el) => el.getBoundingClientRect().width + gap)
  const countWidth = widths.pop()!
  let used = widths.reduce((a, b) => a + b, 0)
  let n = widths.length
  if (used > available) {
    while (n && used + countWidth > available) used -= widths[--n]
  }
  visible.value = n
}
watch(extra, (count) => {
  if (!count && panel.value === 'tray') {
    panel.value = null
    input.value?.focus({ preventScroll: true })
  }
})
watch([chips, query], measure, { flush: 'post' })
let observer: ResizeObserver | undefined
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure)
    observer.observe(search.value!)
  }
  window.addEventListener('keydown', focusSearch)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('keydown', focusSearch)
})
function focusSearch(e: KeyboardEvent) {
  if (
    props.hiddenForNote ||
    e.defaultPrevented ||
    e.isComposing ||
    !hasPrimaryModifier(e) ||
    e.key.toLowerCase() !== 'f' ||
    !input.value?.getClientRects().length
  )
    return
  e.preventDefault()
  panel.value = null
  input.value.focus()
  input.value.select()
}
function onOutside(e: Event) {
  const el = e.target
  // 鼠标按下到松开之间保留布局，否则空结果里的操作会移出鼠标下方。
  if (e.type === 'focusin' && el instanceof Element && !el.matches(':focus-visible')) return
  if (
    !(el instanceof Element) ||
    !toolbar.value?.contains(el) ||
    (el.closest('.search') && !el.closest('.overflow-count,.tray'))
  )
    panel.value = null
}
function closeOnEscape(e: KeyboardEvent) {
  if (!panel.value || e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
  e.preventDefault()
  const anchor = panel.value === 'tray' ? more.value : trigger.value
  panel.value = null
  anchor?.focus({ preventScroll: true })
}
watch(
  () => props.hiddenForNote,
  () => (panel.value = null),
)
watch(panel, (current, _, cleanup) => {
  if (!current) return
  document.addEventListener('click', onOutside, true)
  document.addEventListener('focusin', onOutside)
  document.addEventListener('keydown', closeOnEscape)
  cleanup(() => {
    document.removeEventListener('click', onOutside, true)
    document.removeEventListener('focusin', onOutside)
    document.removeEventListener('keydown', closeOnEscape)
  })
})
</script>
<template>
  <div ref="toolbar" class="toolbar" @keydown.esc="closeOnEscape">
    <div ref="search" class="search" @click.self="input?.focus()">
      <Search :size="16" aria-hidden="true" @click="input?.focus()" />
      <div v-if="chips.length" ref="row" class="filter-chips" aria-label="已选筛选条件">
        <LibraryFilterChip
          v-for="(item, i) in chips"
          :key="item.id"
          :item="item"
          :class="{ measuring: i >= visible }"
          @remove="removeChip(i)"
        />
        <button
          ref="more"
          class="overflow-count"
          :class="{ measuring: !extra }"
          :aria-label="'查看全部筛选条件，另有' + extra + '项'"
          :aria-expanded="panel === 'tray'"
          :aria-controls="trayId"
          @click="togglePanel('tray')"
        >
          +{{ extra || chips.length }}
        </button>
      </div>
      <div v-if="panel === 'tray'" :id="trayId" class="tray pop" role="group" aria-label="全部筛选条件">
        <div class="section-heading">
          <strong>已选条件</strong>
          <button class="clear-all" @click="clearFilters">清除条件</button>
        </div>
        <div class="all-chips">
          <LibraryFilterChip v-for="(item, i) in chips" :key="item.id" :item="item" @remove="removeChip(i)" />
        </div>
      </div>
      <span ref="words" class="measuring" aria-hidden="true">{{ query.slice(0, 32) }}</span>
      <input
        ref="input"
        v-model="query"
        :placeholder="chips.length ? '搜索笔记' : '搜索笔记、原文、转写稿等'"
        aria-label="搜索收藏"
        spellcheck="false"
        @keydown.esc="!panel && !$event.isComposing && (query = '')"
        @keydown.delete="onBackspace"
      />
      <button v-if="chips.length >= 2" v-press class="clear-all" @click="clearFilters">清除条件</button>
      <button v-if="query" v-press class="clear" aria-label="清除搜索" @click="clearQuery">
        <X :size="14" aria-hidden="true" />
      </button>
    </div>
    <button
      ref="trigger"
      v-press
      class="filter-anchor"
      :class="{ applied: period !== 'all' || types.length || localOnly }"
      aria-label="筛选"
      :aria-expanded="panel === 'filters'"
      :aria-controls="menuId"
      :title="panel === 'filters' ? '收起筛选' : '按收藏时间、素材类型和整理状态筛选'"
      @click="togglePanel('filters')"
    >
      <SlidersHorizontal :size="17" aria-hidden="true" />
    </button>
    <div v-if="panel === 'filters'" :id="menuId" class="choice-pop pop" role="group" aria-label="筛选收藏">
      <section aria-label="收藏时间">
        <div class="section-heading">
          <h3>收藏时间</h3>
          <button class="pick-dates" :aria-pressed="custom" @click="customDate">
            <CalendarDays :size="14" aria-hidden="true" />自定义日期
          </button>
        </div>
        <div role="radiogroup" aria-label="常用时间" class="date-switch">
          <label v-for="([label, name], key) in periods" :key="key" class="opt">
            <input v-model="period" type="radio" :name="menuId" :value="key" :aria-label="name" />
            {{ label }}
          </label>
        </div>
        <div v-if="custom" class="filter-range">
          <label
            >开始日期<input ref="startField" v-model="draft.start" type="date" :max="day" aria-label="开始日期"
          /></label>
          <label>结束日期<input v-model="draft.end" type="date" :max="day" aria-label="结束日期" /></label>
          <span v-if="error" class="date-issue" role="alert">{{ error }}</span>
        </div>
      </section>
      <section class="quick-kinds" aria-label="素材类型">
        <h3>素材类型<small>多选</small></h3>
        <div class="type-tags">
          <label v-for="kind in kinds" :key="kind" class="opt">
            <input v-model="types" type="checkbox" :value="kind" />
            {{ kind }}
          </label>
        </div>
      </section>
      <div class="local-filter">
        <button v-press type="button" :aria-pressed="localOnly" @click="localOnly = !localOnly">
          <Unorganized :size="15" aria-hidden="true" />只看未用 AI 整理的笔记<span
            ><Check v-if="localOnly" :size="13" aria-hidden="true"
          /></span>
        </button>
      </div>
    </div>
    <slot />
  </div>
</template>
<style scoped>
.toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--h-md) auto max-content;
  position: relative;
  z-index: 5;
  align-items: center;
  gap: var(--sp-3);
  margin-bottom: var(--sp-5);
}
.search {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  height: var(--h-md);
  padding: var(--sp-1) var(--px-sm);
  border-radius: var(--radius-md);
  background: var(--card);
  color: var(--faint);
  box-shadow: var(--shadow-card);
}
.search:has(> input:focus) {
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 4px var(--accent-soft);
}
.filter-chips {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex: none;
}
.search > svg {
  flex: none;
}
.measuring {
  position: absolute;
  visibility: hidden;
  white-space: pre;
  left: 0;
  max-width: 100%;
  overflow: hidden;
}
.search input {
  flex: 1;
  min-width: 0;
  width: 100%;
  padding: 0;
  height: var(--sp-6);
  border: 0;
  outline: none;
  background: none;
  font: inherit;
  color: var(--fg);
}
.search input::placeholder {
  color: var(--faint);
}
.clear-all {
  flex: none;
  height: var(--sp-6);
  white-space: nowrap;
  padding: 0 var(--sp-3);
  border: 0;
  background: none;
  font-size: var(--fs-sm);
  color: var(--muted);
}
.clear-all:hover:not(:disabled) {
  color: var(--accent);
  background: var(--accent-soft);
}
.clear {
  flex: none;
  display: grid;
  place-items: center;
  width: var(--h-xs);
  height: var(--h-xs);
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--faint);
}

/* 展开与已选共用视图切换按钮的强调色，收起后保留一个提示点。 */
.filter-anchor {
  position: relative;
  display: grid;
  place-items: center;
  color: var(--muted);
  background: none;
  border: 0;
  padding: 0;
}
.filter-anchor[aria-expanded='true'],
.filter-anchor.applied {
  background: var(--accent-soft);
  color: var(--accent);
}
.filter-anchor[aria-expanded='true'] {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent);
}
.filter-anchor.applied[aria-expanded='false']::after {
  content: '';
  position: absolute;
  top: calc(var(--sp-1) * 1.25);
  right: calc(var(--sp-1) * 1.25);
  width: calc(var(--sp-1) * 1.25);
  aspect-ratio: 1;
  background: var(--accent);
  border-radius: var(--radius-num);
}
.overflow-count {
  height: var(--sp-6);
  padding: 0 var(--sp-2);
  border-radius: var(--radius-pill);
  border: none;
  font-variant-numeric: tabular-nums;
  font-size: var(--fs-sm);
  font-weight: var(--fw-label);
  background: var(--hover);
  color: var(--muted);
  flex: none;
}
.overflow-count:hover:not(:disabled),
.overflow-count[aria-expanded='true'] {
  color: var(--accent);
  background: var(--accent-soft);
}
.pop {
  position: absolute;
  z-index: 1;
  top: calc(100% + var(--sp-2));
  box-sizing: border-box;
  background: var(--card);
  color: var(--fg);
  padding: var(--sp-4) var(--px-md) calc(2 * var(--sp-2));
  box-shadow: var(--shadow-pop);
  border: 1px solid var(--pop-border);
  border-radius: var(--px-md);
  animation: appear var(--ease);
}
@keyframes appear {
  from {
    opacity: 0;
    transform: translateY(calc(-1 * var(--sp-1)));
  }
}
@media (prefers-reduced-motion: reduce) {
  .pop {
    animation: none;
  }
}
.tray {
  left: 0;
  width: min(100%, var(--library-tray-width));
  max-height: min(60vh, var(--select-menu-max-height));
  overflow: auto;
  overscroll-behavior: contain;
}
.all-chips {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
.choice-pop {
  right: 0;
  width: min(100%, var(--library-filter-width));
  line-height: 1.5;
  user-select: none;
}
.local-filter {
  margin-top: var(--sp-4);
  padding-top: var(--sp-2);
  border-top: 1px solid var(--line);
}
.local-filter button {
  display: flex;
  width: 100%;
  height: var(--h-dialog);
  align-items: center;
  gap: var(--sp-2);
  padding: 0 var(--sp-2);
  font-size: var(--fs-sm);
  border: 0;
  border-radius: var(--radius-sm);
  color: var(--muted);
  background: none;
}
.local-filter button:hover {
  background: var(--hover);
}
.local-filter button[aria-pressed='true'] {
  background: var(--accent-soft);
  color: var(--accent);
}
.local-filter span {
  margin-left: auto;
  display: grid;
  place-items: center;
  width: var(--fs-md);
  height: var(--fs-md);
  border: 1px solid var(--line-strong);
  border-radius: var(--sp-1);
}
.local-filter [aria-pressed='true'] span {
  border-color: currentColor;
}
.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--sp-2);
}
.section-heading strong,
.choice-pop h3 {
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
  margin: 0;
  white-space: nowrap;
  font-size: var(--fs-md);
  font-weight: var(--fw-label);
  line-height: var(--sp-5);
}
.choice-pop small {
  font-size: var(--fs-xs);
  font-weight: normal;
  color: var(--faint);
}
.pick-dates {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-sm);
  color: var(--muted);
  background: none;
  height: calc(var(--h-sm) - var(--sp-1) / 2);
  border: 0;
  border-radius: var(--radius-sm);
  padding: 0 calc(1.5 * var(--sp-1));
  margin-right: calc(-1.5 * var(--sp-1));
}
.pick-dates:hover:not(:disabled),
.pick-dates[aria-pressed='true'] {
  background: var(--accent-soft);
  color: var(--accent);
}
.date-switch {
  display: grid;
  grid-template-columns: 0.83fr 0.83fr 1.1fr 1.24fr;
  gap: calc(var(--sp-1) / 2);
  padding: calc(var(--sp-1) * 0.75);
  border-radius: var(--radius-md);
  background: var(--hover);
}
.opt {
  position: relative;
  display: grid;
  place-items: center;
  white-space: nowrap;
  cursor: pointer;
  color: var(--muted);
  font-size: var(--fs-sm);
}
.opt input {
  position: absolute;
  opacity: 0;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  cursor: inherit;
}
.opt:has(input:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}
.date-switch .opt {
  height: calc(var(--h-sm) - 1px);
  border-radius: calc(var(--radius-md) - var(--sp-1) * 0.75);
}
.date-switch .opt:hover,
.date-switch .opt:has(:checked) {
  color: var(--fg-strong);
}
.date-switch .opt:has(:checked) {
  background: var(--card);
  box-shadow: 0 1px var(--sp-1) color-mix(in srgb, var(--fg-strong) 10%, transparent);
}
.quick-kinds {
  margin-top: calc(2 * var(--sp-2));
}
.type-tags {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: calc(var(--sp-1) * 1.25);
  margin-top: var(--sp-2);
}
.type-tags .opt {
  height: var(--h-sm);
  background: var(--card-muted);
  border-radius: var(--radius-pill);
}
.type-tags .opt:hover {
  color: var(--fg-strong);
  background: var(--hover);
}
.type-tags .opt:has(:checked) {
  background: var(--accent-soft);
  color: var(--accent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 26%, transparent);
  font-weight: var(--fw-label);
}
.filter-range {
  margin-top: calc(var(--sp-2) + var(--sp-1) / 2);
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sp-2);
  font-size: var(--fs-sm);
}
.filter-range label {
  display: grid;
  min-width: 0;
  gap: var(--sp-1);
  color: var(--muted);
}
.filter-range input {
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  height: var(--h-dialog);
  padding: 0 var(--sp-1);
  appearance: none;
  color-scheme: light dark;
  color: var(--fg);
  font: inherit;
  font-variant-numeric: tabular-nums;
  background: var(--card-muted);
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
}
.filter-range input:focus {
  outline: 1px solid var(--accent);
}
.filter-range input::-webkit-datetime-edit {
  padding: 0;
}
.filter-range input::-webkit-calendar-picker-indicator {
  margin: 0;
  padding: 0;
}
.date-issue {
  grid-column: 1/-1;
  color: var(--err);
}
</style>
