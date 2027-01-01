// 收藏库页（F21）：外壳读出的笔记列表 → 按领域、标签筛选，搜索，排序，计数；卡片上显示的文字
import { z } from 'zod'
import { Lexer, type Token } from 'marked'
import { libraryBody, noteTitle, parseNoteBody, NOTE_MODES, SOURCE_TYPES, type SourceType } from './note'
import { splitSentences } from './sourceMatch'

const NoteSchema = z.object({
  path: z.string(), // 相对存放文件夹：领域/文件名.md
  version: z.string().optional(),
  title: z.string(),
  appNote: z.boolean().optional(),
  author: z.string().optional().catch(undefined),
  platform: z.string().optional().catch(undefined),
  source: z.string().optional().catch(undefined),
  transcript: z.string().optional().catch(undefined),
  kind: z.enum(SOURCE_TYPES).optional().catch(undefined),
  mode: z.enum(NOTE_MODES).optional().catch(undefined),
  domain: z.string(),
  created: z.string().catch(''),
  collectedAt: z.string().optional(),
  tags: z.array(z.string()).catch([]),
  keywords: z.array(z.string()).catch([]),
  collectionThought: z.string().optional(),
  cover: z.string().catch(''), // 相对存放文件夹：附件/年-月/图.png；没有图片时为空
  body: z.string().catch(''),
})
const NoteListSchema = z.object({
  notes: z.array(NoteSchema),
  failed: z.array(z.string()).catch([]),
  order: z.array(z.int().nonnegative().nullable()).optional(),
})

export type LibraryNote = z.infer<typeof NoteSchema>
export type NoteList = Pick<z.infer<typeof NoteListSchema>, 'notes' | 'failed'>

/** 外壳 list_notes 的结果 */
export function parseNoteList(raw: unknown, previous: LibraryNote[] = []): NoteList {
  const { notes, failed, order } = NoteListSchema.parse(raw)
  for (const note of notes)
    if (note.appNote) note.title = noteTitle(note.title, note.path.split('/').at(-1)!.replace(/\.md$/i, ''))
  if (!order) return { notes, failed }
  // 以本轮实际读到的目录为准，避免把已移走或不可读的旧条目合并回来。
  let next = 0
  const merged = order.map((index) => {
    const note = index === null ? notes[next++] : previous[index]
    if (!note) throw new Error('收藏库刷新结果不完整')
    return note
  })
  if (next !== notes.length) throw new Error('收藏库刷新结果不完整')
  return { notes: merged, failed }
}

/** 离开时仅借用已有对象，按字符总量和条目数限制占用。长文装不下时仍可保留后续短笔记。 */
export function reusableNotes(notes: LibraryNote[]) {
  let remaining = 8 * 1024 * 1024
  const kept: LibraryNote[] = []
  for (const n of notes) {
    if (!n.version) continue
    let size = 0
    for (const field of Object.values(n)) {
      if (typeof field === 'string') size += field.length
      else if (Array.isArray(field)) for (const value of field) size += value.length + 1
    }
    if (size > remaining) continue
    remaining -= size
    kept.push(n)
    if (kept.length === 8192) break
  }
  return kept
}

export const CollectionFactsSchema = z.object({
  notes: z.array(NoteSchema.pick({ domain: true, created: true, kind: true })),
  failed: z.number().int().nonnegative(),
})
export type CollectionFacts = z.infer<typeof CollectionFactsSchema>
export const UNKNOWN_KIND = '未标注'
export type LibraryKind = SourceType | typeof UNKNOWN_KIND
export type LibrarySelection = { domain: string } | { types: LibraryKind[] } | { range: LibraryRange }
export interface LibraryRange {
  start: string
  end: string
}
export type LibraryPeriod = 'all' | 'today' | 'week' | 'month' | LibraryRange

