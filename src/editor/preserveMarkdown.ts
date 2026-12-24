// 保留 Obsidian 与常见 Markdown 扩展写法，以及未改动段落的原始 Markdown：
// 1) 行内/块级原样标记（RawSyntax）：双链、嵌入笔记、公式、脚注、自定义任务、下标、裸链接在编辑同段时也不被转义写坏
// 2) 块级原文写回（buildBlockBaseline / serializePreservingBlocks）：没动过的段落原样写回，只重新生成改过的段落
import { Extension, Mark, type Editor, type JSONContent } from '@tiptap/core'
import Link from '@tiptap/extension-link'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { readWikiImage } from '../core/imageMarkup'
import { trimMarkdownEnd } from '../core/markdownEnd'

/**
 * 编辑器导出的 Markdown 会把方括号转义成 \[，Obsidian 的提示框（> [!info]- 图片中的文字）就认不出了。
 * 块级公式段落里的硬换行会带出两个尾随空格，也一并还原为标准 $$ 块格式。
 */
export function fixSpecialBlocks(md: string): string {
  const callouts = md.replace(/^((?:> ?)+)\\\[!([\w-]+)\\\]/gm, '$1[!$2]')
  return callouts.replace(/^\$\$[ \t]*\n[\s\S]*?\n\$\$$/gm, (block) => block.replace(/ {2}\n/g, '\n'))
}

/**
 * 透明的行内原样标记：code: true 让 @tiptap/markdown 跳过转义，renderMarkdown 原样输出。
 * 外观上仍是普通文字，光标可以自由进出编辑。
 */
const RawSyntax = Mark.create({
  name: 'rawSyntax',
  code: true,
  inclusive: false,
  excludes: '',
  parseHTML: () => [{ tag: 'span[data-raw-syntax]' }],
  renderHTML: () => ['span', { 'data-raw-syntax': '' }, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node),
})

const rawInline = (raw = ''): JSONContent => ({
  type: 'text',
  text: raw,
  marks: [{ type: 'rawSyntax' }],
})

/** 行内双链 [[...]] 和非图片嵌入 ![[...]]（图片嵌入仍交给 InlineImage） */
const WikiLinkSyntax = Extension.create({
  name: 'wikiLinkSyntax',
  markdownTokenName: 'wikiLinkSyntax',
  markdownTokenizer: {
    name: 'wikiLinkSyntax',
    level: 'inline',
    start: (src) => {
      const idx = src.indexOf('[[')
      return idx > 0 && src[idx - 1] === '!' ? idx - 1 : idx
    },
    tokenize(src) {
      if (src.startsWith('![[') && readWikiImage(src)) return
      const match = /^!?\[\[[^\]\n]+\]\]/.exec(src)
      if (!match) return
      return { type: 'wikiLinkSyntax', raw: match[0] }
    },
  },
  parseMarkdown: (token) => rawInline(token.raw),
})

/** 行内公式 $...$ 与单行 $$...$$（避开 $100 到 $200 这类价格写法） */
const InlineMathSyntax = Extension.create({
  name: 'inlineMathSyntax',
  markdownTokenName: 'inlineMathSyntax',
  markdownTokenizer: {
    name: 'inlineMathSyntax',
    level: 'inline',
    start: (src) => src.indexOf('$'),
    tokenize(src) {
      const dbl = /^\$\$(?!\s)(?:\\\$|[^$\n])+?(?<!\s)\$\$/.exec(src)
      if (dbl) return { type: 'inlineMathSyntax', raw: dbl[0] }
      const sgl = /^\$(?!\$|\s)(?:\\\$|[^$\n])+?(?<!\s)\$(?![\d$])/.exec(src)
      if (sgl) return { type: 'inlineMathSyntax', raw: sgl[0] }
      const singleChar = /^\$(?!\$)([^\s$\\])\$(?![\d$])/.exec(src)
      if (singleChar) return { type: 'inlineMathSyntax', raw: singleChar[0] }
    },
  },
  parseMarkdown: (token) => rawInline(token.raw),
})

