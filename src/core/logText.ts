// 意外错误写进本机日志时只记错误类型、编号和代码位置。错误原文可能带正文、文件名或密钥，一个字都不记

const MAX = 1200

/** 调用位置只留函数名和打包后的文件名、行列号 */
function frame(line: string): string | null {
  const at = line.match(/([\w.-]+\.(?:js|ts|vue|mjs))(?:\?[^:\s]*)?:(\d+)(?::(\d+))?/)
  if (!at) return null
  const name = line.match(/^\s*(?:at\s+)?([\w$.<>]+)[ @]/)?.[1]
  return `${name && name !== 'at' ? `${name} ` : ''}${at[1]}:${at[2]}${at[3] ? `:${at[3]}` : ''}`
}

export function describeForLog(error: unknown): string {
  // 外壳返回的错误，系统编号在详情里
  const detail = error instanceof Error && 'detail' in error ? String(error.detail) : ''
  const system = /\(os error (\d+)\)/.exec(`${String(error)} ${detail}`)
  const number = system ? ` os error ${system[1]}` : ''
  if (!(error instanceof Error)) return `${typeof error}${number}`
  const code = 'code' in error && typeof error.code === 'string' ? ` ${error.code}` : ''
  // 有的系统会把错误原文写在堆栈开头，先去掉
  const frames = (error.stack ?? '')
    .replace(error.message, () => '')
    .split('\n')
    .map(frame)
    .filter(Boolean)
    .slice(0, 12)
  return [`${error.name}${code}${number}`, ...frames].join(' | ').slice(0, MAX)
}
