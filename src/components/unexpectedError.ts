// 没有被任何页面接住的错误：告诉用户操作可能没完成，并在本机记一笔，方便反馈问题
import type { App } from 'vue'
import { describeForLog } from '../core/logText'
import { writeLog } from '../shell/tauri'
import { toast } from './useToast'

/** 浏览器自己的提醒和用户主动取消，不影响操作 */
const harmless = (error: unknown) =>
  (error instanceof Error && error.name === 'AbortError') || /ResizeObserver loop/.test(String(error))

function report(error: unknown) {
  if (harmless(error)) return
  console.error(error)
  toast('出现意外错误，操作可能未完成。', { kind: 'error' })
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  void writeLog(day, `${now.toTimeString().slice(0, 8)} ${describeForLog(error)}`).catch(() => {
    // 日志写不进去时，上面的提示已经告诉用户了。
  })
}

export function installErrorReport(app: App) {
  app.config.errorHandler = report
  // 图片等资源加载失败也会触发 error 事件，但不带 error，由各处自己处理。
  window.addEventListener('error', (event) => event.error && report(event.error))
  window.addEventListener('unhandledrejection', (event) => report(event.reason))
}