/** 收藏日期与卡片一致。用本地今天的年月日做日历运算，跨夏令时也包含首尾两天。 */
export function calendarRange(period: LibraryPeriod, day: string): LibraryRange | undefined {
  if (period === 'all') return
  if (typeof period === 'object') return period
  const start = new Date(day)
  start.setUTCDate(start.getUTCDate() - { today: 0, week: 6, month: 29 }[period])
  return { start: start.toISOString().slice(0, 10), end: day }
}
const calendarDate = z.iso.date()
export const validDay = (s: string) => calendarDate.safeParse(s).success

export interface LibraryFilter {
  /** null 是“全部” */
  domain: string | null
  /** 要同时带有这些标签 */
  tags: string[]
  range?: LibraryRange
  types?: LibraryKind[]
  localOnly?: boolean
  query: string
}

export const queryWords = (query: string) =>
  [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length)
export function searchPattern(query: string) {
  const words = queryWords(query)
  if (!words.length) return null
  return new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')
}

export type SearchArea =
  | '正文'
  | '摘要'
  | '图片文字'
  | '原文'
  | '转写稿'
  | '收藏时的想法'
  | '关键词'
  | '标签'
  | '作者'
  | '平台'
  | '来源'
  | '标题'
  | '领域'
  | '收藏日期'
export interface SearchHit {
  area: SearchArea
  text: string
  /** 沿用保存时的顺序，从 1 开始，缺图时也不重新编号。 */
  image?: number
}
export interface SearchTarget extends SearchHit {
  query: string
}

/** 只读明确指向附件目录的文字，不遍历附件。 */
export function originalPath(n: LibraryNote): string {
  if (!n.transcript || !/\.txt$/i.test(n.transcript)) return ''
  const path = resolveAttachment(n.path, n.transcript)
  return path.startsWith('附件/') && !path.split('/').includes('..') ? path : ''
}

function* attributes(n: LibraryNote): Generator<SearchHit> {
  if (n.collectionThought) yield { area: '收藏时的想法', text: n.collectionThought }
  for (const text of n.keywords) yield { area: '关键词', text }
  for (const text of n.tags) yield { area: '标签', text }
  if (n.author) yield { area: '作者', text: n.author }
  if (n.platform) yield { area: '平台', text: n.platform }
  if (n.source) yield { area: '来源', text: n.source }
  yield { area: '领域', text: n.domain }
  yield { area: '收藏日期', text: n.created }
}

export function originalArea(kind?: string) {
  return kind === '视频' || kind === '音频' ? '转写稿' : '原文'
}

function* searchableParts(n: LibraryNote, original: string, query: string): Generator<SearchHit> {
  const parsed = parseNoteBody(n.body, n.kind, n.mode)
  if (parsed.summary && n.mode !== '提取内容') yield { area: '摘要', text: parsed.summary }
  const extraction = n.mode === '提取内容' && n.kind === '图片'
  let image = extraction && parsed.images.length === 1 ? 1 : undefined
  for (const text of readableLines(parsed.body)) {
    if (extraction && parsed.images.length > 1) {
      const heading = /^第 (\d+) 张$/.exec(text)
      if (heading) {
        const index = Number(heading[1])
        image = index > 0 && index <= parsed.images.length ? index : undefined
      }
    }
    yield { area: extraction ? '图片文字' : '正文', text, image }
  }
  for (const [i, pic] of parsed.images.entries()) {
    if (pic.caption) yield { area: '图片文字', text: pic.caption, image: i + 1 }
  }
  if (original) {
    const area = originalArea(n.kind)
    for (const { text } of splitSentences(original)) yield { area, text }
    // 含句末标点的连续词可能横跨两句，此时按原文所在行寻找摘录。
    if (/[。！？!?]/.test(query)) for (const text of original.split('\n')) yield { area, text }
  }
  yield* attributes(n)
}

