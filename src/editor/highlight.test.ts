import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

// ⌘H 是 Mac 的“隐藏窗口”，标注改用两个键的 ⌘D
it.each([
  { platform: 'MacIntel', label: '⌘D', aria: 'Meta+D' },
  { platform: 'Win32', label: 'Ctrl+H', aria: 'Control+H' },
])('标注快捷键只用两个键 $platform', async ({ platform, label, aria }) => {
  vi.stubGlobal('navigator', { platform })
  const { HIGHLIGHT_KEY, HIGHLIGHT_ARIA_KEY } = await import('./highlight')
  expect(HIGHLIGHT_KEY).toBe(label)
  expect(HIGHLIGHT_ARIA_KEY).toBe(aria)
})
