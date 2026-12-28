<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { Config, ServiceKind } from '../core/config'
import { notesRoot } from '../core/config'
import { type UsageRecord, billingMonth } from '../core/cost'
import { collectionIndex, halfCalendar, halfKey, halfOptions, type KeyIds } from '../core/dashboard'
import type { LibrarySelection } from '../core/library'
import { today } from '../core/note'
import { collectionFacts } from '../shell/tauri'
import { ChevronRight } from './icons'
import SettingCard from './SettingCard.vue'
import SelectBox from './SelectBox.vue'
import DistributionChart from './DistributionChart.vue'
import UsageStats from './UsageStats.vue'
import { vPress } from './pressFeedback'

const props = defineProps<{
  config: Config
  open: string | null
  closing: string | null
  usage: UsageRecord[]
  usageState: string
  ids: KeyIds
  blocked: ServiceKind[]
}>()
const emit = defineEmits<{
  activate: [id: string, fromTitle?: boolean]
  browse: [selection: { root: string; filter: LibrarySelection }]
  price: [kind: ServiceKind]
}>()
const location = computed(() => (props.config.vaultPath ? notesRoot(props.config) : ''))
const index = shallowRef(collectionIndex([]))
const message = ref('')
const failed = ref(0)
const day = ref(today())
const month = ref(billingMonth(new Date()))
const selected = ref('')
const current = computed(() => halfKey(day.value))
const periods = computed(() => halfOptions(current.value, index.value.days))
const period = computed({
  get: () => (periods.value.some((o) => o.value === selected.value) ? selected.value : current.value),
  set: (v) => {
    selected.value = v
    focusDate.value = ''
  },
})
const position = computed(() => periods.value.findIndex((o) => o.value === period.value))
const half = computed(() => halfCalendar(period.value, index.value.days))
const fees = ref(false)
const heatOpen = computed(() => props.open === 'heat')
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const focusDate = ref('')
const tabbable = computed(
  () =>
    half.value.days.find((d) => d?.date === focusDate.value)?.date ??
    half.value.days.find((d) => d && d.date <= day.value)?.date,
)
function useCalendar(e: KeyboardEvent) {
  if (!(e.target instanceof HTMLButtonElement)) return
  const buttons = Array.from(e.target.parentElement?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
  const i = buttons.indexOf(e.target)
  const moves: Record<string, number> = {
    ArrowDown: i + 1,
    ArrowUp: i - 1,
    ArrowRight: i + 7,
    ArrowLeft: i - 7,
    Home: 0,
    End: buttons.length - 1,
  }
  if (Object.hasOwn(moves, e.key)) {
    e.preventDefault()
    buttons[moves[e.key]]?.focus()
  }
}
function browse(filter: LibrarySelection) {
  if (location.value && !message.value) emit('browse', { root: location.value, filter })
}
let request = 0
async function load(reset = false) {
  const id = ++request
  const root = location.value
  if (reset) {
    index.value = collectionIndex([])
    failed.value = 0
    selected.value = ''
    focusDate.value = ''
    message.value = root ? '正在读取收藏…' : '请先设置收藏库。'
  }
  if (!root) return
  try {
    const result = await collectionFacts(root)
    if (id !== request || root !== location.value) return
    index.value = collectionIndex(result.notes)
    failed.value = result.failed
    message.value = ''
  } catch {
    if (id === request) message.value = '无法读取收藏库，请检查保存位置。'
  }
}
let timer: number | undefined
function refresh() {
  day.value = today()
  month.value = billingMonth(new Date())
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void load(), 200)
}
watch(
  location,
  () => {
    window.clearTimeout(timer)
    void load(true)
  },
  { immediate: true },
)
watch(() => props.config.domains.map((d) => d.name).join('\n'), refresh)
onBeforeUnmount(() => {
  request++
  window.clearTimeout(timer)
})
defineExpose({ refresh })
</script>
<template>
  <SettingCard
    id="heat"
    title="收藏热力图"
    desc="颜色越深，当天收藏越多。"
    hint="点击日期可查看当天的笔记。"
    :open="heatOpen"
    :closing="closing === 'heat'"
    @activate="emit('activate', 'heat', $event)"
  >
    <template #tools>
      <div class="half-nav">
        <button
          v-press
          class="arrow"
          aria-label="前半年"
          :disabled="position >= periods.length - 1"
          @click="period = periods[position + 1].value"
        >
          <ChevronRight :size="14" />
        </button>
        <SelectBox v-model="period" :options="periods" accessible-label="收藏时段" size="sm" />
        <button
          v-press
          class="arrow"
          aria-label="后半年"
          :disabled="position <= 0"
          @click="period = periods[position - 1].value"
        >
          <ChevronRight :size="14" />
        </button>
      </div>
    </template>
    <p v-if="message" class="placeholder" role="status">{{ message }}</p>
    <div v-else class="calendar" :class="{ wide: heatOpen }">
      <div
        class="grid"
        :style="{ '--weeks': half.days.length / 7 }"
        role="group"
        aria-label="每日收藏数量"
        @keydown="useCalendar"
      >
        <template v-for="m in half.months" :key="m.month">
          <span :style="{ gridColumn: m.column + 1 + ' / span 3', gridRow: 1 }">{{ m.month }} 月</span>
          <span v-if="heatOpen" :style="{ gridColumn: m.column + 1 + ' / span 3', gridRow: 9 }" :title="m.count + ' 条'"
            >{{ m.count }} 条</span
          >
        </template>
        <span v-for="i in [0, 2, 4, 6]" :key="'w' + i" :style="{ gridColumn: 1, gridRow: i + 2 }"
          >周{{ weekdays[i] }}</span
        >
        <template v-for="(d, i) in half.days" :key="i">
          <button
            v-if="d"
            type="button"
            class="day"
            :class="'q' + Math.min(d.count, 4)"
            :disabled="d.date > day && !d.count"
            :style="{ gridColumn: 2 + Math.floor(i / 7), gridRow: 2 + (i % 7) }"
            :tabindex="d.date === tabbable ? 0 : -1"
            :title="d.date + ' 周' + weekdays[i % 7] + '，' + d.count + ' 条收藏'"
            :aria-label="d.date + '，' + d.count + ' 条收藏'"
            @focus="focusDate = d.date"
            @click="browse({ range: { start: d.date, end: d.date } })"
          />
          <i v-else class="edge" :style="{ gridColumn: 2 + Math.floor(i / 7), gridRow: 2 + (i % 7) }" />
        </template>
      </div>
      <div class="foot">
        <span aria-live="polite">共 {{ half.total }} 条&emsp;{{ half.active }} 天有收藏</span>
        <span class="scale" aria-label="从浅到深为 0、1、2、3、4 条及以上"
          >少<i v-for="n in 5" :key="n" :class="'q' + (n - 1)" />多</span
        >
      </div>
      <div v-if="index.undated || failed" class="omitted">
        <span v-if="index.undated">{{ index.undated }} 条笔记缺少有效日期，仅计入收藏分布。</span>
        <span v-if="failed">{{ failed }} 项无法读取，未计入统计。</span>
      </div>
    </div>
  </SettingCard>
  <SettingCard
    id="stats"
    title="数据统计"
    :desc="fees ? '按服务查看调用次数和费用。' : '查看全部收藏的分布。'"
    :hint="fees ? '点击服务可查看模型明细。' : '点击分类可查看对应的笔记。'"
    :open="open === 'stats'"
    :closing="closing === 'stats'"
    @activate="emit('activate', 'stats', $event)"
  >
    <template #tools>
      <div class="tabs" role="group" aria-label="统计内容">
        <button v-press :aria-pressed="!fees" @click="fees = false">收藏分布</button>
        <button v-press data-fees :aria-pressed="fees" @click="fees = true">AI 费用</button>
      </div>
    </template>
    <div class="stats" :class="{ wide: open === 'stats' }">
      <p v-if="message && !fees" class="placeholder">{{ message }}</p>
      <DistributionChart
        v-if="!message"
        v-show="!fees"
        :domains="index.domains"
        :types="index.types"
        :total="index.total"
        @browse="browse"
      />
      <UsageStats
        v-show="fees"
        :records="usage"
        :state="usageState"
        :ids="ids"
        :services="config.services"
        :blocked="blocked"
        :current="month"
        @price="emit('price', $event)"
      />
    </div>
  </SettingCard>
