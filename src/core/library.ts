// 收藏库页（F21）：外壳读出的笔记列表 → 按领域、标签筛选，搜索，排序，计数；卡片上显示的文字
import { z } from 'zod'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import { noteTitle } from './note'

const NoteSchema = z.object({
  path: z.string(), // 相对存放文件夹：领域/文件名.md
  title: z.string(),
  appNote: z.boolean().optional(),
  domain: z.string(),
  created: z.string().catch(''),
  collectedAt: z.string().optional(),
  tags: z.array(z.string()).catch([]),
  keywords: z.array(z.string()).catch([]),
  cover: z.string().catch(''), // 相对存放文件夹：附件/年-月/图.png；没有图片时为空
  body: z.string().catch(''),
})
const NoteListSchema = z.object({
  notes: z.array(NoteSchema),
  failed: z.array(z.string()).catch([]),
})

export type LibraryNote = z.infer<typeof NoteSchema>
export type NoteList = z.infer<typeof NoteListSchema>

/** 外壳 list_notes 的结果 */
export function parseNoteList(raw: unknown): NoteList {
  const list = NoteListSchema.parse(raw)
  for (const note of list.notes)
    if (note.appNote) note.title = noteTitle(note.title, note.path.split('/').at(-1)!.replace(/\.md$/i, ''))
  return list
}

export interface LibraryFilter {
  /** null 是“全部” */
  domain: string | null
  /** 要同时带有这些标签 */
  tags: string[]
  query: string
}

const queryWords = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean)

/** 筛选和搜索后的笔记：标题里有全部搜索词的在前，其余按收藏日期从新到旧（同一天按路径，顺序稳定，卡片序号不乱跳） */
export function filterNotes(notes: LibraryNote[], f: LibraryFilter): LibraryNote[] {
  const words = queryWords(f.query)
  const inTitle = new Set<LibraryNote>()
  return notes
    .filter((n) => f.domain === null || n.domain === f.domain)
    .filter((n) => f.tags.every((t) => n.tags.includes(t)))
    .filter((n) => {
      if (!words.length) return true
      // 正文里包括“图片中的文字”（方案 US10）
      const text = [n.title, ...n.keywords, n.body].join('\n').toLowerCase()
      if (!words.every((w) => text.includes(w) || formattedText(n).includes(w))) return false
      const title = n.title.toLowerCase()
      if (words.every((w) => title.includes(w))) inTitle.add(n)
      return true
    })
    .sort(
      (a, b) =>
        Number(inTitle.has(b)) - Number(inTitle.has(a)) ||
        b.created.localeCompare(a.created) ||
        (b.collectedAt ?? '').localeCompare(a.collectedAt ?? '') ||
        a.path.localeCompare(b.path),
    )
}

/** 同一收藏库再次进入时的首屏。正文只有卡片摘要，不参与搜索。 */
export interface LibraryPreview {
  root: string
  notes: LibraryNote[]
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

/** 一行正文去掉 Markdown 和 Obsidian 的写法，只留读得懂的文字；整行都是写法的返回空 */
function plainLine(raw: string): string {
  // 提示框的标题行（比如“> [!summary] 这条讲什么”）、表格的分隔行、单独一行的 $$
  if (/^\s*>\s*\[!|^[\s>]*\|?\s*:?-{2,}:?\s*\|[\s|:-]*$|^[\s>]*\$\$\s*$/.test(raw)) return ''
  // 行内代码和转义过的符号本来就是要显示的字，先收起来，最后原样放回
  const kept: string[] = []
  return (
    raw
      .replace(/\\([!-/:-@[-`{-~])|(`+)(.+?)\2/g, (_m, char, _ticks, code) => {
        kept.push(char ?? code.trim())
        return `\0${kept.length - 1}\0`
      })
      // 图片不进摘要：Markdown 图片、Obsidian 的 ![[图]]、HTML 的 <img>
      .replace(/!\[[^\]]*\]\([^)]*\)|!\[\[[^\]]*\]\]|<img\b[^>]*>/gi, '')
      // 双链只留显示的名字；链接只留文字
      .replace(/\[\[(?:[^\]|]*\|)?([^\]|]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // 公式只去掉两边的 $。和笔记页一样，“$5 和 $10”这类价格不算公式
      .replace(/\$\$(.+?)\$\$|\$(?=\S)([^$]*[^\s$])\$(?!\d)/g, (_m, block, inline) => (block ?? inline).trim())
      // 高亮和加粗只留文字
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

/** 只有可能含代码块时才解析 Markdown，引用和列表里的代码也要按原样显示。 */
function codeBlocks(body: string) {
  if (!/`{3}|~{3}|^(?:>\s?)*(?: {4}|\t)/m.test(body)) return
  const blocks = new Map<number, { end: number; value: string }>()
  function visit(node: Nodes) {
    if (node.type === 'code' && node.position) {
      blocks.set(node.position.start.line - 1, { end: node.position.end.line, value: node.value })
    } else if ('children' in node) node.children.forEach(visit)
  }
  visit(fromMarkdown(body))
  return blocks
}

/** 查找和摘录共用同一份显示文字。代码块中的格式符是正文的一部分。 */
function* readableLines(body: string, formattedOnly = false) {
  const blocks = codeBlocks(body)
  const lines = body.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const code = blocks?.get(i)
    if (code) {
      if (!formattedOnly) for (const line of code.value.split('\n')) if (line.trim()) yield line.trim()
      i = code.end - 1
      continue
    }
    const raw = lines[i]
    if (raw.startsWith('<!-- contenttomd-media ')) continue
    if (formattedOnly && !/\*\*|__|==|\[|`|\\|\$|<img/i.test(raw)) continue
    const line = plainLine(raw)
    if (line && (!formattedOnly || line !== raw)) yield line
  }
}

// 只在原文没找到时补查被格式拆开的词。笔记刷新后旧缓存随对象释放。
const formattedCache = new WeakMap<LibraryNote, { body: string; text: string }>()
function formattedText(note: LibraryNote) {
  const cached = formattedCache.get(note)
  if (cached?.body === note.body) return cached.text
  const text = [...readableLines(note.body, true)].join('\n').toLowerCase()
  formattedCache.set(note, { body: note.body, text })
  return text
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
  const words = [...new Set(queryWords(query))].sort((a, b) => b.length - a.length)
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
  const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi')
  const at = Math.max(0, best.search(pattern))
  const sentence = Math.max(...[...'。！？；'].map((mark) => best.lastIndexOf(mark, at - 1))) + 1
  const start = at === 0 ? 0 : Math.max(sentence, at - LEAD)
  const text = (start > sentence ? '…' : '') + best.slice(start, start + EXCERPT_LENGTH).trim()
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