/** 块级公式 $$\n...\n$$ */
const BlockMathSyntax = Extension.create({
  name: 'blockMathSyntax',
  markdownTokenName: 'blockMathSyntax',
  markdownTokenizer: {
    name: 'blockMathSyntax',
    level: 'block',
    start: (src) => {
      const m = /(?:^|\n)\$\$[ \t]*\n/.exec(src)
      return m ? m.index + (m[0].startsWith('\n') ? 1 : 0) : -1
    },
    tokenize(src) {
      const match = /^(\$\$[ \t]*\n[\s\S]*?\n\$\$[ \t]*)(?:\n|$)/.exec(src)
      if (!match) return
      return { type: 'blockMathSyntax', raw: match[0], text: match[1] }
    },
  },
  parseMarkdown: (token) => {
    const lines = String(token.text ?? '').split('\n')
    const content: JSONContent[] = []
    lines.forEach((line, i) => {
      if (i > 0) content.push({ type: 'hardBreak' })
      if (line) content.push(rawInline(line))
    })
    return { type: 'paragraph', content }
  },
})

/** 脚注定义 [^1]: 内容（抢在 marked 的 link reference definition 之前，防止定义被吃掉） */
const FootnoteDefSyntax = Extension.create({
  name: 'footnoteDefSyntax',
  markdownTokenName: 'footnoteDefSyntax',
  markdownTokenizer: {
    name: 'footnoteDefSyntax',
    level: 'block',
    start: (src) => {
      const m = /(?:^|\n)\[\^[^\]\s]+\]:/.exec(src)
      return m ? m.index + (m[0].startsWith('\n') ? 1 : 0) : -1
    },
    tokenize(src, _tokens, lexer) {
      const match = /^(\[\^[^\]\s]+\]:[ \t]*)([^\n]*(?:\n(?: {2,}|\t)[^\n]*)*)(?:\n|$)/.exec(src)
      if (!match) return
      return {
        type: 'footnoteDefSyntax',
        raw: match[0],
        label: match[1],
        tokens: lexer.inlineTokens(match[2]),
      }
    },
  },
  parseMarkdown: (token, helpers) => ({
    type: 'paragraph',
    content: [rawInline(String(token.label ?? '')), ...helpers.parseInline(token.tokens ?? [])],
  }),
})

/** 脚注引用 [^1]（抢在 marked 的 reflink 之前，防止被转成 [^1](内容) 链接） */
const FootnoteRefSyntax = Extension.create({
  name: 'footnoteRefSyntax',
  markdownTokenName: 'footnoteRefSyntax',
  markdownTokenizer: {
    name: 'footnoteRefSyntax',
    level: 'inline',
    start: (src) => src.indexOf('[^'),
    tokenize(src) {
      const match = /^\[\^[^\]\s]+\](?!:)/.exec(src)
      if (!match) return
      return { type: 'footnoteRefSyntax', raw: match[0] }
    },
  },
  parseMarkdown: (token) => rawInline(token.raw),
})

/** 下标 H~2~O（抢在 GFM 单波浪线删除线之前，不干扰 ~~删除线~~） */
const SubscriptSyntax = Extension.create({
  name: 'subscriptSyntax',
  markdownTokenName: 'subscriptSyntax',
  markdownTokenizer: {
    name: 'subscriptSyntax',
    level: 'inline',
    start: (src) => src.indexOf('~'),
    tokenize(src) {
      if (src.startsWith('~~')) return
      const match = /^~([^~\s\n](?:[^~\n]*?[^~\s\n])?)~(?!~)/.exec(src)
      if (!match) return
      return { type: 'subscriptSyntax', raw: match[0] }
    },
  },
  parseMarkdown: (token) => rawInline(token.raw),
})

/** 自定义任务标记 [/]、[-] 等，防止被转义成 \[/\] */
const CustomTaskMarkerSyntax = Extension.create({
  name: 'customTaskMarkerSyntax',
  markdownTokenName: 'customTaskMarkerSyntax',
  markdownTokenizer: {
    name: 'customTaskMarkerSyntax',
    level: 'inline',
    start: (src) => src.indexOf('['),
    tokenize(src) {
      const match = /^\[[^\sxX\]\n]\](?=\s)/.exec(src)
      if (!match) return
      return { type: 'customTaskMarkerSyntax', raw: match[0] }
    },
  },
  parseMarkdown: (token) => rawInline(token.raw),
})

