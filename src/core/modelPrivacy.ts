// 先跳过完整网址，避免把其中的 /Users/ 等当成本机目录。裸斜杠只认常见的根目录。
const START =
  /((?:https?|ftps?):\/\/[^\s<>"“”‘’\x60，。！？；、]+)|file:[\\/]+|(?<![a-z0-9])[a-z]:[\\/]|\\\\(?=[^\\\s])|(?:~|\.\.?)[\\/]|(?<![\w./\\-])\/(?:Users|Volumes|private|home|root|tmp|var|mnt|media|storage|opt|Applications|Library|System|usr|etc)\//gi
const QUOTES: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’', '\x60': '\x60' }
const WORD =
  /(?:[^\s<>"“”‘’\x60，。！？；：、（）【】《》()[\],;!?|]|\([^()\r\n]*\)|（[^（）\r\n]*）|\[[^\]\r\n]*\]|【[^】\r\n]*】)+/y

function pathEnd(text: string, index: number, start: number) {
  const close = QUOTES[text[index - 1]]
  if (close) {
    const end = text.indexOf(close, start)
    if (end >= 0 && !/[\r\n]/.test(text.slice(start, end))) {
      // 引号也可能包住整句。只在文件扩展名能确定边界时提前停止，带空格的文件名仍整体隐藏。
      const quoted = text.slice(start, end)
      const firstClause = quoted.split(/[，。；！？、]/, 1)[0]
      const extensions = firstClause.matchAll(/\.[a-z][a-z0-9]{0,9}(?=\s|$)/gi)
      let offset = 0
      for (const match of extensions) offset = match.index + match[0].length
      if (offset) {
        const rest = quoted.slice(offset)
        if (!/[\\/]/.test(firstClause.slice(offset)) && /[，。；！？、.!?]|^\s+[a-z]+\s+\S+/i.test(rest))
          return start + offset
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
export function redactLocalPaths(text: string, replace?: (path: string) => string): string {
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
    const end = pathEnd(text, match.index, match.index + match[0].length)
    output += text.slice(from, match.index) + (replace?.(text.slice(match.index, end)) ?? 'local-file')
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
export function protectExamples(text: string) {
  const paths: string[] = []
  const reserved = text.includes('⟦path')
  const material = redactLocalPaths(text, (path) => {
    if (reserved || !/^(?:\.\.?\/|~\/\.|\/(?:etc|usr|var|tmp|opt)\/)[\w./+-]+$/.test(path)) return 'local-file'
    return '⟦path' + paths.push(path) + '⟧'
  })
  return {
    material,
    restore: (body: string) =>
      paths.length ? body.replace(EXAMPLE, (token, n) => paths[Number(n) - 1] ?? token) : body,
  }
}