/** 只给当前显示的卡片找落点，保留最先匹配全部词的段落。 */
export function searchHit(n: LibraryNote, query: string, original = ''): SearchHit | undefined {
  const words = queryWords(query)
  let best: SearchHit | undefined
  let score = 0
  for (const item of searchableParts(n, original, query)) {
    const lower = item.text.toLowerCase()
    const count = words.filter((w) => lower.includes(w)).length
    if (count > score) {
      best = item
      score = count
      if (count === words.length) break
    }
  }
  return best
}

/** 筛选和搜索后的笔记：标题里有全部搜索词的在前，其余按收藏日期从新到旧（同一天按路径，顺序稳定，卡片序号不乱跳） */
export function filterNotes(
  notes: LibraryNote[],
  f: LibraryFilter,
  originals?: ReadonlyMap<string, string>,
): LibraryNote[] {
  const words = queryWords(f.query)
  const inTitle = new Set<LibraryNote>()
  return notes
    .filter((n) => {
      if (f.localOnly && n.mode !== '本地收藏') return false
      if (f.domain !== null && n.domain !== f.domain) return false
      if (f.types?.length && !f.types.includes(n.kind ?? UNKNOWN_KIND)) return false
      if (f.range && (n.created < f.range.start || n.created > f.range.end || !validDay(n.created))) return false
      if (!f.tags.every((t) => n.tags.includes(t))) return false
      if (!words.length) return true
      const title = n.title.toLowerCase()
      if (words.every((w) => title.includes(w))) {
        inTitle.add(n)
        return true
      }
      // 分字段查找，避免每次输入都把每篇笔记的全文再拼成一个长字符串。
      const body = libraryBody(n.body).toLowerCase()
      const original = originals?.get(n.path)?.toLowerCase()
      const missing = words.filter((word) => {
        if (title.includes(word) || body.includes(word) || original?.includes(word)) return false
        for (const { text } of attributes(n)) if (text.toLowerCase().includes(word)) return false
        return true
      })
      return !missing.length || matchesFormatted(n.body, body, missing)
    })
    .sort(
      (a, b) =>
        Number(inTitle.has(b)) - Number(inTitle.has(a)) ||
        b.created.localeCompare(a.created) ||
        (b.collectedAt ?? '').localeCompare(a.collectedAt ?? '') ||
        a.path.localeCompare(b.path),
    )
}

/** 同一收藏库再次进入时的首屏。展示用的短摘录不参与搜索。 */
export interface LibraryPreview {
  root: string
  notes: LibraryNote[]
  /** 仅供下一次文件核对，核对前不参与搜索和筛选。 */
  cached?: LibraryNote[]
  total: number
  domains: Count[]
  tags: Count[]
}

export interface Count {
  name: string
  count: number
}

/** 左边领域列表：设置里的领域按设置的顺序（没有笔记也列出），设置里没有的文件夹排在后面 */
export function domainCounts(notes: LibraryNote[], domains: string[]): Count[] {
  const count = new Map<string, number>(domains.map((d) => [d, 0]))
  for (const n of notes) count.set(n.domain, (count.get(n.domain) ?? 0) + 1)
  return [...count].map(([name, c]) => ({ name, count: c }))
}