/** 裸链接：原样是裸网址时叠加 rawSyntax 跳过转义，写回时保持裸链接 */
const PreserveLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      bare: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-bare') === 'true',
        renderHTML: (attrs) => (attrs.bare ? { 'data-bare': 'true' } : {}),
      },
      explicit: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-explicit') === 'true',
        renderHTML: (attrs) => (attrs.explicit ? { 'data-explicit': 'true' } : {}),
      },
    }
  },
  parseMarkdown(token, helpers) {
    const bare = token.raw === token.href
    const content = bare ? [rawInline(String(token.href ?? ''))] : helpers.parseInline(token.tokens || [])
    return helpers.applyMark('link', content, {
      href: token.href,
      title: token.title || null,
      bare,
      explicit: !bare,
    })
  },
  renderMarkdown(node, helpers, context) {
    const href = String(node.attrs?.href ?? '')
    const title = node.attrs?.title ? ` "${node.attrs.title}"` : ''
    const text = helpers.renderChildren(node)
    const markText = typeof context?.meta?.markText === 'string' ? context.meta.markText : ''
    if (!node.attrs?.explicit && !title && (node.attrs?.bare || (href && markText === href))) return text
    return `[${text}](${href}${title})`
  },
})

/**
 * 追踪每个顶层块的原始来源编号：通过 ProseMirror StepMap 映射块位置，
 * 用于在存在多段相同内容时精确分辨哪一段被改或删。
 */
const blockOriginKey = new PluginKey<Map<number, number>>('blockOrigin')

const BlockOriginTracker = Extension.create({
  name: 'blockOriginTracker',
  addProseMirrorPlugins() {
    return [
      new Plugin<Map<number, number>>({
        key: blockOriginKey,
        state: {
          init: () => new Map(),
          apply(tr, prev, oldState, newState) {
            const reset = tr.getMeta(blockOriginKey) as Map<number, number> | undefined
            if (reset) return reset
            if (!tr.docChanged || prev.size === 0) return prev
            const next = new Map<number, number>()
            const newStarts = new Map<number, number>()
            let idx = 0
            newState.doc.forEach((_node, offset) => {
              newStarts.set(offset, idx++)
            })
            let oldIdx = 0
            oldState.doc.forEach((oldNode, oldOffset) => {
              const origin = prev.get(oldIdx++)
              if (origin === undefined) return
              const mapped = tr.mapping.mapResult(oldOffset, 1)
              if (mapped.deleted) return
              const newIdx = newStarts.get(mapped.pos)
              if (newIdx === undefined) return
              const newNode = newState.doc.child(newIdx)
              if (newNode.eq(oldNode)) next.set(newIdx, origin)
            })
            return next
          },
        },
      }),
    ]
  },
})

export const preserveSyntaxExtensions = () => [
  PreserveLink.configure({ openOnClick: false }),
  RawSyntax,
  FootnoteDefSyntax,
  BlockMathSyntax,
  WikiLinkSyntax,
  FootnoteRefSyntax,
  InlineMathSyntax,
  SubscriptSyntax,
  CustomTaskMarkerSyntax,
  BlockOriginTracker,
]

const isEmptyParagraph = (node: PmNode | null | undefined) =>
  !!node && node.type.name === 'paragraph' && node.content.size === 0

/** 单个块的 Markdown。表格导出时前面自带一个空行，去掉，前后的空行都由间隔决定 */
function blockMarkdown(manager: MarkdownManager, node: JSONContent): string {
  return trimMarkdownEnd(fixSpecialBlocks(manager.serialize({ type: 'doc', content: [node] })).replace(/^\n+/, ''))
}

const serializeBlock = (editor: Editor, node: PmNode) => blockMarkdown(editor.markdown!, node.toJSON())

/**
 * 顶层的块和空行分开算：空段落只是空行，记成「后面有几个空段落」，不当成一段。
 * 编辑器在末尾的列表、表格、标题等后面自动补的那个空段落不算
 */
function readBlocks(doc: PmNode) {
  const blocks: { node: PmNode; index: number; blanks: number }[] = []
  let leading = 0
  doc.forEach((node, _offset, index) => {
    if (!isEmptyParagraph(node)) blocks.push({ node, index, blanks: 0 })
    else if (blocks.length) blocks[blocks.length - 1].blanks++
    else leading++
  })
  const last = blocks.at(-1)
  if (last && last.blanks > 0 && last.node.type.name !== 'paragraph') last.blanks--
  return { blocks, leading: last ? leading : 0 }
}

