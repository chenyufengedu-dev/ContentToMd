import type { NoteDraft } from './note'

// 先跳过完整网址，避免把其中的 /Users/ 等当成本机目录。裸斜杠只认常见的根目录。
const START =
  /((?:https?|ftps?):\/\/[^\s<>"“”‘’\x60，。！？；、]+)|file:[\\/]+|(?<![a-z0-9])[a-z]:[\\/]|\\\\(?=[^\\\s])|(?:~|\.\.?)[\\/]|(?<![\w./\\-])\/(?:Users|Volumes|private|home|root|tmp|var|mnt|media|storage|opt|Applications|Library|System|usr|etc)\//gi
const QUOTES: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’', '\x60': '\x60' }
const WORD =
  /(?:\\[ \t]|[^\s<>"“”‘’\x60，。！？；：、（）【】《》()[\],;!?|]|\([^()\r\n]*\)|（[^（）\r\n]*）|\[[^\]\r\n]*\]|【[^】\r\n]*】)+/y

// 长文续做会复用带编号的旧结果。改动分段前的路径边界或编号时，需要保留旧版对应关系。
export type PathVersion = 1 | 2

function pathEnd(text: string, index: number, start: number, version: PathVersion) {
  const close = QUOTES[text[index - 1]]
  if (close) {
    const end = text.indexOf(close, start)
    if (end >= 0 && !/[\r\n]/.test(text.slice(start, end))) {
      // 行内命令的选项不属于可执行文件名。后面的参数仍按正常路径规则逐个检查。
      const quoted = text.slice(start, end)
      if (close === '\x60') {
        const command = /^\S+(?=\s+--?[a-z][\w-]*(?:[=\s]|$))/i.exec(quoted)
        if (command) return start + command[0].length
      }
      // 引号可能包住整句。先找最后一个扩展名，避免露出“合同.pdf 备份版.docx”的后半截。
      const firstClause = quoted.split(/[，。；！？、]/, 1)[0]
      // 文件夹名里也能有逗号。后面仍有路径层级时不在标点处拆开，日期中的斜杠除外。
      if (/\\|(?<!\d)\/|\/(?!\d)|\.[a-z]\w{0,9}$/i.test(quoted.slice(firstClause.length))) return end
      const extensions = firstClause.matchAll(/\.[a-z][a-z0-9]{0,9}(?=\s|$|[\u3400-\u9fff])/gi)
      let offset = 0
      for (const match of extensions) offset = match.index + match[0].length
      if (offset) {
        const rest = quoted.slice(offset)
        if (
          !/[\\/]/.test(firstClause.slice(offset)) &&
          (/[，。；！？、.!?]|^\s+[a-z]+\s+\S+|^[已将请需应被未][\u3400-\u9fff]/i.test(rest) ||
            (version >= 2 && /^(?:[里中]的|是|不是|不要|不能|不再|没有)[\u3400-\u9fff]+$/.test(rest)))
        )
          return start + offset
      } else {
        // 目录名可以含空格，只有后面明显是句子时才提前结束。
        const boundary = firstClause.search(/\s+(?=[里中内下](?:有|没|找|不|已|还|存|可|需|请))/)
        if (boundary > 0 && !/[\\/]/.test(firstClause.slice(boundary))) return start + boundary
      }
      return end
    }
  }
  // 无引号时允许目录和文件名含空格。后续词遇到斜杠或扩展名才算路径的一部分。
  let end = start
  let at = start
  while (at < text.length) {
    WORD.lastIndex = at
    const word = WORD.exec(text)?.[0]
    if (!word || (at > start && /^([/\\]|\d+\/\d+|[\w+.-]+:)/.test(word))) break
    const file = /\.[a-z][a-z0-9]{0,9}(?=$|[\u3400-\u9fff])/i.exec(word)
    if (file && !/[\\/]/.test(word.slice(file.index))) return at + file.index + file[0].length
    if (at === start || /[\\/]/.test(word)) end = WORD.lastIndex
    at = WORD.lastIndex
    if (text[at] !== ' ') break
    while (text[at] === ' ') at++
  }
  return end
}

/** 只用于交给模型的文字。长文要在切分前处理，避免目录和文件名分在两次请求中。 */
export function redactLocalPaths(
  text: string,
  replace?: (path: string, index: number) => string,
  version: PathVersion = 2,
): string {
  if (!/[\\/]/.test(text)) return text
  let output = ''
  let from = 0
  for (const match of text.matchAll(START)) {
    if (match[1] || match.index < from) continue
    if (
      match[0].startsWith('/') &&
      /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) $/.test(text.slice(Math.max(0, match.index - 8), match.index))
    )
      continue
    const end = pathEnd(text, match.index, match.index + match[0].length, version)
    output += text.slice(from, match.index) + (replace?.(text.slice(match.index, end), match.index) ?? 'local-file')
    from = end
  }
  return from ? output + text.slice(from) : text
}

const EXAMPLE = /⟦path(\d+)⟧/g
/** 分段和截断重试都不能从编号中间切开。 */
export function exampleBoundary(text: string, target: number) {
  const start = text.lastIndexOf('⟦', target - 1)
  if (start < 0 || start < target - 16) return target
  const token = text.slice(start, start + 16).match(EXAMPLE)?.[0]
  return token && start + token.length > target ? start || token.length : target
}

/** 命令和导入语句的路径用编号传递。只在本地恢复原文中出现过的示例，不把映射发给模型。 */
export function protectExamples(text: string, version: PathVersion = 2) {
  const paths: string[] = []
  const reserved = text.includes('⟦path')
  const replace = (path: string, index: number) => {
    // 位置参数也可能是文件名的一部分。只为行内脚本整体编号，不把参数单独发出去。
    const script =
      version >= 2 &&
      text[index - 1] === '`' &&
      text[index + path.length] === '`' &&
      /^\.\.?\/[\w./+-]+\.(?:sh|bash|zsh|py|js|cmd|bat|ps1)\s+[a-z][\w-]*$/i.test(path)
    if (reserved || (!script && !/^(?:\.\.?\/|~\/\.|\/(?:etc|usr|var|tmp|opt)\/)[\w./+-]+$/.test(path)))
      return 'local-file'
    return '⟦path' + paths.push(path) + '⟧'
  }
  const material = redactLocalPaths(text, replace, version)
  const restore = (value: string) => value.replace(EXAMPLE, (token, n) => paths[Number(n) - 1] ?? token)
  return {
    material,
    // 分段结果还要交给模型汇总，只在最终交给编辑器时还原，避免改动续做缓存。
    restoreDraft(draft: NoteDraft): NoteDraft {
      if (!paths.length) return draft
      return {
        ...draft,
        title: restore(draft.title),
        summary: restore(draft.summary),
        body: restore(draft.body),
        tags: [...new Set(draft.tags.map(restore))],
        keywords: [...new Set(draft.keywords.map(restore))],
      }
    },
  }
}
