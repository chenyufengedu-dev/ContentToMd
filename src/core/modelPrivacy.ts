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
    if (end >= 0 && !/[\r\n]/.test(text.slice(start, end))) return end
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
export function redactLocalPaths(text: string): string {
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
    output += text.slice(from, match.index) + 'local-file'
    from = pathEnd(text, match.index, match.index + match[0].length)
  }
  return from ? output + text.slice(from) : text
}