const isList = (type = '') => /^(?:bullet|ordered|task)List$/.test(type)

const blankLines = (count: number) => '\n\n'.repeat(count)

interface OrigUnit {
  raw: string
  sepAfter: string
  /** 和下一块之间（最后一块则是文末）有几个空段落 */
  blanks: number
  canonicals: string[]
  /** 第一个块的类型，用来判断改过的块能不能沿用原来不空行的间隔 */
  type: string
}

export interface BlockBaseline {
  originalBody: string
  leadingSpace: string
  trailingSpace: string
  units: OrigUnit[]
  leadingBlanks: number
}

/**
 * 为已加载进编辑器的 Markdown 建立顶层块基线，使后续保存时未改动块逐字原样写回。
 * 若文档结构无法与顶层词法一一对齐（例如含普通引用链接定义），返回 null 并退回常规导出（仍受行内原样标记保护）。
 */
export function buildBlockBaseline(editor: Editor, originalBody: string): BlockBaseline | null {
  const manager = editor.markdown
  if (!manager) return null
  const tokens = manager.instance.lexer(originalBody)
  const units: OrigUnit[] = []
  let leadingSpace = ''
  let read = 0
  const addSpace = (raw: string) => {
    if (units.length === 0) leadingSpace += raw
    else units[units.length - 1].sepAfter += raw
  }

  for (const token of tokens) {
    read += token.raw.length
    if (token.type === 'space') {
      addSpace(token.raw)
      continue
    }
    if (token.type === 'def') return null
    // 有的内容会把前后的空行也算进自己的原文，要还给间隔，否则每存一次就多出空行
    const lead = /^\n*/.exec(token.raw)![0]
    addSpace(lead)
    const rawTrimmed = token.raw.slice(lead.length).replace(/(?:\n[ \t]*)+$/, '')
    const tail = token.raw.slice(lead.length + rawTrimmed.length)
    // 后面还有内容时留一个换行，和整篇解析时的情形一致（末尾的「2.」只在文末才算空编号）
    const parsed = manager.parse(read < originalBody.length || tail ? `${rawTrimmed}\n` : rawTrimmed)
    const nodes = parsed.content ?? []
    if (nodes.length === 0) return null
    // &nbsp; 占位的空行，读进来是空段落
    const blank = nodes.filter((n) => n.type === 'paragraph' && !n.content?.length).length
    if (blank === nodes.length) {
      addSpace(token.raw.slice(lead.length))
      continue
    }
    if (blank) return null
    const canonicals = nodes.map((n) => blockMarkdown(manager, n))
    units.push({ raw: rawTrimmed, sepAfter: tail, blanks: 0, canonicals, type: nodes[0].type ?? '' })
  }

  const { blocks, leading } = readBlocks(editor.state.doc)
  if (blocks.length !== units.reduce((sum, u) => sum + u.canonicals.length, 0)) return null

  const initialMap = new Map<number, number>()
  let pos = 0
  for (const [u, unit] of units.entries()) {
    for (const [c, canonical] of unit.canonicals.entries()) {
      const { node, index, blanks } = blocks[pos++]
      if (serializeBlock(editor, node) !== canonical) return null
      if (c === unit.canonicals.length - 1) unit.blanks = blanks
      else if (blanks) return null
      initialMap.set(index, u)
    }
  }

  editor.view.dispatch(editor.state.tr.setMeta(blockOriginKey, initialMap).setMeta('addToHistory', false))

  let trailingSpace = ''
  if (units.length > 0) {
    trailingSpace = units[units.length - 1].sepAfter
    units[units.length - 1].sepAfter = ''
  }

  return { originalBody, leadingSpace, trailingSpace, units, leadingBlanks: leading }
}