/** 标签按用的次数从多到少，一样多的按名字 */
export function tagCounts(notes: LibraryNote[]): Count[] {
  const count = new Map<string, number>()
  for (const n of notes) for (const t of n.tags) count.set(t, (count.get(t) ?? 0) + 1)
  return [...count]
    .map(([name, c]) => ({ name, count: c }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

/** 由 Markdown 解析器处理嵌套强调、转义和带括号的链接。代码里的符号不再参与后续替换。 */
function inlineText(tokens: Token[], kept: string[]): string {
  let text = ''
  for (const token of tokens) {
    if (token.type === 'image') continue
    if (token.type === 'codespan' || token.type === 'escape') {
      kept.push(token.text)
      text += '\0' + (kept.length - 1) + '\0'
    } else text += 'tokens' in token && token.tokens ? inlineText(token.tokens, kept) : token.raw
  }
  return text
}

/** 一行正文去掉 Markdown 和 Obsidian 的写法，只留读得懂的文字。 */
function plainLine(raw: string): string {
  if (/^\s*>\s*\[!|^[\s>]*\|?\s*:?-{2,}:?\s*\|[\s|:-]*$|^[\s>]*\$\$\s*$/.test(raw)) return ''
  const kept: string[] = []
  const text = /[*_[~`\\]/.test(raw) ? inlineText(Lexer.lexInline(raw), kept) : raw
  return (
    text
      .replace(/!\[\[[^\]]*\]\]|<img\b[^>]*>/gi, '')
      .replace(/\[\[(?:[^\]|]*\|)?([^\]|]+)\]\]/g, '$1')
      // 公式只去掉两边的 $。和笔记页一样，“$5 和 $10”这类价格不算公式
      .replace(/\$\$(.+?)\$\$|\$(?=\S)([^$]*[^\s$])\$(?!\d)/g, (_m, block, inline) => (block ?? inline).trim())
      // 保留 Obsidian 高亮、紧贴中文标点的加粗等扩展写法。
      .replace(/==(.+?)==/g, '$1')
      .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a, b) => a ?? b)
      .replace(/\s{2,}/g, ' ')
      .replace(/^\s*>\s?/, '')
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*(?:[-*+]|\d+\.)\s+/, '')
      .replace(/\0(\d+)\0/g, (_m, i) => kept[Number(i)])
      .trim()
  )
}

function* textLines(body: string, formattedOnly: boolean, quoted = false) {
  for (const raw of body.split('\n')) {
    if (!raw || raw.startsWith('<!-- contenttomd-media ') || (quoted && /^\s*\[!/.test(raw))) continue
    if (formattedOnly && !/[*_[~`\\$]|==|<img/i.test(raw)) continue
    const line = plainLine(raw)
    if (line && (!formattedOnly || line !== raw)) yield line
  }
}

/** 只做块级分词，跳过代码块内部的排版解析。卡片取够前几行就停止处理。 */
function* blockLines(tokens: Token[], formattedOnly: boolean, quoted = false): Generator<string> {
  for (const token of tokens) {
    if (token.type === 'code') {
      if (!formattedOnly) for (const line of token.text.split('\n')) if (line.trim()) yield line.trim()
    } else if (token.type === 'list') {
      yield* blockLines(token.items, formattedOnly, quoted)
    } else if (token.type === 'list_item' || token.type === 'blockquote') {
      yield* blockLines(token.tokens ?? [], formattedOnly, quoted || token.type === 'blockquote')
    } else if (token.type !== 'space') yield* textLines(token.raw, formattedOnly, quoted)
  }
}

/** 查找和摘录共用显示文字。四格缩进也可能出现在列表标记和引用后面。 */
function readableLines(body: string, formattedOnly = false) {
  body = libraryBody(body)
  if (!/`{3}|~{3}| {4}|\t/.test(body)) return textLines(body, formattedOnly)
  return blockLines(new Lexer().blockTokens(body.replace(/\r\n?/g, '\n')), formattedOnly)
}

// 只在原文没找到时补查被格式拆开的词。命中即停，不在笔记之外再保留一份去格式的正文。
function matchesFormatted(body: string, lower: string, missing: string[]) {
  // 去掉格式不会调换文字顺序。连按顺序都找不齐时，不必解析整篇笔记。
  for (const word of missing) {
    let start = 0
    for (const char of word) {
      const at = lower.indexOf(char, start)
      if (at === -1) return false
      start = at + char.length
    }
  }
  for (const line of readableLines(body, true)) {
    const text = line.toLowerCase()
    missing = missing.filter((word) => !text.includes(word))
    if (!missing.length) return true
  }
  return false
}

/** 卡片背面的正文：最多取 max 行读得懂的文字 */
export function previewLines(body: string, max: number): string[] {
  const lines: string[] = []
  for (const line of readableLines(body)) {
    lines.push(line)
    if (lines.length >= max) break
  }
  return lines
}

export interface ExcerptPart {
  text: string
  /** 是搜索词，要标出来 */
  hit: boolean
}

const LEAD = 12 // 搜索词前面最多留几个字，列表只有一行，太靠后会看不到
const EXCERPT_LENGTH = 160

/** 卡片和列表上的摘录：平时是开头几句；搜索时是匹配最多的那一句。只有标题或关键词匹配时仍显示开头 */
export function noteExcerpt(body: string, query: string): ExcerptPart[] {
  const words = queryWords(query)
  let best = ''
  let most = 0
  if (words.length)
    for (const line of readableLines(body)) {
      const shown = line.toLowerCase()
      const count = words.filter((w) => shown.includes(w)).length
      if (count > most) [best, most] = [line, count]
      if (most === words.length) break
    }
  if (!most) return [{ text: previewLines(body, 4).join(' '), hit: false }]
  return highlightExcerpt(best, query, LEAD, EXCERPT_LENGTH)
}

export function highlightExcerpt(best: string, query: string, lead?: number, length = EXCERPT_LENGTH): ExcerptPart[] {
  const pattern = searchPattern(query)
  if (!pattern) return [{ text: best, hit: false }]
  const at = Math.max(0, best.search(pattern))
  const sentence = Math.max(...[...'。！？；'].map((mark) => best.lastIndexOf(mark, at - 1))) + 1
  const start = lead === undefined || at === 0 ? 0 : Math.max(sentence, at - lead)
  const text = lead === undefined ? best : (start > sentence ? '…' : '') + best.slice(start, start + length).trim()
  const parts: ExcerptPart[] = []
  let end = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > end) parts.push({ text: text.slice(end, match.index), hit: false })
    parts.push({ text: match[0], hit: true })
    end = match.index + match[0].length
  }
  if (end < text.length) parts.push({ text: text.slice(end), hit: false })
  return parts
}

/**
 * 笔记里写的图片路径（相对笔记所在文件夹，比如 ../附件/2026-10/a.png）换成相对存放文件夹的路径，交给外壳读；
 * 跳出存放文件夹的不认，返回空
 */
export function resolveAttachment(notePath: string, rel: string): string {
  if (rel.startsWith('附件/')) return rel
  if (rel.startsWith('./附件/')) return rel.slice(2)
  if (!notePath.includes('/') && rel.startsWith('../附件/')) return rel.slice(3)
  // 软件的附件都按月份存在最外层；笔记在别处换了层级，链接里的 ../ 会多或少几个
  const stored = /^(?:\.\.\/)+(附件\/\d{4}-\d{2}\/.+)$/.exec(rel)?.[1]
  if (stored && !stored.split('/').includes('..')) return stored
  const parts = notePath.split('/').slice(0, -1)
  for (const seg of rel.split(/[\\/]/)) {
    if (seg === '..') {
      if (!parts.length) return ''
      parts.pop()
    } else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

/** 笔记所在的文件夹（相对收藏库，可以有几层）；直接放在收藏库最外层时为空 */
export const folderOf = (notePath: string): string => notePath.split('/').slice(0, -1).join('/')

/** 笔记所在的最外层文件夹，也就是领域；直接放在收藏库最外层时为空 */
export const topFolder = (notePath: string): string => folderOf(notePath).split('/')[0]

/** 从这个文件夹里的笔记指向收藏库最外层要写几个 ../，用来拼附件路径 */
export const attachmentPrefix = (folder: string): string => (folder ? '../'.repeat(folder.split('/').length) : '')

/** 封面图相对存放文件夹的路径；没有封面时为空 */
export const coverPath = (n: LibraryNote): string => (n.cover ? resolveAttachment(n.path, n.cover) : '')

/** 卡片上的日期：今年的写“10-18”，往年的写全 */
export function cardDate(created: string, thisYear = new Date().getFullYear()): string {
  if (!created) return ''
  return created.startsWith(`${thisYear}-`) ? created.slice(5) : created
}
