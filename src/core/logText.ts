// 意外错误写进本机日志前先去掉正文、文件名和密钥，只留错误类型和代码位置

const MAX = 1200

/** 引号里的内容、中文、路径、网址和长串字符都可能来自用户，一律换成省略号 */
function scrub(text: string): string {
  return text
    .replace(/(["'`“‘「])[^]*?["'`”’」]/g, '…')
    .replace(/[a-z][a-z\d+.-]*:\/\/\S+/gi, '…')
    .replace(/(?:[a-z]:)?[\\/][^\n]*/gi, '…')
    .replace(/[^\s!-~…]+/g, '…')
    .replace(/[\w-]{24,}/g, '…')
}

/** 调用位置只留函数名和打包后的文件名、行列号 */
function frame(line: string): string | null {
  const at = line.match(/([\w.-]+\.(?:js|ts|vue|mjs))(?:\?[^:\s]*)?:(\d+)(?::(\d+))?/)
  if (!at) return null
  const name = line.match(/^\s*(?:at\s+)?([\w$.<>]+)[ @]/)?.[1]
  return `${name && name !== 'at' ? `${name} ` : ''}${at[1]}:${at[2]}${at[3] ? `:${at[3]}` : ''}`
}

export function describeForLog(error: unknown): string {
  if (!(error instanceof Error)) return `${typeof error}: ${scrub(String(error))}`.slice(0, MAX)
  const code = 'code' in error && typeof error.code === 'string' ? ` ${error.code}` : ''
  const frames = (error.stack ?? '').split('\n').map(frame).filter(Boolean).slice(0, 12)
  return [`${error.name}${code}: ${scrub(error.message)}`, ...frames].join(' | ').slice(0, MAX)
}
