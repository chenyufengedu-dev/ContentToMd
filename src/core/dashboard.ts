import { isDefaultAsr, SERVICE_KINDS, type Config, type ServiceKind } from './config'
import { billingMonth, hasPrice, type UsageRecord } from './cost'
import { UNKNOWN_KIND, validDay, type LibrarySelection, type CollectionFacts, type LibraryKind } from './library'

export interface DistributionRow {
  name: string
  count: number
  filter: LibrarySelection
}
function rows<K extends string>(counts: Map<K, number>, filter: (name: K) => LibrarySelection): DistributionRow[] {
  return Array.from(counts, ([name, count]) => ({ name, count, filter: filter(name) })).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'),
  )
}
function increment<K>(counts: Map<K, number>, key: K) {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

/** 收藏分布覆盖整个库。没有可靠日期的笔记不猜测收藏时间。 */
export function collectionIndex(notes: CollectionFacts['notes']) {
  const domains = new Map<string, number>(),
    types = new Map<LibraryKind, number>(),
    days = new Map<string, number>()
  let undated = 0
  for (const note of notes) {
    increment(domains, note.domain)
    increment(types, note.kind ?? UNKNOWN_KIND)
    if (validDay(note.created)) increment(days, note.created)
    else undated++
  }
  return {
    total: notes.length,
    undated,
    days,
    domains: rows(domains, (domain) => ({ domain })),
    types: rows(types, (kind) => ({ types: [kind] })),
  }
}

export const halfKey = (date: string) => date.slice(0, 4) + (date.slice(5, 7) < '07' ? '-01' : '-07')
export function halfOptions(current: string, days: Map<string, number>) {
  const keys = new Set([current])
  for (const date of days.keys()) keys.add(halfKey(date))
  // 即使中间半年没有笔记，也能用箭头连续翻页。非常久远的导入日期单独列出。
  const year = Number(current.slice(0, 4))
  for (let y = year; y >= year - 10; y--) {
    const first = String(y) + '-01'
    if (![...keys].some((k) => k <= first.slice(0, 4) + '-07')) break
    if (first <= current) keys.add(first)
    if (y < year) keys.add(String(y) + '-07')
  }
  return [...keys]
    .sort()
    .reverse()
    .map((value) => ({ value, label: value.slice(0, 4) + ' 年 ' + (value.endsWith('01') ? '1–6' : '7–12') + ' 月' }))
}

/** 一列为一周，按日历日期运算，避开本地夏令时。 */
export function halfCalendar(start: string, counts: ReadonlyMap<string, number>) {
  const d = new Date(start + '-01T00:00:00Z')
  const days: Array<{ date: string; count: number } | null> = Array((d.getUTCDay() + 6) % 7).fill(null)
  const months: Array<{ month: number; column: number; count: number }> = []
  let active = 0,
    total = 0
  for (let i = 0; i < 6; i++) {
    const month = d.getUTCMonth()
    const column = (i ? Math.round(days.length / 7) : 0) + 1
    let n = 0
    do {
      const date = d.toISOString().slice(0, 10)
      const count = counts.get(date) ?? 0
      if (count) active++
      n += count
      days.push({ date, count })
      d.setUTCDate(d.getUTCDate() + 1)
    } while (d.getUTCMonth() === month)
    total += n
    months.push({ month: month + 1, column, count: n })
  }
  while (days.length % 7) days.push(null)
  return { days, months, active, total }
}

/** 最大余数法分配取整误差。极小份额保留边界，避免把真实收藏标成 0%。 */
export function portions(values: number[]) {
  const total = values.reduce((a, b) => a + b, 0)
  if (!total) return values.map(() => '0%')
  const exact = values.map((v) => (v / total) * 100)
  const result = exact.map(Math.floor)
  const rest = 100 - result.reduce((a, b) => a + b, 0)
  const order = exact.map((v, i) => ({ i, fraction: v - result[i] })).sort((a, b) => b.fraction - a.fraction)
  for (const { i } of order.slice(0, rest)) result[i]++
  return result.map((n, i) => {
    if (!n && values[i]) return '<1%'
    if (n === 100 && values[i] < total) return '>99%'
    return n + '%'
  })
}

export function usageMonths(records: UsageRecord[], current: string) {
  return [...new Set([current, ...records.map((r) => billingMonth(new Date(r.time)))])].sort().reverse()
}

export type KeyIds = Partial<Record<ServiceKind, string>>
interface Total {
  calls: number
  known: number
  unknown: number
}
const empty = (): Total => ({ calls: 0, known: 0, unknown: 0 })
export function priceComplete(kind: ServiceKind, s: Config['services'][ServiceKind]) {
  return kind === 'asr' ? s.price?.perHour !== undefined || isDefaultAsr(s) : hasPrice(s.price)
}

/** 金额只认调用时的记录。当前模型和密钥都匹配时，才引导填写该服务的价格。 */
export function usageSummary(records: UsageRecord[], month: string, services: Config['services'], ids: KeyIds) {
  const total = empty()
  const groups = SERVICE_KINDS.map((kind) => ({ kind, ...empty(), models: new Map<string, Total>() }))
  const pending = new Set<ServiceKind>()
  for (const r of records) {
    if (month && billingMonth(new Date(r.time)) !== month) continue
    const group = groups.find((g) => g.kind === r.service)
    if (!group) continue
    const model = r.model.trim()
    const line = group.models.get(model) ?? empty()
    group.models.set(model, line)
    for (const sum of [total, group, line]) {
      sum.calls++
      if (r.cost === null) sum.unknown++
      else sum.known += r.cost
    }
    if (r.cost !== null) continue
    const s = services[r.service]
    if (
      model &&
      model === s.model.trim() &&
      s.apiKey.trim() &&
      ids[r.service] === r.keyId &&
      !priceComplete(r.service, s)
    )
      pending.add(r.service)
  }
  const missing = SERVICE_KINDS.filter((k) => pending.has(k))
  return { ...total, missing, groups: groups.filter((g) => g.calls) }
}