</template>
<style scoped>
.half-nav,
.tabs,
.foot,
.scale {
  display: flex;
  align-items: center;
}
.half-nav {
  gap: var(--sp-1);
}
.half-nav .select {
  width: calc(5 * var(--h-xs));
}
.arrow {
  display: grid;
  place-items: center;
  color: var(--muted);
  background: none;
  border: 0;
  padding: 0;
  width: var(--sp-6);
  height: var(--h-xs);
}
.arrow:first-child svg {
  transform: rotate(180deg);
}
.arrow:hover:enabled {
  background: var(--hover);
}
.calendar,
.stats {
  font-size: var(--fs-sm);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.calendar {
  max-width: calc(16 * var(--h-xs));
  margin: auto;
  container-type: inline-size;
}
.calendar.wide {
  max-width: calc(17 * var(--h-md));
}
.grid {
  display: grid;
  grid-template-columns: var(--h-xs) repeat(var(--weeks), minmax(0, 1fr));
  column-gap: min(0.8cqw, var(--sp-1));
  row-gap: calc(0.75 * var(--sp-1));
  align-items: center;
}
.grid span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.25;
}
.day,
.scale i,
.edge {
  border-radius: calc(var(--sp-1) * 0.62);
  background: var(--level, var(--line));
  aspect-ratio: 1;
}
.day {
  height: auto;
  width: 100%;
  padding: 0;
  border: none;
  min-width: 0;
  position: relative;
}
.day:enabled:hover,
.day:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
  z-index: 1;
}
.day:disabled,
.edge {
  opacity: 0.45;
}
.q1 {
  --level: color-mix(in srgb, var(--accent) 28%, var(--line));
}
.q2 {
  --level: color-mix(in srgb, var(--accent) 50%, var(--line));
}
.q3 {
  --level: color-mix(in srgb, var(--accent) 74%, var(--line));
}
.q4 {
  --level: var(--accent);
}
.foot {
  margin-top: var(--sp-2);
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--sp-1);
}
.wide .foot {
  border-top: 1px solid var(--line);
  padding-top: var(--sp-2);
}
.scale {
  gap: var(--sp-1);
}
.scale i {
  width: var(--sp-2);
}
.omitted {
  margin-top: var(--sp-2);
}
.tabs {
  background: var(--hover);
  border-radius: var(--radius-pill);
  padding: calc(0.75 * var(--sp-1));
  width: fit-content;
}
.tabs button {
  height: var(--h-xs);
  width: calc(3 * var(--h-xs));
  border: 0;
  border-radius: var(--radius-pill);
  padding: 0;
  background: none;
  color: var(--muted);
  font-size: var(--fs-md);
}
.tabs button[aria-pressed='true'] {
  background: var(--card);
  color: var(--fg-strong);
  box-shadow: var(--shadow-card);
  font-weight: var(--fw-heading);
}
.placeholder {
  font-size: var(--fs-sm);
  color: var(--muted);
}
.stats {
  container-type: inline-size;
  --tone-0: var(--accent);
  --tone-1: var(--chart-blue);
  --tone-2: var(--chart-mint);
  --tone-3: var(--chart-sand);
  --tone-4: var(--chart-gray);
  --tone-5: var(--tag);
}
</style>
