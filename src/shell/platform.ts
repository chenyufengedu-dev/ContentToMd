export const isMac = navigator.platform.startsWith('Mac')
export const trashName = isMac ? '废纸篓' : '回收站'
export const systemTrashName = isMac ? trashName : `Windows ${trashName}`
export const systemFileManagerName = isMac ? '访达' : '资源管理器'
export const systemCredentialStoreName = isMac ? '钥匙串' : 'Windows 凭据管理器'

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
