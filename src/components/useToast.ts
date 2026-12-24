// 顶部居中的小提示条：做完一个操作（保存、删除、新增……）告诉用户结果，过一会儿自己消失，不弹窗（作者定的原则）。
// 可以带一个按钮（比如“撤销”），带按钮的多留一会儿
import { ref } from 'vue'

export const TOAST_MS = 2600
/** 带按钮的提示留多久（给用户时间点按钮） */
export const TOAST_ACTION_MS = 7000

export interface ToastAction {
  label: string
  run: () => void
}

type ToastOptions = { action?: ToastAction; kind?: 'ok' | 'error' }
export const current = ref<(ToastOptions & { text: string; id: number; kind: 'ok' | 'error' }) | null>(null)
const waiting: [text: string, opts: ToastOptions][] = []
let timer: ReturnType<typeof setTimeout> | undefined
let seq = 0

/** 显示一条提示（句子带句号）；接连来的后一条顶替前一条并重新计时 */
export function toast(text: string, opts: ToastOptions = {}) {
  clearTimeout(timer)
  current.value = { ...opts, text, id: ++seq, kind: opts.kind ?? 'ok' }
  timer = setTimeout(() => dismiss(), opts.action ? TOAST_ACTION_MS : TOAST_MS)
  return seq
}

/** 正在显示别的提示时排在后面，等它消失再显示。软件自己发出的几条提示用它，免得后一条顶掉前一条 */
export function toastLater(text: string, opts: ToastOptions = {}) {
  if (current.value) waiting.push([text, opts])
  else toast(text, opts)
}

/** 马上收起提示，有排队的就接着显示 */
export function dismiss(id?: number) {
  if (id !== undefined && current.value?.id !== id) return
  clearTimeout(timer)
  current.value = null
  const next = waiting.shift()
  if (next) toast(...next)
}
