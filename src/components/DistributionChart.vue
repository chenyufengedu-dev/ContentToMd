<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { portions, type DistributionRow } from '../core/dashboard'
import type { LibrarySelection } from '../core/library'
import { vPress } from './pressFeedback'
const props = defineProps<{ domains: DistributionRow[]; types: DistributionRow[]; total: number }>()
const emit = defineEmits<{ browse: [value: LibrarySelection] }>()
const byType = ref(false)
const all = ref(false)
const active = ref(-1)
const rows = computed(() => (byType.value ? props.types : props.domains))
watch(rows, () => {
  active.value = -1
})
watch(byType, () => {
  all.value = false
})
// 圆环在 170 × 170 的坐标内绘制，窄扇区缩小圆角，单一分类首尾相连。
const at = (r: number, t: number) => [r * Math.sin(t), -r * Math.cos(t)].map((v) => v.toFixed(3)).join(' ')
function wedge(a: number, b: number) {
  if (b - a >= Math.PI * 2 - 0.00001)
    return 'M0 -80A80 80 0 1 1 0 80A80 80 0 1 1 0 -80ZM0 -58A58 58 0 1 0 0 58A58 58 0 1 0 0 -58Z'
  const gap = Math.min(0.019, (b - a) * 0.08)
  a += gap
  b -= gap
  const c = Math.min(5.2, (b - a) * 22)
  const outer = Math.asin(c / (80 - c)),
    inner = Math.asin(c / (58 + c))
  const top = Math.sqrt(80 * (80 - 2 * c)),
    bottom = Math.sqrt(58 * (58 + 2 * c))
  const fillet = ' A' + c + ' ' + c + ' 0 0 1 '
  return (
    'M' +
    at(80, a + outer) +
    ' A80 80 0 ' +
    Number(b - a - 2 * outer > Math.PI) +
    ' 1 ' +
    at(80, b - outer) +
    fillet +
    at(top, b) +
    ' L' +
    at(bottom, b) +
    fillet +
    at(58, b - inner) +
    ' A58 58 0 ' +
    Number(b - a - 2 * inner > Math.PI) +
    ' 0 ' +
    at(58, a + inner) +
    fillet +
    at(bottom, a) +
    ' L' +
    at(top, a) +
    fillet +
    at(80, a + outer) +
    ' Z'
  )
}

const slices = computed(() => {
  const pct = portions(rows.value.map((r) => r.count))
  let angle = 0
  return rows.value.map((r, i) => {
    const start = angle
    angle += (2 * Math.PI * r.count) / props.total
    return { ...r, pct: pct[i], color: 'var(--tone-' + (i % 6) + ')', path: wedge(start, angle) }
  })
})
const target = computed(() => slices.value[active.value])
function browse(row: DistributionRow) {
  active.value = -1
  emit('browse', row.filter)
}
</script>
<template>
  <div class="distribution">
    <div class="ring">
      <svg viewBox="-85 -85 170 170" aria-hidden="true" :class="{ examining: target }">
        <path v-if="!total" :d="wedge(0, 2 * Math.PI)" fill="var(--line)" />
        <path
          v-for="(slice, i) in slices"
          :key="slice.name"
          :d="slice.path"
          :fill="slice.color"
          :class="{ active: active === i }"
          @mouseenter="active = i"
          @mouseleave="active = -1"
          @click.stop="browse(slice)"
        />
      </svg>
      <div class="center">
        <strong :class="{ large: (target?.count ?? total) > 9999 }">{{ target?.count ?? total }}</strong>
        <span>{{ target?.name ?? '全部收藏' }}</span>
      </div>
    </div>
    <div class="legend">
      <div class="group" role="group" aria-label="分布方式">
        <button v-press :aria-pressed="!byType" @click="byType = false">领域</button>
        <button v-press :aria-pressed="byType" @click="byType = true">素材类型</button>
      </div>
      <p v-if="!total">还没有收藏。</p>
      <button
        v-for="(row, i) in all ? slices : slices.slice(0, 5)"
        :key="row.name"
        v-press
        class="row"
        :class="{ active: active === i }"
        :aria-label="row.name + '，' + row.count + ' 条，占 ' + row.pct + '，查看笔记'"
        @mouseenter="active = i"
        @mouseleave="active = -1"
        @focus="active = i"
        @blur="active = -1"
        @click="browse(row)"
      >
        <i :style="{ background: row.color }" /><span :title="row.name">{{ row.name }}</span
        ><span>{{ row.count }}</span
        ><span class="pct">{{ row.pct }}</span>
      </button>
      <button v-if="slices.length > 5" v-press class="link more" :aria-expanded="all" @click="all = !all">
        {{ all ? '收起' : '查看全部 ' + slices.length + ' 项' }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.distribution {
  display: grid;
  grid-template-columns: 37% minmax(0, 1fr);
  gap: 4%;
  align-items: center;
  min-height: calc(5 * var(--h-dialog));
}
.wide .distribution {
  grid-template-columns: minmax(calc(5 * var(--h-xs)), 23%) minmax(0, 1fr);
  gap: 7%;
}
.ring {
  position: relative;
  width: min(100%, calc(4 * var(--h-md) - var(--sp-2)));
  margin: auto;
  aspect-ratio: 1;
}
.wide .ring {
  width: min(100%, calc(5 * var(--h-dialog) - var(--sp-1)));
}
svg {
  display: block;
  width: 100%;
}
path {
  transform-origin: center;
  cursor: pointer;
  transition:
    opacity var(--ease),
    transform var(--ease);
}
.examining path:not(.active) {
  opacity: 0.55;
}
path.active {
  transform: scale(1.045);
}
.center {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  pointer-events: none;
}
.center strong {
  font-weight: var(--fw-heading);
  font-size: var(--fs-2xl);
  color: var(--fg-strong);
  line-height: 1.25;
}
.center strong.large {
  font-size: var(--fs-xl);
}
.center span {
  max-width: 6em;
  font-size: var(--fs-xs);
}
.center span,
.row span:first-of-type {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group {
  display: flex;
  margin-left: calc(-1 * var(--sp-2));
}
.group button,
.row {
  height: var(--h-xs);
  background: transparent;
  font-size: var(--fs-sm);
  padding: 0 var(--sp-2);
  border: none;
  border-radius: var(--radius-sm);
  color: inherit;
}
.group button + button {
  position: relative;
}
.group button + button:before {
  content: '';
  position: absolute;
  inset: var(--sp-2) auto var(--sp-2) 0;
  width: 1px;
  background: var(--line);
}
.group button[aria-pressed='true'] {
  color: var(--accent);
  font-weight: var(--fw-heading);
}
.row {
  display: grid;
  grid-template-columns: var(--sp-2) minmax(0, 1fr) auto minmax(3em, auto);
  gap: var(--sp-2);
  width: calc(100% + 2 * var(--sp-2));
  margin: 0 calc(-1 * var(--sp-2));
  color: var(--fg);
  text-align: left;
  align-items: center;
  font-weight: var(--fw-label);
}
.row i {
  width: var(--sp-2);
  height: var(--sp-2);
  border-radius: var(--radius-num);
}
.row.active {
  background: var(--hover);
}
.pct {
  text-align: right;
  color: var(--muted);
  font-weight: 400;
}
.more {
  font-size: var(--fs-sm);
}
@container (max-width:340px) {
  .distribution,
  .wide .distribution {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
  }
}
</style>
