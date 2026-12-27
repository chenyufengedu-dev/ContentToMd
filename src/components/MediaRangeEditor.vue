<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { cueTime, formatDuration, spanLabel, type MediaRange } from '../core/audio'
import { previewVideoFrames } from '../core/videoFrames'
import { Pause, Play, Volume, VolumeMute } from './icons'
import { vPress } from './pressFeedback'

const props = defineProps<{
  player: HTMLMediaElement
  url: string
  duration: number
  open: boolean
  active: boolean
  readWave: (cancel: AbortSignal) => Promise<Float32Array>
}>()
const emit = defineEmits<{ invalid: [invalid: boolean] }>()
const range = defineModel<MediaRange>()
const video = props.player instanceof HTMLVideoElement
const band = ref<HTMLElement>()
const width = ref(0)
const total = computed(() => Math.ceil(props.duration))
const start = computed(() => range.value?.start ?? 0)
const end = computed(() => Math.ceil(range.value?.end ?? props.duration))
const pos = ref(start.value)
const muted = ref(props.player.muted)
const playing = ref(false)
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
// 读数按整秒显示，但胶片、波形和进度针都按实际时长定位。
const percent = (time: number) => Math.min(100, (time / props.duration) * 100) + '%'
const ticks = computed(() => {
  const max = Math.max(2, Math.min(6, Math.floor(width.value / 75), total.value))
  const target = total.value / max
  const step =
    [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600].find((s) => s >= target) ??
    Math.ceil(target / 3600) * 3600
  const values = [0]
  for (let i = step; i < total.value - step / 2; i += step) values.push(i)
  values.push(total.value)
  return values
})

// 展开后才加载本地预览。收起时中止未完成的读取，已生成的缩略图和波形可复用。
const frames = ref<string[]>([])
const wave = shallowRef<Float32Array>()
const previewHint = ref('')
const playbackHint = ref('')
const gradient = useId()
const frameCount = 10
async function preview(signal: AbortSignal) {
  if (video ? frames.value.filter(Boolean).length === frameCount : wave.value) return
  previewHint.value = video ? '正在读取画面…' : '正在读取波形…'
  try {
    if (video) {
      const times = Array.from({ length: frameCount }, (_, i) => ((i + 0.5) * props.duration) / frameCount)
      await previewVideoFrames(props.url, times, signal, (time, data) => {
        frames.value[times.indexOf(time)] = data
        previewHint.value = ''
      })
    } else {
      const samples = await props.readWave(signal)
      if (signal.aborted) return
      wave.value = samples
      previewHint.value = ''
    }
  } catch {
    if (!signal.aborted) previewHint.value = video ? '无法读取胶片，仍可选择片段。' : '无法读取波形，仍可选择片段。'
  }
}

// 合并同一像素覆盖的采样，外层保留瞬时峰值，内层表现声音强弱。拖动只改变渐变边界。
const outline = computed(() => {
  const data = wave.value
  if (!data) return
  const bins = data.length / 3
  const n = Math.min(bins, Math.round(width.value * 2))
  if (n < 2) return
  const upper: string[] = [],
    lower: string[] = [],
    body: string[] = [],
    base: string[] = []
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * bins) / n),
      to = Math.floor(((i + 1) * bins) / n)
    let high = 0,
      low = 0,
      power = 0
    for (let j = from * 3; j < to * 3; j += 3) {
      high = Math.max(high, data[j])
      low = Math.max(low, data[j + 1])
      power += data[j + 2] ** 2
    }
    const energy = Math.sqrt(power / (to - from)) * 1.53
    const point = (value: number) => i + ',' + Math.round(value * 1000)
    upper.push(point(-high))
    lower.push(point(low))
    body.push(point(-Math.min(high, energy)))
    base.push(point(Math.min(low, energy)))
  }
  return {
    box: '0 -1160 ' + (n - 1) + ' 2320',
    peaks: upper.concat(lower.reverse()).join(' '),
    energy: body.concat(base.reverse()).join(' '),
  }
})