/** 导出正文 Markdown：未改动块按原文本写回，改动/新增/拆合块重新序列化。 */
export function serializePreservingBlocks(editor: Editor, baseline: BlockBaseline | null): string {
  const fullFallback = () => fixSpecialBlocks(editor.getMarkdown())
  if (!baseline) return fullFallback()

  const { blocks, leading } = readBlocks(editor.state.doc)
  const curr = blocks.map(({ node }) => serializeBlock(editor, node))
  const { units } = baseline
  const flat = units.flatMap((u) =>
    u.canonicals.map((text, i) => ({ text, blanks: i < u.canonicals.length - 1 ? 0 : u.blanks })),
  )
  if (
    leading === baseline.leadingBlanks &&
    curr.length === flat.length &&
    flat.every((o, i) => o.text === curr[i] && o.blanks === blocks[i].blanks)
  )
    return baseline.originalBody

  const originMap = blockOriginKey.getState(editor.state) ?? new Map<number, number>()
  const matchedAt = new Map<number, { unit: number; span: number }>()
  const usedUnits = new Set<number>()
  const claimedCurr = new Set<number>()

  const matchesUnitAt = (u: number, pos: number) => {
    const cs = units[u].canonicals
    if (pos + cs.length > curr.length) return false
    for (let k = 0; k < cs.length; k++) {
      if (claimedCurr.has(pos + k) || curr[pos + k] !== cs[k]) return false
      if (k < cs.length - 1 && blocks[pos + k].blanks) return false
    }
    return true
  }

  const claim = (pos: number, u: number) => {
    const span = units[u].canonicals.length
    matchedAt.set(pos, { unit: u, span })
    usedUnits.add(u)
    for (let k = 0; k < span; k++) claimedCurr.add(pos + k)
  }

  // 1) StepMap 追踪到的精确来源（区分重复块被改或删了哪一块）
  for (let pos = 0; pos < curr.length; pos++) {
    if (claimedCurr.has(pos)) continue
    const u = originMap.get(blocks[pos].index)
    if (u === undefined || usedUnits.has(u)) continue
    const span = units[u].canonicals.length
    let allTracked = true
    for (let k = 0; k < span; k++) {
      if (originMap.get(blocks[pos + k]?.index) !== u) {
        allTracked = false
        break
      }
    }
    if (allTracked && matchesUnitAt(u, pos)) claim(pos, u)
  }

  // 2) 剩余块做前缀、后缀锚定与顺序 LCS（覆盖撤销恢复与未追踪块）
  const remCurr: number[] = []
  for (let i = 0; i < curr.length; i++) if (!claimedCurr.has(i)) remCurr.push(i)
  const remUnits: number[] = []
  for (let u = 0; u < units.length; u++) if (!usedUnits.has(u)) remUnits.push(u)

  let ci = 0
  let ui = 0
  while (ci < remCurr.length && ui < remUnits.length) {
    const pos = remCurr[ci]
    const u = remUnits[ui]
    const span = units[u].canonicals.length
    if (ci + span <= remCurr.length && remCurr[ci + span - 1] === pos + span - 1 && matchesUnitAt(u, pos)) {
      claim(pos, u)
      ci += span
      ui++
    } else break
  }

  let cj = remCurr.length - 1
  let uj = remUnits.length - 1
  while (cj >= ci && uj >= ui) {
    const u = remUnits[uj]
    const span = units[u].canonicals.length
    const startCi = cj - span + 1
    if (startCi < ci) break
    const pos = remCurr[startCi]
    if (remCurr[cj] === pos + span - 1 && matchesUnitAt(u, pos)) {
      claim(pos, u)
      cj -= span
      uj--
    } else break
  }

  const midUnits = remUnits.slice(ui, uj + 1)
  const midCurr = remCurr.slice(ci, cj + 1)
  if (midUnits.length > 0 && midCurr.length > 0) {
    const m = midUnits.length
    const n = midCurr.length
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
    for (let a = m - 1; a >= 0; a--) {
      const u = midUnits[a]
      const span = units[u].canonicals.length
      for (let b = n - 1; b >= 0; b--) {
        let best = Math.max(dp[a + 1][b], dp[a][b + 1])
        if (b + span <= n) {
          const pos = midCurr[b]
          if (midCurr[b + span - 1] === pos + span - 1 && matchesUnitAt(u, pos))
            best = Math.max(best, span + dp[a + 1][b + span])
        }
        dp[a][b] = best
      }
    }
    let a = 0
    let b = 0
    while (a < m && b < n) {
      const u = midUnits[a]
      const span = units[u].canonicals.length
      const pos = midCurr[b]
      if (
        b + span <= n &&
        midCurr[b + span - 1] === pos + span - 1 &&
        matchesUnitAt(u, pos) &&
        dp[a][b] === span + dp[a + 1][b + span]
      ) {
        claim(pos, u)
        a++
        b += span
      } else if (dp[a + 1][b] >= dp[a][b + 1]) a++
      else b++
    }
  }

  // 3) 移动过的未改块仍复用原文本
  for (let pos = 0; pos < curr.length; pos++) {
    if (claimedCurr.has(pos)) continue
    for (let u = 0; u < units.length; u++) {
      if (usedUnits.has(u)) continue
      if (matchesUnitAt(u, pos)) {
        claim(pos, u)
        break
      }
    }
  }

  const out: { text: string; type: string; blanks: number; unit?: number; slot?: number }[] = []
  // 上一个列表是不是重新生成的：重新生成的都顶格写
  let flushList = false
  for (let pos = 0; pos < curr.length;) {
    const m = matchedAt.get(pos)
    if (m) {
      const { raw, type } = units[m.unit]
      // 原文前面有空格的列表，跟在顶格的列表后面会挂到它里面，也得顶格写
      flushList &&= isList(type) && m.span === 1 && /^[ \t]/.test(raw)
      const text = flushList ? curr[pos] : raw
      pos += m.span
      const { blanks } = blocks[pos - 1]
      out.push({ text, type, blanks, unit: m.unit, slot: m.unit })
    } else {
      const type = blocks[pos].node.type.name
      flushList = isList(type)
      out.push({ text: curr[pos], type, blanks: blocks[pos].blanks })
      pos++
    }
  }

  // 改过的块如果和原文一一对应，前后的间隔也沿用原文
  for (let i = 0; i < out.length;) {
    if (out[i].unit !== undefined) {
      i++
      continue
    }
    let end = i
    while (end < out.length && out[end].unit === undefined) end++
    const before = i > 0 ? out[i - 1].unit! : -1
    const after = end < out.length ? out[end].unit! : units.length
    if (after - before - 1 === end - i && units.slice(before + 1, after).every((u) => u.canonicals.length === 1))
      for (let k = i; k < end; k++) out[k].slot = before + 1 + k - i
    i = end
  }
  const separator = (prev: (typeof out)[number], next: (typeof out)[number]) => {
    // 列表后面只隔空行时，下一个同类列表和缩进的内容会被并进来，用 &nbsp; 占住空行才分得开（待办清单遇到空行就结束）
    const sameList =
      prev.type !== 'taskList' && isList(next.type) && (prev.type === 'orderedList') === (next.type === 'orderedList')
    const merges = isList(prev.type) && (sameList || /^[ \t]/.test(next.text))
    const plain = merges ? '\n\n' + '&nbsp;\n\n'.repeat(prev.blanks) : blankLines(prev.blanks + 1)
    if (prev.slot === undefined || next.slot !== prev.slot + 1 || units[prev.slot].blanks !== prev.blanks) return plain
    const sep = units[prev.slot].sepAfter
    const changed = prev.unit === undefined || next.unit === undefined
    if (merges && changed && prev.blanks && !sep.includes('&nbsp;')) return plain
    if (/\n[ \t]*\n/.test(sep) || (sep && !changed)) return sep
    // 原文中间没有空行（如标题紧跟正文）：改过的块类型没变、不会和相邻的块粘成一段时才照旧
    const sameType = prev.type === units[prev.slot].type && next.type === units[next.slot].type
    // 列表改过后缩进会变，下面紧跟的正文可能被并进列表，只有紧跟 # 标题才不会
    const apart =
      prev.type === 'heading' ||
      (next.type === 'heading' && next.text.startsWith('#')) ||
      (prev.type === 'paragraph' && next.unit !== undefined)
    return sep && prev.text && next.text && sameType && apart ? sep : plain
  }

  let result = leading === baseline.leadingBlanks ? baseline.leadingSpace : blankLines(leading)
  for (let i = 0; i < out.length; i++) {
    if (i > 0) result += separator(out[i - 1], out[i])
    result += out[i].text
  }
  const trailing = out.at(-1)?.blanks ?? 0
  return result + (trailing === (units.at(-1)?.blanks ?? 0) ? baseline.trailingSpace : blankLines(trailing))
}
