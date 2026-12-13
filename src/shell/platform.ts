export const isWindows = navigator.platform.startsWith('Win')
export const isMac = navigator.platform.startsWith('Mac')
export const trashName = isMac ? '废纸篓' : '回收站'
export const systemTrashName = isMac ? trashName : `Windows ${trashName}`
/** Mac 默认用系统的苹方，和其他 Mac 软件一致；Windows 默认用随软件内置的思源黑体。 */
export const defaultFontLabel = isMac ? '苹方（默认）' : '思源黑体（默认）'
/** Mac 上思源黑体不是默认字体，也不在本机字体列表里，单独列出供选择。 */
export const bundledFontOption = isMac ? { name: '思源黑体', family: 'Noto Sans SC' } : undefined
export const systemFileManagerName = isMac ? '访达' : '资源管理器'

export function hasPrimaryModifier(event: KeyboardEvent): boolean {
  return isMac ? event.metaKey : event.ctrlKey
}

export function shortcutLabel(shortcut: string): string {
  if (!isMac) return shortcut
  const keys = shortcut.split('+')
  const key = keys.pop()
  const modifiers = [
    keys.includes('Alt') ? '⌥' : '',
    keys.includes('Shift') ? '⇧' : '',
    keys.includes('Ctrl') ? '⌘' : '',
  ]
  return modifiers.join('') + (key === 'Enter' ? '↩' : key)
}

export const saveShortcut = shortcutLabel('Ctrl+S')
export const collectShortcut = shortcutLabel('Ctrl+Enter')
