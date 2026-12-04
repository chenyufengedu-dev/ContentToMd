// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import TooltipHost, { TOOLTIP_DELAY_MS } from './TooltipHost.vue'

let app: App | undefined
let button: HTMLButtonElement
beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = '<button title="加粗（Ctrl+B）"><svg></svg></button><div id="host"></div>'
  button = document.querySelector('button')!
  app = createApp(TooltipHost)
  app.mount('#host')
})
afterEach(() => {
  app?.unmount()
  document.body.replaceChildren()
  vi.useRealTimers()
})

const bubble = () => document.querySelector<HTMLElement>('[role="tooltip"]')

it('悬停带说明的按钮：停一会儿显示统一样式的气泡，系统自带提示不再出现', async () => {
  button.querySelector('svg')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  expect(button.hasAttribute('title')).toBe(false) // 去掉 title，浏览器就不会再弹自带的提示
  expect(button.getAttribute('aria-label')).toBe('加粗（Ctrl+B）')
  await nextTick()
  expect(bubble()).toBeNull()
  vi.advanceTimersByTime(TOOLTIP_DELAY_MS)
  await nextTick()
  expect(bubble()?.textContent).toBe('加粗（Ctrl+B）')
})

it('移开或按下鼠标时收起，并把 title 还回去', async () => {
  button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  vi.advanceTimersByTime(TOOLTIP_DELAY_MS)
  await nextTick()
  button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  await nextTick()
  expect(bubble()).toBeNull()
  button.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
  expect(button.getAttribute('title')).toBe('加粗（Ctrl+B）')
  expect(button.hasAttribute('aria-label')).toBe(false)
})

it('键盘聚焦也显示', async () => {
  button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  vi.advanceTimersByTime(TOOLTIP_DELAY_MS)
  await nextTick()
  expect(bubble()?.textContent).toBe('加粗（Ctrl+B）')
  button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  await nextTick()
  expect(bubble()).toBeNull()
  expect(button.getAttribute('title')).toBe('加粗（Ctrl+B）')
})

it('气泡按自己的实际宽度对准按钮中间', async () => {
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 400, width: 32, top: 300, bottom: 332 } as DOMRect)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
  button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  vi.advanceTimersByTime(TOOLTIP_DELAY_MS)
  await nextTick()
  await nextTick()
  expect(bubble()?.style.left).toBe(`${400 + 16 - 50}px`)
})
