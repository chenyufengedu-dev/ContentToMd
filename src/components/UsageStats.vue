<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { SERVICE_LABELS, SERVICE_KINDS, type Config, type ServiceKind } from '../core/config'
import { type UsageRecord } from '../core/cost'
import { usageMonths, usageSummary, portions, type KeyIds } from '../core/dashboard'
import { ChevronRight, Info } from './icons'
import InfoTip from './InfoTip.vue'
import SelectBox from './SelectBox.vue'
import { vPress } from './pressFeedback'

const props = defineProps<{
  records: UsageRecord[]
  services: Config['services']
  state: string
  current: string
  ids: KeyIds
  blocked: ServiceKind[]
}>()
const emit = defineEmits<{ price: [kind: ServiceKind] }>()
const period = ref('all')
const month = computed(() => (period.value === 'all' ? '' : period.value === 'month' ? props.current : period.value))
const months = computed(() =>
  usageMonths(props.records, props.current).map((value) => ({
    value,
    label: value.slice(0, 4) + ' 年 ' + Number(value.slice(5)) + ' 月',
  })),
)
const summary = computed(() => usageSummary(props.records, month.value, props.services, props.ids))
const countMode = computed(() => !!summary.value.unknown || !summary.value.calls)
const expanded = ref<ServiceKind>()
const active = ref<ServiceKind>()
const more = ref(false)
const missing = computed(() => summary.value.missing)
const models = computed(() =>
  missing.value.map((k) => {
    const name = props.services[k].model.trim()
    return SERVICE_KINDS.some((other) => other !== k && props.services[other].model.trim() === name)
      ? name + '（' + SERVICE_LABELS[k] + '）'
      : name
  }),
)
const pending = computed(() => missing.value.filter((k) => !props.blocked.includes(k)))
watch(period, () => {
  expanded.value = undefined
  active.value = undefined
  more.value = false
})
watch(
  () => missing.value.join(','),
  () => {
    more.value = false
  },
)
const format = (n: number) => n.toLocaleString('zh-CN')
const cash = (cost: number) => (cost > 0 && cost < 0.01 ? '不足 ¥0.01' : '¥' + cost.toFixed(2))
const rows = computed(() => {
  const values = summary.value.groups.map((g) => (countMode.value ? g.calls : g.known))
  const total = countMode.value ? summary.value.calls : summary.value.known
  const pct = portions(values)
  return summary.value.groups.map((g, i) => {
    const value = countMode.value ? format(g.calls) + ' 次' : cash(g.known)
    const name = SERVICE_LABELS[g.kind]
    const share = total ? pct[i] : ''
    return {
      ...g,
      value,
      name,
      share,
      amount: total ? (values[i] / total) * 100 : 0,
      color: 'var(--tone-' + SERVICE_KINDS.indexOf(g.kind) + ')',
      label: name + '，' + value + (share ? '，占 ' + share : '') + '，查看明细',
    }
  })
})
function toggle(k: ServiceKind) {
  expanded.value = expanded.value === k ? undefined : k
}
</script>
<template>
  <div class="fees">
    <p v-if="state" role="status">{{ state }}</p>
    <template v-else>
      <div class="heading">
        <div class="total" aria-live="polite">
          <strong v-if="countMode">{{ format(summary.calls) }}</strong>
          <strong v-else
            ><small>{{ summary.known > 0 && summary.known < 0.01 ? '不足 ' : '' }}¥</small
            >{{ summary.known > 0 && summary.known < 0.01 ? '0.01' : summary.known.toFixed(2) }}</strong
          >
          <span
            >{{ countMode ? '次调用' : '预估费用'
            }}<InfoTip
              interactive
              text="仅统计本机记录的调用，按北京时间归月。预估费用按调用时的单价计算，实际金额以服务商账单为准。"
          /></span>
        </div>
        <div class="scope" role="group" aria-label="费用范围">
          <button v-press class="period" :aria-pressed="period === 'month'" @click="period = 'month'">本月</button>
          <button v-press class="period" :aria-pressed="period === 'all'" @click="period = 'all'">累计</button>
          <SelectBox
            v-model="period"
            class="month"
            size="inline"
            :class="{ selected: period === month }"
            :options="months"
            placeholder="选择月份"
            accessible-label="指定月份"
          />
        </div>
      </div>
      <div v-if="countMode" class="notice" role="status">
        <Info :size="16" class="hint" aria-hidden="true" />
        <div>
          <template v-if="!summary.calls">{{ month ? '这个月还没有 AI 调用记录。' : '还没有 AI 调用记录。' }}</template>
          <template v-else-if="!missing.length"
            >有 {{ format(summary.unknown) }} 次历史调用未记录费用。新单价仅用于之后的调用。</template
          >
          <template
            v-else-if="
              missing.length === SERVICE_KINDS.length &&
              summary.unknown === summary.calls &&
              missing.every((k) => !services[k].price)
            "
            >填写模型单价后，即可查看 AI 预估费用。</template
          >
          <template v-else
            ><strong>{{ models.slice(0, 2).join('、') }}</strong
            >{{ models.length > 2 ? ' 等 ' + models.length + ' 个模型' : ''
            }}{{
              missing.some((k) => !!services[k].price) ? ' 的单价未填全' : ' 未填写单价'
            }}，无法估算总费用。</template
          >
          <button v-if="missing.length > 2" v-press class="link" :aria-expanded="more" @click="more = !more">
            {{ more ? '收起' : '查看全部' }}
          </button>
          <span v-if="missing.length && !pending.length">请先处理模型服务中未保存的更改。</span>
        </div>
        <button v-if="pending.length && !more" v-press class="link fill" data-fill @click="emit('price', pending[0])">
          去填写<ChevronRight :size="14" />
        </button>
        <div v-if="more" class="missing">
          <div v-for="k in missing" :key="k">
            <span>{{ services[k].model }}（{{ SERVICE_LABELS[k] }}）</span>
            <button
              v-if="pending.includes(k)"
              v-press
              class="link fill"
              :aria-label="'去填写 ' + services[k].model + ' 的' + SERVICE_LABELS[k] + '单价'"
              @click="emit('price', k)"
            >
              去填写<ChevronRight :size="14" />
            </button>
            <span v-else>有未保存的更改</span>
          </div>
        </div>
      </div>
      <div v-if="summary.calls && (summary.known || countMode)" class="bar">
        <template v-for="row in rows" :key="row.kind">
          <button
            v-if="row.amount"
            :style="{ flexGrow: row.amount, background: row.color }"
            :class="{ dim: active && active !== row.kind }"
            :title="row.label"
            :aria-label="row.label"
            :aria-expanded="expanded === row.kind"
            @click="toggle(row.kind)"
            @mouseenter="active = row.kind"
            @mouseleave="active = undefined"
            @focus="active = row.kind"
            @blur="active = undefined"
          />
        </template>
      </div>
      <template v-for="row in rows" :key="row.kind">
        <button
          v-press
          class="service-row"
          :class="{ active: active === row.kind }"
          :aria-expanded="expanded === row.kind"
          :aria-label="row.label"
          @click="toggle(row.kind)"
          @mouseenter="active = row.kind"
          @mouseleave="active = undefined"
          @focus="active = row.kind"
          @blur="active = undefined"
        >
          <i :style="{ background: row.color }" />{{ row.name }}<span class="share">{{ row.share }}</span
          ><span>{{ row.value }}</span
          ><ChevronRight class="chevron" :size="13" />
        </button>
        <div v-if="expanded === row.kind" class="detail">
          <div v-for="[name, item] in row.models" :key="name">
            <span
              >{{ name || '未记录模型名称' }}<small>{{ format(item.calls) }} 次调用</small></span
            >
            <span v-if="item.calls === item.unknown">{{
              missing.includes(row.kind) && name === services[row.kind].model.trim() ? '单价未填全' : '未记录费用'
            }}</span>
            <span v-else
              >{{ item.unknown ? '已估算 ' : '' }}{{ cash(item.known)
              }}<small v-if="item.unknown">另有 {{ item.unknown }} 次未记录费用</small></span
            >
          </div>
        </div>
      </template>
    </template>
  </div>
