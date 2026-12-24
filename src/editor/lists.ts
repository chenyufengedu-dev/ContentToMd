// 列表读写的几处修正：空的列表项、子列表和待办清单前后的空行，保存后重新打开要和编辑时一样
import type {
  JSONContent,
  MarkdownRendererHelpers,
  MarkdownToken,
  MarkdownTokenizer,
  RenderContext,
} from '@tiptap/core'
import { BulletList, ListItem, OrderedList, TaskList } from '@tiptap/extension-list'
import { Lexer, Marked, Tokenizer } from 'marked'
import { alignListIndent, dropGuard, dropGuards, guardCodeTabs } from './listIndent'

/** 「- 」后面没有内容也是一个空的列表项（Obsidian 这样写），marked 只认不带空格的「-」，会当成普通文字 */
export function createMarked() {
  const marked = new Marked({
    tokenizer: {
      list(src) {
        if (!/^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|\n|$)/.test(src)) return false
        const text = guardCodeTabs(src)
        const head = /^( {0,3}[-+*])[ \t](?=\n|$)/.exec(text)
        const token = Tokenizer.prototype.list.call(this, head ? head[1] + text.slice(head[0].length) : text)
        if (!token) return false
        return head ? { ...token, raw: head[0] + token.raw.slice(head[1].length) } : token
      },
    },
  })
  // 官方组件会自己新建解析器，所以在解析器收尾时去掉记号，两个入口都走它
  class CleanLexer<P = string, R = string> extends Lexer<P, R> {
    override lex(src: string) {
      const tokens = super.lex(src)
      dropGuard(tokens)
      return tokens
    }
  }
  marked.Lexer = CleanLexer
  marked.lexer = (src, options) => new CleanLexer(options ?? marked.defaults).lex(src)
  return marked
}

const startsEmpty = (item?: JSONContent) => item?.content?.[0]?.type === 'paragraph' && !item.content[0].content?.length

/** 子列表第一项是空的时，上面要空一行，不然上一行文字会被当成标题 */
function renderList(node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) {
  if (!node.content) return ''
  const nested = ctx.parentType === 'listItem' || ctx.parentType === 'taskItem'
  const gap = nested && startsEmpty(node.content[0])
  return (gap ? '\n' : '') + h.renderChildren(node.content, '\n')
}

type ParsedList = JSONContent | JSONContent[] | undefined

/**
 * 列表项必须以段落开头：空项、一上来就是子列表或代码块的，补一个空段落，
 * 不然光标放不进去，写回文件时后面的内容也会跑出列表。「- # 标题」只有一行，不受影响，照旧
 */
function completeItems(parsed: ParsedList, items: MarkdownToken[] = []): JSONContent | JSONContent[] {
  if (Array.isArray(parsed)) return parsed.map((list) => completeItems(list, items) as JSONContent)
  if (!parsed?.content) return parsed ?? []
  const content = parsed.content.map((item, i) => {
    const first = item.content?.[0]
    const headingOnMarkerLine = first?.type === 'heading' && !/^\s*\S+[ \t]*\n/.test(items[i]?.raw ?? '')
    if (first?.type === 'paragraph' || headingOnMarkerLine) return item
    return { ...item, content: [{ type: 'paragraph' }, ...(item.content ?? [])] }
  })
  return { ...parsed, content }
}

/** 去掉正文开头的缩进 */
function trimBlock(token: MarkdownToken): MarkdownToken {
  const [lead, ...inline] = token.tokens ?? []
  if (!['text', 'paragraph'].includes(token.type ?? '') || lead?.type !== 'text') return token
  const text = lead.text?.trimStart()
  return { ...token, tokens: text ? [{ ...lead, raw: text, text }, ...inline] : inline }
}

/** 列表项里的文字有时不带段落，图片、粗体会被当成普通文字，保存时写坏；包成段落 */
const asParagraph = (token: MarkdownToken): MarkdownToken =>
  token.type === 'text' && token.tokens ? { ...token, type: 'paragraph' } : token

