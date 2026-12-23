// 列表读写的几处修正：空的列表项、子列表和待办清单前后的空行，保存后重新打开要和编辑时一样
import type { JSONContent, MarkdownRendererHelpers, MarkdownToken, RenderContext } from '@tiptap/core'
import { BulletList, OrderedList, TaskList } from '@tiptap/extension-list'
import { Marked, Tokenizer } from 'marked'

/** 「- 」后面没有内容也是一个空的列表项（Obsidian 这样写），marked 只认不带空格的「-」，会当成普通文字 */
export const createMarked = () =>
  new Marked({
    tokenizer: {
      list(src) {
        const head = /^( {0,3}[-+*])[ \t](?=\n|$)/.exec(src)
        if (!head) return false
        const token = Tokenizer.prototype.list.call(this, head[1] + src.slice(head[0].length))
        if (!token) return false
        return { ...token, raw: head[0] + token.raw.slice(head[1].length) }
      },
    },
  })

const startsEmpty = (item?: JSONContent) => item?.content?.[0]?.type === 'paragraph' && !item.content[0].content?.length

/** 子列表第一项是空的时，上面要空一行，不然上一行文字会被当成标题 */
function renderList(node: JSONContent, h: MarkdownRendererHelpers, ctx: RenderContext) {
  if (!node.content) return ''
  const nested = ctx.parentType === 'listItem' || ctx.parentType === 'taskItem'
  return (nested && startsEmpty(node.content[0]) ? '\n' : '') + h.renderChildren(node.content, '\n')
}

/** 空的列表项（下面可能还有子列表）读进来没有段落，光标放不进去，补上 */
function fillEmptyItems(node: JSONContent): JSONContent {
  if (!node.content && node.type !== 'listItem') return node
  const content = (node.content ?? []).map(fillEmptyItems)
  if (node.type === 'listItem' && (!content[0] || /List$/.test(content[0].type ?? '')))
    content.unshift({ type: 'paragraph' })
  return { ...node, content }
}

const fillEmpty = (parsed: JSONContent | JSONContent[] = []) =>
  Array.isArray(parsed) ? parsed.map(fillEmptyItems) : fillEmptyItems(parsed)

const orderedTokenizer = OrderedList.config.markdownTokenizer!
const taskTokenizer = TaskList.config.markdownTokenizer!

export const listExtensions = () => [
  BulletList.extend({
    renderMarkdown: renderList,
    parseMarkdown(token, helpers) {
      return fillEmpty(this.parent?.(token, helpers) as JSONContent | JSONContent[])
    },
  }),
  OrderedList.extend({
    renderMarkdown: renderList,
    parseMarkdown(token, helpers) {
      return fillEmpty(this.parent?.(token, helpers) as JSONContent | JSONContent[])
    },
    markdownTokenizer: {
      ...orderedTokenizer,
      // 子列表的内容传进来时已去掉末尾空格，最后的空项只剩「2.」，要补回空格才认得
      tokenize(src, tokens, lexer) {
        const bare = /^\s*\d+[.)]/.test(src) && /^[ \t]*\d+[.)]$/.test(src.slice(src.lastIndexOf('\n') + 1))
        const token = orderedTokenizer.tokenize(bare ? `${src} ` : src, tokens, lexer) as MarkdownToken | undefined
        return token && { ...token, raw: token.raw!.slice(0, src.length) }
      },
    },
  }),
  TaskList.extend({
    renderMarkdown: renderList,
    markdownTokenizer: {
      ...taskTokenizer,
      // 官方写法把前后的空行也算进清单，多出来的空行就不显示了；留给空行自己处理
      tokenize(src, tokens, lexer) {
        if (/^[ \t]*\n/.test(src)) return undefined
        const token = taskTokenizer.tokenize(src, tokens, lexer) as MarkdownToken | undefined
        return token && { ...token, raw: token.raw!.replace(/\n+$/, '') }
      },
    },
  }),
]