</template>
<style scoped>
.fees {
  min-height: calc(5 * var(--h-dialog));
}
.heading,
.scope,
.total,
.total span,
.fill,
.missing > div,
.detail > div {
  display: flex;
  align-items: center;
}
.heading,
.missing > div,
.detail > div {
  justify-content: space-between;
  gap: var(--sp-2);
}
.heading {
  flex-wrap: wrap;
}
.total {
  align-items: baseline;
  gap: var(--sp-2);
}
.total strong {
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
  font-size: var(--fs-2xl);
  line-height: 1.3;
}
.total small {
  font-weight: var(--fw-label);
  margin-right: var(--sp-1);
  font-size: var(--fs-xl);
}
.total span {
  gap: var(--sp-1);
}
.scope {
  margin-left: auto;
}
.period,
.month {
  color: var(--muted);
  position: relative;
  white-space: nowrap;
}
.period {
  border: 0;
  background: none;
  font-size: var(--fs-sm);
  height: var(--h-xs);
  padding: 0 var(--sp-2);
}
.period + .period:before,
.month:before {
  content: '';
  position: absolute;
  left: 0;
  top: var(--sp-2);
  height: var(--sp-4);
  width: 1px;
  background: var(--line);
}
.period[aria-pressed='true'],
.month.selected {
  color: var(--accent);
  font-weight: var(--fw-heading);
}
.notice {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: var(--sp-2);
  color: var(--fg);
  line-height: 1.65;
  align-items: start;
  margin: var(--sp-2) 0 var(--sp-4);
  overflow-wrap: anywhere;
  font-size: var(--fs-md);
}
.notice strong {
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
}
.notice .link {
  font-size: inherit;
  white-space: nowrap;
  padding-block: 0;
  font-weight: var(--fw-label);
  line-height: inherit;
}
.hint {
  color: var(--accent);
  margin-top: calc(var(--sp-1) * 0.7);
}
.missing {
  grid-column: 2/-1;
}
.missing > div {
  min-height: var(--h-dialog);
}
.bar {
  display: flex;
  height: calc(2.5 * var(--sp-1));
  gap: calc(0.75 * var(--sp-1));
  margin: var(--sp-4) 0;
}
.bar button {
  position: relative;
  flex-basis: 0;
  min-width: 1px;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: calc(0.625 * var(--sp-1));
  transition: opacity var(--ease);
}
.bar button:after {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--sp-1)) 0;
}
.bar .dim {
  opacity: 0.5;
}
.service-row {
  width: calc(100% + 2 * var(--sp-2));
  margin-inline: calc(-1 * var(--sp-2));
  padding: 0 var(--sp-2);
  height: var(--h-dialog);
  display: grid;
  grid-template-columns: var(--sp-2) minmax(0, 1fr) auto minmax(6em, auto) auto;
  align-items: center;
  gap: var(--sp-2);
  border: none;
  background: none;
  font-size: var(--fs-sm);
  font-weight: var(--fw-label);
  color: var(--fg);
  text-align: left;
}
.service-row.active {
  background: var(--hover);
}
.service-row i {
  width: var(--sp-2);
  height: var(--sp-2);
  border-radius: var(--radius-num);
}
.service-row span {
  text-align: right;
  white-space: nowrap;
}
.share,
.chevron {
  color: var(--muted);
  font-weight: 400;
}
.chevron {
  transform: rotate(90deg);
}
[aria-expanded='true'] .chevron {
  transform: rotate(270deg);
}
.detail {
  padding: var(--sp-1) var(--sp-5) var(--sp-2);
}
.detail > div {
  padding: var(--sp-1) 0;
  align-items: start;
  overflow-wrap: anywhere;
}
.detail span:last-child {
  text-align: right;
  flex-shrink: 0;
}
.detail small {
  display: block;
  font-size: var(--fs-sm);
  color: var(--faint);
}
@container (max-width:340px) {
  .notice {
    grid-template-columns: auto minmax(0, 1fr);
  }
  .notice > .fill {
    grid-column: 2;
    justify-self: start;
  }
}
</style>
