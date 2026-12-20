import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function targetBytes(root) {
  const seen = new Set()
  let bytes = 0
  function visit(path) {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (!stat || stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) visit(join(path, name))
    } else if (stat.isFile()) {
      // Cargo 会给同一份编译产物创建多个硬链接。
      if (stat.nlink > 1n) {
        const id = `${stat.dev}:${stat.ino}`
        if (seen.has(id)) return
        seen.add(id)
      }
      bytes += Number(stat.size)
    }
  }
  visit(root)
  return bytes
}

export function sizeReport(bytes) {
  const gib = bytes / 1024 ** 3
  const size = `src-tauri/target 约 ${gib.toFixed(2)} GiB`
  if (gib > 15) return `${size}，建议先征得作者同意再清理编译缓存。`
  if (gib >= 10) return `容量提醒：${size}，请留意增长情况。`
  return size
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(sizeReport(targetBytes('src-tauri/target')))
  } catch (error) {
    console.warn(`未能统计编译目录大小：${error.message}`)
  }
}