let raf = 0
let timer = 0
let session = 0
function stop() {
  session++
  if (playing.value || !props.player.paused) props.player.pause()
  playing.value = false
  cancelAnimationFrame(raf)
  clearTimeout(timer)
}
function seek(time: number) {
  pos.value = time
  cancelAnimationFrame(raf)
  const player = props.player
  function apply() {
    player.currentTime = Math.min(time, Math.max(0, props.duration - 0.01))
  }
  if (drag.value) raf = requestAnimationFrame(apply)
  else apply()
}
function toggleMute() {
  const player = props.player
  player.muted = !player.muted
  muted.value = player.muted
}
function finish() {
  stop()
  seek(end.value)
}
function update() {
  const player = props.player
  if (!playing.value) return
  if (player.ended || player.currentTime >= end.value - 0.01) return finish()
  if (player.paused) return stop()
  if (!player.seeking) pos.value = clamp(player.currentTime, start.value, end.value)
  raf = requestAnimationFrame(update)
}
function guardEnd() {
  clearTimeout(timer)
  if (!playing.value) return
  const left = end.value - props.player.currentTime
  if (left <= 0.01 || props.player.ended) return finish()
  timer = window.setTimeout(guardEnd, Math.max(10, left * 1000))
}
async function togglePlay() {
  if (playing.value) return stop()
  if (!commit()) return
  playbackHint.value = ''
  if (pos.value >= end.value - 0.06 || pos.value < start.value) seek(start.value)
  else seek(pos.value)
  playing.value = true
  const id = ++session
  try {
    await props.player.play()
    if (id !== session) return
    update()
    guardEnd()
  } catch {
    if (id !== session) return
    stop()
    playbackHint.value = '暂时无法播放，仍可拖动选区或输入时间。'
  }
}