/** 「- 」后面直接换行时，内容前面会多一个空白、正文还带着缩进，都去掉后才会按正常的列表项解析 */
function cleanItem(item: MarkdownToken): MarkdownToken {
  if (!item.tokens) return item
  const tokens = item.tokens[0]?.type === 'space' ? item.tokens.slice(1).map(trimBlock) : item.tokens
  return { ...item, tokens: tokens.map(asParagraph) }
}

/** 官方按整行解析列表；先整理缩进再交给它，原文按行数取回，一个字都不改 */
function tokenizeAligned(
  tokenizer: MarkdownTokenizer,
  item: RegExp,
  step: number,
  ...[src, tokens, lexer]: Parameters<MarkdownTokenizer['tokenize']>
) {
  if (!item.test(src)) return undefined
  const { lines, from } = alignListIndent(src, item, step)
  const inner = { ...lexer, blockTokens: (text: string) => lexer.blockTokens(dropGuards(text)) }
  const token = tokenizer.tokenize(lines.join('\n'), tokens, inner) as MarkdownToken | undefined
  if (!token) return undefined
  const count = token.raw!.replace(/\n$/, '').split('\n').length
  const raw = src
    .split('\n')
    .slice(0, from[count - 1] + 1)
    .join('\n')
  return { ...token, raw }
}

/** 待办下面的文字在圆点列表里不带段落，图片、粗体会被当成普通文字，保存时写坏 */
function wrapTaskText(list: MarkdownToken): MarkdownToken {
  const items = list.items?.map((item) => ({
    ...item,
    nestedTokens: (item.nestedTokens as MarkdownToken[] | undefined)?.map((t) =>
      t.type === 'taskList' ? wrapTaskText(t) : asParagraph(t),
    ),
  }))
  return { ...list, items }
}

const orderedTokenizer = OrderedList.config.markdownTokenizer!
const taskTokenizer = TaskList.config.markdownTokenizer!

export const listExtensions = () => [
  ListItem.extend({
    renderMarkdown(node, h, ctx) {
      // 第一行是空的时，后面再空一行，下面的内容就不算这个列表项的了
      return (this.parent?.(node, h, ctx) ?? '').replace(/^(\S+ \n)[ \t]*\n/, '$1')
    },
  }),
  BulletList.extend({
    renderMarkdown: renderList,
    parseMarkdown(token, helpers) {
      const items = token.items?.map(cleanItem)
      return completeItems(this.parent?.({ ...token, items }, helpers) as ParsedList, items)
    },
  }),
  OrderedList.extend({
    renderMarkdown: renderList,
    parseMarkdown(token, helpers) {
      return completeItems(this.parent?.(token, helpers) as ParsedList, token.items)
    },
    markdownTokenizer: {
      ...orderedTokenizer,
      tokenize(src, tokens, lexer) {
        // 子列表的内容传进来时已去掉末尾空格，最后的空项只剩「2.」，要补回空格才认得
        const bare = /^[ \t]*\d+[.)]$/.test(src.slice(src.lastIndexOf('\n') + 1))
        const token = tokenizeAligned(
          orderedTokenizer,
          /^([ \t]*)(\w+[.)])[ \t]+/,
          1,
          bare ? `${src} ` : src,
          tokens,
          lexer,
        )
        return token && { ...token, raw: token.raw.slice(0, src.length) }
      },
    },
  }),
  TaskList.extend({
    renderMarkdown: renderList,
    markdownTokenizer: {
      ...taskTokenizer,
      // 官方写法把前后的空行也算进清单，多出来的空行就不显示了；留给空行自己处理
      tokenize(src, tokens, lexer) {
        const token = tokenizeAligned(taskTokenizer, /^([ \t]*)([-+*])[ \t]+\[[ xX]\][ \t]+/, 2, src, tokens, lexer)
        return token && { ...wrapTaskText(token), raw: token.raw.replace(/(?:\n[ \t]*)+$/, '') }
      },
    },
  }),
]
