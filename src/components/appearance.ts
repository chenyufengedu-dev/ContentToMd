import { onBeforeUnmount, readonly, shallowRef, watchEffect } from 'vue'
import { DEFAULT_READING_SIZE, type Config } from '../core/config'

export const appearanceLabels = { system: '跟随系统', light: '浅色', dark: '深色' }
export const sizeLabels = { 14: '小', 15: '标准', 17: '大', 19: '特大' }

// 编辑器内嵌流程图也需要知道实际配色，不能只看操作系统的偏好。
const darkMode = shallowRef(false)
export const darkAppearance = readonly(darkMode)

export function useAppearance(read?: () => Pick<Config, 'appearance' | 'readingSize'> | null) {
  const root = document.documentElement
  const system = window.matchMedia?.('(prefers-color-scheme: dark)')
  const apply = () => {
    const current = read?.()
    const mode = current?.appearance ?? 'system'
    const dark = mode === 'system' ? !!system?.matches : mode === 'dark'
    darkMode.value = dark
    root.dataset.scheme = dark ? 'dark' : 'light'
    const size = current?.readingSize ?? DEFAULT_READING_SIZE
    if (size === DEFAULT_READING_SIZE) root.style.removeProperty('--fs-reading')
    else root.style.setProperty('--fs-reading', size + 'px')
  }
  watchEffect(apply)
  system?.addEventListener?.('change', apply)
  onBeforeUnmount(() => {
    system?.removeEventListener?.('change', apply)
    delete root.dataset.scheme
    root.style.removeProperty('--fs-reading')
    darkMode.value = false
  })
}
