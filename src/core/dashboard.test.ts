import { describe, expect, it } from 'vitest'
import { defaultConfig } from './config'
import { parseUsage, type UsageRecord } from './cost'
import { collectionIndex, halfCalendar, portions, usageSummary, usageMonths } from './dashboard'
import { filterNotes, parseNoteList } from './library'

describe('设置页统计', () => {
  it('热力图回到同一批笔记。没有日期也计入分布，跨年不重复，不推测未标注类型', () => {
    const notes = parseNoteList({
      notes: ['2024-01-01', '2024-02-29', '2024-02-29', '2024-06-30', '2024-07-01', '2024-02-31', ''].map(
        (created, i) => ({
          path: String(i),
          created,
          title: String(i),
          domain: i ? '设计' : '其他',
          kind: i ? '图片' : '',
        }),
      ),
    }).notes
    const index = collectionIndex(notes)
    const half = halfCalendar('2024-01', index.days)
    expect(half.months.map((m) => m.count)).toEqual([1, 2, 0, 0, 0, 1])
    expect(half.total).toBe(4)
    expect(half.active).toBe(3)
    expect(half.days.length % 7).toBe(0)
    expect(halfCalendar('2024-07', index.days).total).toBe(1)
    expect(index.undated).toBe(2)
    for (const rows of [index.domains, index.types]) {
      expect(rows.reduce((n, r) => n + r.count, 0)).toBe(notes.length)
      for (const row of rows)
        expect(filterNotes(notes, { domain: null, tags: [], query: '', ...row.filter }).length).toBe(row.count)
    }
    expect(index.types.map((x) => x.name)).toEqual(['图片', '未标注'])
    expect(portions([1, 1, 1])).toEqual(['34%', '33%', '33%'])
    expect(portions([0, 0])).toEqual(['0%', '0%'])
    expect(portions([652, 1, 0])).toEqual(['>99%', '<1%', '0%'])
  })
  it('周日开头的半年补齐首末周，边界各一天', () => {
    const data = halfCalendar(
      '2023-01',
      new Map([
        ['2023-01-01', 1],
        ['2023-06-30', 2],
      ]),
    )
    expect(data.days[6]?.date).toBe('2023-01-01')
    expect(data.days.at(-3)?.date).toBe('2023-06-30')
    expect(data.total).toBe(3)
  })
  it('费用分月沿用北京时间，密钥复用不重复，0 元和缺价分开；补价不重算旧账', () => {
    const { services } = defaultConfig()
    services.text.apiKey = 'demo'
    const base: UsageRecord = {
      time: '2025-12-31T16:00:00Z',
      service: 'text',
      model: services.text.model,
      keyId: 'one',
      cost: null,
    }
    const usage: UsageRecord[] = [
      base,
      { ...base, cost: 0 },
      { ...base, service: 'vision', model: '旧模型', cost: 1.5 },
      { ...base, time: '2025-12-31T15:59:59Z', cost: 2 },
    ]
    const ids = { text: 'one', vision: 'one' }
    expect(usageMonths(usage, '2026-02')).toEqual(['2026-02', '2026-01', '2025-12'])
    const all = usageSummary(usage, '', services, ids)
    expect(all).toMatchObject({ calls: 4, known: 3.5, unknown: 1, missing: ['text'] })
    expect(usageSummary(usage, '2026-01', services, ids)).toMatchObject({ calls: 3, known: 1.5, unknown: 1 })
    expect(usageSummary(usage, '2025-12', services, ids)).toMatchObject({ calls: 1, known: 2, unknown: 0, missing: [] })
    expect(usageSummary(usage, '', services, { text: 'two' }).missing).toEqual([])
    services.text.price = { input: 0, output: 0 }
    expect(usageSummary(usage, '', services, ids)).toMatchObject({ known: 3.5, unknown: 1, missing: [] })
  })
  it('损坏的金额算未知，不把负数或字符串加到总额里', () => {
    const record = { time: '2026-01-01T08:00:00Z', service: 'text', model: 'a', keyId: 'example' }
    const rows = parseUsage([0, -1, '12', 0.01].map((cost) => JSON.stringify({ ...record, cost })).join('\n'))
    expect(usageSummary(rows, '', defaultConfig().services, {})).toMatchObject({ calls: 4, known: 0.01, unknown: 2 })
  })
  it('无效行和空白行不导致设置页崩溃', () => {
    const good = { time: '2025-12-31T16:00:00Z', service: 'text', model: 'a', keyId: 'one', cost: 0 }
    expect(
      parseUsage(['null', '{}', '', JSON.stringify({ ...good, time: '???' }), JSON.stringify(good)].join('\n')),
    ).toEqual([good])
  })
})
