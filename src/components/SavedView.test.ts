// @vitest-environment jsdom
import { createApp, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import SavedView from './SavedView.vue'

afterEach(() => {
  document.body.innerHTML = ''
})

const note = { path: '其他/笔记.md', title: '笔记', summary: '', text: '正文', failedImages: [] }

async function mount(obsidian: boolean) {
  const openObsidian = vi.fn()
  const root = document.createElement('div')
  document.body.append(root)
  createApp(SavedView, { note, location: '仓库', obsidian, onOpenObsidian: openObsidian }).mount(root)
  await nextTick()
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('在 Obsidian 中打开'))
  return { button, openObsidian }
}

it('连接 Obsidian 仓库时可以在 Obsidian 中打开刚保存的笔记', async () => {
  const { button, openObsidian } = await mount(true)
  button!.click()
  expect(openObsidian).toHaveBeenCalledOnce()
})

it('普通文件夹不显示在 Obsidian 中打开', async () => {
  expect((await mount(false)).button).toBeUndefined()
})
