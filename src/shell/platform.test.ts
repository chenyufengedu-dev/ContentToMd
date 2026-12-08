import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it.each([
  { platform: 'MacIntel', save: '⌘S', collect: '⌘↩', formatted: '⌥⇧⌘3', meta: true },
  { platform: 'Win32', save: 'Ctrl+S', collect: 'Ctrl+Enter', formatted: 'Ctrl+Alt+Shift+3', meta: false },
])('快捷键提示和主修饰键匹配 $platform', async ({ platform, save, collect, formatted, meta }) => {
  vi.stubGlobal('navigator', { platform })
  const shortcuts = await import('./platform')
  expect(shortcuts.saveShortcut).toBe(save)
  expect(shortcuts.collectShortcut).toBe(collect)
  expect(shortcuts.shortcutLabel('Ctrl+Alt+Shift+3')).toBe(formatted)
  expect(shortcuts.hasPrimaryModifier({ ctrlKey: !meta, metaKey: meta } as KeyboardEvent)).toBe(true)
  expect(shortcuts.hasPrimaryModifier({ ctrlKey: meta, metaKey: !meta } as KeyboardEvent)).toBe(false)
})