type Edge = 'start' | 'end'
type Handle = Edge | 'pos'
const fields = [
  { id: 'start', label: '开始' },
  { id: 'end', label: '结束' },
] as const
const typed = ref({ start: cueTime(start.value), end: cueTime(end.value) })
const error = ref<{ id: Edge; message: string }>()
function sync() {
  typed.value = { start: cueTime(start.value), end: cueTime(end.value) }
  error.value = undefined
  emit('invalid', false)
}
function select(a: number, b: number, time: number) {
  range.value = a === 0 && b === total.value ? undefined : { start: a, end: Math.min(b, props.duration) }
  seek(time)
  typed.value = { start: cueTime(a), end: cueTime(b) }
  error.value = undefined
  emit('invalid', false)
}
function parse(text: string) {
  const value = text.trim().replace('：', ':')
  if (/^\d+$/.test(value)) return Number(value)
  const m = value.match(/^(\d+):([0-5]?\d)$/)
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN
}
function commit(show = true) {
  const a = parse(typed.value.start),
    b = parse(typed.value.end)
  function fail(id: Edge, message: string) {
    error.value = show ? { id, message } : undefined
    emit('invalid', true)
    return false
  }
  if (!Number.isFinite(a) || !Number.isFinite(b))
    return fail(!Number.isFinite(a) ? 'start' : 'end', '按分和秒填写时间，例如 00:15。')
  if (a >= total.value || b > total.value)
    return fail(a >= total.value ? 'start' : 'end', `请选择 00:00 至 ${cueTime(total.value)} 之间的时间。`)
  if (a >= b) return fail('end', '结束时间要晚于开始时间。')
  if (show) {
    if (a !== start.value || b !== end.value) select(a, b, a)
    else sync()
  } else {
    error.value = undefined
    emit('invalid', false)
  }
  return true
}
// 部分桌面浏览器点按钮不会先让输入框失焦。收起或提交前再核对一次。
defineExpose({ commit: () => !drag.value && commit() })
function focusTime(event: FocusEvent) {
  stop()
  if (event.target instanceof HTMLInputElement) event.target.select()
}
const handles = computed(
  () =>
    [
      { id: 'start', label: '片段开始', value: start.value, min: 0, max: end.value - 1 },
      { id: 'end', label: '片段结束', value: end.value, min: start.value + 1, max: total.value },
      { id: 'pos', label: '播放位置', value: pos.value, min: start.value, max: end.value },
    ] as const,
)
function move(id: Handle, value: number) {
  if (id === 'pos') return seek(clamp(value, start.value, end.value))
  const t = Math.round(value)
  const a = id === 'start' ? clamp(t, 0, end.value - 1) : start.value
  const b = id === 'end' ? clamp(t, start.value + 1, total.value) : end.value
  select(a, b, id === 'start' ? a : b)
}
function keydown(event: KeyboardEvent, id: Handle) {
  if (event.isComposing) return
  const input = event.target instanceof HTMLInputElement ? event.target : null
  if (input && (event.key === 'Escape' || event.key === 'Enter')) {
    event.preventDefault()
    if (event.key === 'Escape') sync()
    if (commit()) input.blur()
    return
  }
  if (
    !(input ? ['ArrowUp', 'ArrowDown'] : ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']).includes(
      event.key,
    )
  )
    return
  event.preventDefault()
  stop()
  if (!commit()) return
  const step = (event.shiftKey ? 5 : 1) * (['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 1)
  const current = id === 'pos' ? pos.value : parse(typed.value[id])
  move(id, event.key === 'Home' ? 0 : event.key === 'End' ? total.value : current + step)
  input?.select()
}
function restore() {
  stop()
  select(0, total.value, 0)
}

interface Drag {
  id: number
  mode: Handle | 'move'
  x: number
  left: number
  width: number
  a: number
  b: number
  pos: number
  offset: number
  moved: boolean
}
const drag = shallowRef<Drag>()
const bubble = ref('')
const bubbleX = ref(0)
function down(event: PointerEvent) {
  if (drag.value || event.button !== 0 || !event.isPrimary || !band.value) return
  event.preventDefault()
  stop()
  // 按下时阻止了浏览器默认的失焦，先采用尚未离开输入框的值。
  if (!commit()) return
  const { left, width } = band.value.getBoundingClientRect()
  const t = ((event.clientX - left) * props.duration) / width
  const handle = handles.value.find(
    (h) => h.id === (event.target as Element).closest<HTMLElement>('[data-handle]')?.dataset.handle,
  )
  const a = parse(typed.value.start),
    b = parse(typed.value.end)
  const mode = handle?.id ?? (t < a ? 'start' : t > b ? 'end' : 'move')
  drag.value = {
    id: event.pointerId,
    mode,
    x: event.clientX,
    left,
    width,
    a,
    b,
    pos: pos.value,
    offset: handle ? Math.min(props.duration, handle.id === 'pos' ? pos.value : parse(typed.value[handle.id])) - t : 0,
    moved: false,
  }
  band.value.setPointerCapture(event.pointerId)
  if (!handle && mode !== 'move') pointer(event)
}
function pointer(event: PointerEvent) {
  const g = drag.value
  if (!g || event.pointerId !== g.id) return
  const px = clamp(event.clientX - g.left, 0, g.width)
  if (g.mode === 'move') {
    if (!g.moved && Math.abs(event.clientX - g.x) <= 3) return
    g.moved = true
    const delta = clamp(Math.round(((event.clientX - g.x) * props.duration) / g.width), -g.a, total.value - g.b)
    select(g.a + delta, g.b + delta, g.a + delta)
    bubble.value = cueTime(g.a + delta) + ' – ' + cueTime(g.b + delta)
  } else {
    const time = (px * props.duration) / g.width + g.offset
    move(g.mode, g.mode === 'end' && time >= props.duration - 0.001 ? total.value : time)
    bubble.value = cueTime(pos.value)
  }
  const half = g.mode === 'move' ? 54 : 29
  bubbleX.value = clamp(px, half, g.width - half)
}
function release(event: PointerEvent) {
  const g = drag.value
  if (!g || event.pointerId !== g.id) return
  pointer(event)
  if (g.mode === 'move' && !g.moved) seek(clamp(((event.clientX - g.left) * props.duration) / g.width, g.a, g.b))
  drag.value = undefined
  bubble.value = ''
}
function cancelDrag() {
  const g = drag.value
  if (!g) return
  drag.value = undefined
  bubble.value = ''
  select(g.a, g.b, g.pos)
  if (band.value?.hasPointerCapture(g.id)) band.value.releasePointerCapture(g.id)
}

watch(
  () => props.open && props.active,
  (visible, _, cleanup) => {
    if (!visible || !band.value) return
    const el = band.value
    const controller = new AbortController()
    const size = () => {
      width.value = el.clientWidth
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(size)
    size()
    observer?.observe(el)
    window.addEventListener('blur', cancelDrag)
    window.addEventListener('pointermove', pointer)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', cancelDrag)
    props.player.addEventListener('timeupdate', guardEnd)
    seek(clamp(pos.value, start.value, end.value))
    void preview(controller.signal)
    cleanup(() => {
      controller.abort()
      observer?.disconnect()
      window.removeEventListener('blur', cancelDrag)
      window.removeEventListener('pointermove', pointer)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', cancelDrag)
      props.player.removeEventListener('timeupdate', guardEnd)
      cancelDrag()
      stop()
    })
  },
  { flush: 'post' },
)
onBeforeUnmount(stop)
</script>

<template>
  <div v-show="open" class="range-editor" :class="{ audio: !video }" :inert="!active || undefined">
    <div class="track">
      <div
        ref="band"
        class="band"
        :class="{ tight: (width * (end - start)) / total < 24, moving: drag?.mode === 'move' }"
        :style="{ '--from': percent(start), '--to': percent(end) }"
        @pointerdown="down"
      >
        <div class="surface" aria-hidden="true">
          <template v-if="video">
            <div v-for="i in frameCount" :key="i" class="cell">
              <img v-if="frames[i - 1]" :src="frames[i - 1]" alt="" draggable="false" />
            </div>
          </template>
          <svg v-else-if="outline" :viewBox="outline.box" class="wave" preserveAspectRatio="none">
            <defs>
              <linearGradient :id="gradient">
                <stop :offset="percent(start)" class="quiet" />
                <stop :offset="percent(start)" class="loud" />
                <stop :offset="percent(end)" class="loud" />
                <stop :offset="percent(end)" class="quiet" />
              </linearGradient>
            </defs>
            <g :fill="'url(#' + gradient + ')'">
              <rect y="-18" height="36" width="100%" opacity=".43" />
              <polygon :points="outline.peaks" opacity=".63" />
              <polygon :points="outline.energy" opacity=".95" />
            </g>
          </svg>
          <span v-if="previewHint" class="preview-hint">{{ previewHint }}</span>
        </div>
        <div class="selection" />
        <div
          v-for="h in handles"
          :key="h.id"
          role="slider"
          tabindex="0"
          class="handle"
          :data-handle="h.id"
          :style="{ left: percent(h.value) }"
          :aria-label="h.label"
          :aria-valuenow="h.value"
          :aria-valuemin="h.min"
          :aria-valuemax="h.max"
          :aria-valuetext="cueTime(h.value)"
          @keydown="keydown($event, h.id)"
        >
          <span />
        </div>
        <span v-if="bubble" class="bubble" :style="{ left: bubbleX + 'px' }">{{ bubble }}</span>
      </div>
      <div class="ticks" aria-hidden="true">
        <span v-for="tick in ticks" :key="tick" :style="{ left: percent(tick) }">{{ formatDuration(tick) }}</span>
      </div>
    </div>
    <div class="controls">
      <div class="transport">
        <button
          v-press="'icon'"
          class="control"
          :aria-label="playing ? '暂停' : range ? '播放选中片段' : '播放'"
          @click="togglePlay"
        >
          <component :is="playing ? Pause : Play" :size="19" />
        </button>
        <strong>{{ cueTime(pos) }}</strong
        ><span class="slash">/</span>{{ cueTime(total) }}
        <button v-press="'icon'" class="control" :aria-label="muted ? '取消静音' : '静音'" @click="toggleMute">
          <component :is="muted ? VolumeMute : Volume" :size="19" />
        </button>
      </div>
      <div class="fields">
        <label v-for="field in fields" :key="field.id">
          {{ field.label }}
          <input
            v-model="typed[field.id]"
            :aria-label="field.label + '时间'"
            :aria-invalid="error?.id === field.id"
            autocomplete="off"
            spellcheck="false"
            @focus="focusTime"
            @input="commit(false)"
            @blur="commit()"
            @keydown.stop="keydown($event, field.id)"
          />
        </label>
      </div>
      <div class="stats">
        <span>{{ range ? '已选' : '全部' }} {{ spanLabel(end - start) }}</span>
        <button v-press class="link" :disabled="!range && !error" @click="restore">恢复全部</button>
      </div>
    </div>
    <p v-if="error || playbackHint" role="status">{{ error?.message || playbackHint }}</p>
  </div>
</template>

<style scoped>
.range-editor {
  --grip: var(--px-md);
  --edge: calc(var(--sp-1) / 2);
  --dark-ink: var(--fg-strong);
  --light-ink: var(--card);
  padding-block: calc(2 * var(--sp-2)) var(--sp-1);
  color: var(--muted);
  font-size: var(--fs-md);
  font-variant-numeric: tabular-nums;
}
@media (prefers-color-scheme: dark) {
  .range-editor {
    --dark-ink: var(--bg);
    --light-ink: var(--fg-strong);
  }
}
.track {
  padding-inline: calc(var(--grip) / 2);
  user-select: none;
  -webkit-user-select: none;
}
.band {
  height: calc(2 * var(--h-sm));
  position: relative;
  touch-action: none;
  cursor: crosshair;
  isolation: isolate;
}
.surface {
  position: absolute;
  inset: 0;
  overflow: hidden;
  display: flex;
  border-radius: var(--radius-chip);
  background: var(--card-muted);
  pointer-events: none;
}
.cell {
  flex: 1;
  min-width: 0;
}
.cell img,
.wave {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.quiet {
  stop-color: var(--faint);
}
.loud {
  stop-color: var(--accent);
}
.preview-hint {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: var(--card-muted);
  font-size: var(--fs-sm);
}
.surface::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    to right,
    var(--dark-ink) var(--from),
    transparent var(--from) var(--to),
    var(--dark-ink) var(--to)
  );
  opacity: 0.56;
}
.audio .surface::after {
  --dark-ink: var(--card-muted);
  opacity: 0.37;
}
.selection {
  position: absolute;
  inset: 0 calc(100% - var(--to)) 0 var(--from);
  border-block: var(--edge) solid var(--accent);
  cursor: grab;
}
.audio .selection {
  background: color-mix(in srgb, var(--accent) 7%, transparent);
}
.moving .selection {
  cursor: grabbing;
}
.handle {
  position: absolute;
  z-index: 2;
  top: 0;
  bottom: 0;
  width: var(--h-xs);
  transform: translateX(-50%);
  cursor: ew-resize;
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  touch-action: none;
}
.handle:focus-visible {
  outline: var(--edge) solid var(--accent);
  outline-offset: var(--edge);
}
.handle:not([data-handle='pos']) span {
  display: grid;
  place-items: center;
  width: var(--grip);
  height: 100%;
  background: var(--accent);
  box-shadow: var(--shadow-card);
}
.handle:not([data-handle='pos']) span::before {
  content: '';
  width: calc(var(--sp-1) * 0.75);
  height: var(--fs-xl);
  background: var(--on-primary);
  border-radius: var(--radius-pill);
}
[data-handle='start'] span {
  border-radius: var(--radius-sm) var(--sp-1) var(--sp-1) var(--radius-sm);
}
[data-handle='end'] span {
  border-radius: var(--sp-1) var(--radius-sm) var(--radius-sm) var(--sp-1);
}
.tight .handle {
  width: calc(2 * var(--sp-2));
}
.tight [data-handle='start'] {
  transform: translateX(-88%);
}
.tight [data-handle='end'] {
  transform: translateX(-12%);
}
.handle[data-handle='pos'] {
  z-index: 1;
  width: var(--fs-xl);
}
[data-handle='pos'] span {
  position: absolute;
  inset-block: calc(-1 * var(--sp-1));
  width: var(--edge);
  background: var(--light-ink);
  border-radius: var(--sp-1);
  box-shadow: 0 0 var(--edge) 1px color-mix(in srgb, var(--dark-ink) 32%, transparent);
}
.audio [data-handle='pos'] span {
  background: var(--fg-strong);
  box-shadow: 0 0 0 1px var(--card);
}
[data-handle='pos'] span::after {
  content: '';
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  width: var(--sp-2);
  height: var(--sp-2);
  border-radius: var(--sp-1);
  background: inherit;
}
.bubble {
  position: absolute;
  bottom: calc(100% + var(--sp-2));
  transform: translateX(-50%);
  pointer-events: none;
  padding: var(--sp-1) var(--sp-2);
  border-radius: var(--radius-sm);
  background: var(--primary);
  color: var(--on-primary);
  white-space: nowrap;
}
.ticks {
  position: relative;
  height: var(--sp-6);
  font-size: var(--fs-xs);
  color: var(--faint);
}
.ticks span {
  position: absolute;
  top: var(--sp-1);
  transform: translateX(-50%);
}
.ticks span:first-child {
  transform: none;
}
.ticks span:last-child {
  transform: translateX(-100%);
}
.controls,
.transport,
.fields,
.fields label,
.stats {
  display: flex;
  align-items: center;
  gap: calc(2 * var(--sp-2));
  white-space: nowrap;
}
.controls {
  flex-wrap: wrap;
  gap: var(--sp-4);
  justify-content: space-between;
  padding-top: var(--sp-1);
}
.transport {
  gap: calc(1.5 * var(--sp-1));
}
.control {
  display: grid;
  place-items: center;
  width: var(--h-dialog);
  height: var(--h-dialog);
  border-radius: var(--radius-sm);
  padding: 0;
  border: 0;
  color: var(--fg-strong);
  background: none;
}
.transport strong {
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
}
.slash {
  color: var(--faint);
}
.fields label {
  gap: var(--sp-2);
}
.fields input {
  width: calc(var(--h-md) + var(--h-dialog));
  height: var(--h-dialog);
  text-align: center;
  padding: 0;
  font: inherit;
  font-weight: var(--fw-label);
  font-size: var(--fs-action);
  color: var(--fg-strong);
  background: var(--card-muted);
  border: none;
  border-radius: var(--radius-sm);
  user-select: text;
}
.fields input[aria-invalid='true'] {
  box-shadow: 0 0 0 1px var(--err);
}
.stats .link {
  min-height: var(--h-dialog);
}
.range-editor p {
  margin: var(--sp-2) 0 0;
  color: var(--err);
}
</style>
