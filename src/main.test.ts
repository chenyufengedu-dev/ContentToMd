// @vitest-environment jsdom
import { beforeAll, expect, it, vi } from 'vitest'

const menu = vi.hoisted(() => ({
  paste: undefined as (() => void) | undefined,
  readClipboard: vi.fn(),
}))
vi.mock('./App.vue', () => ({ default: { template: '<main />' } }))
vi.mock('./components/contextMenu', () => ({ installContextMenu: vi.fn() }))
vi.mock('./shell/platform', () => ({ isMac: true }))
vi.mock('./shell/tauri', () => ({
  onMenuHistory: vi.fn().mockResolvedValue(undefined),
  onMenuSelectAll: vi.fn().mockResolvedValue(undefined),
  onMenuPastePlain: async (callback: () => void) => {
    menu.paste = callback
  },
  readClipboard: menu.readClipboard,
}))

beforeAll(async () => {
  document.body.innerHTML = '<div id="app"></div>'
  await import('./main')
})

it.each(['留在原处', '切换输入框', '切走再回来', '选区变化'])('Mac 纯文本粘贴等待剪贴板时焦点%s', async (focus) => {
  const first = document.body.appendChild(document.createElement('input'))
  const second = document.body.appendChild(document.createElement('input'))
  const targets: Element[] = []
  document.execCommand = () => {
    targets.push(document.activeElement!)
    return true
  }
  let clipboardReady!: (value: { text: string }) => void
  menu.readClipboard.mockReturnValueOnce(new Promise((resolve) => (clipboardReady = resolve)))

  try {
    first.value = '原有文字'
    first.focus()
    first.setSelectionRange(0, 1)
    menu.paste!()
    if (focus === '选区变化') first.setSelectionRange(2, 3)
    else if (focus !== '留在原处') second.focus()
    if (focus === '切走再回来') first.focus()
    clipboardReady({ text: '合成测试文本' })
    await Promise.resolve()

    expect(targets).toEqual(focus === '留在原处' ? [first] : [])
  } finally {
    first.remove()
    second.remove()
  }
})
