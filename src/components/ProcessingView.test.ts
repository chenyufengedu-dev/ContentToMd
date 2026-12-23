// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import ProcessingView from './ProcessingView.vue'
import { newTextJob } from '../core/pipeline'

let app: App | undefined
afterEach(() => {
  app?.unmount()
  document.body.replaceChildren()
})

it('步骤用形状区分状态、播报进度，45 秒没有动静时说明仍在等待', async () => {
  const job = reactive(newTextJob('测试.txt', '正文', '要点提炼'))
  const [step] = job.steps
  Object.assign(step, { status: 'running', startedAt: 0 })
  const state = reactive({ now: 0, failed: false })
  const root = document.body.appendChild(document.createElement('div'))
  app = createApp({
    render: () =>
      h(ProcessingView, {
        job,
        summary: { name: '测试.txt', info: [] },
        error: null,
        wait: '预计约 10～30 秒。',
        ...state,
      }),
  })
  app.mount(root)
  expect(root.querySelector('.announce')?.textContent).toMatch(/^正在/)
  expect(root.textContent).toContain('预计约 10～30 秒。')
  state.now = 44_000
  await nextTick()
  expect(root.textContent).not.toContain('服务响应较慢')
  job.preview = '有新文字了'
  await nextTick()
  state.now = 80_000
  await nextTick()
  expect(root.textContent).not.toContain('服务响应较慢')
  state.now = 90_000
  await nextTick()
  expect(root.textContent).toContain('服务响应较慢，仍在等待。')
  expect(root.querySelector('.step .ring')).not.toBeNull()
  step.status = 'done'
  await nextTick()
  expect(root.querySelector('.step.done .mark')).not.toBeNull()
  expect(root.querySelector('.step.done .ring')).toBeNull()
})
