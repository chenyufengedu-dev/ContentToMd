// 确认页预览（只在开发时用：npx vite 后打开 /dev/confirm.html）。
// 用固定的示例内容渲染确认页，改样式时对照看；地址加 ?source=1 时直接切到原文对照，
// 再加 &link=1 时自动点正文第二个小标题下的第一条，显示原文定位和连线（截图用）；
// ?image=1 用自绘读书笔记流程图看视觉收藏，再加 &crop=1 直接打开调整裁剪
// ?savefail=1 模拟保存失败（见文件末尾）
import { createApp, h, nextTick, reactive } from 'vue'
import '../src/style.css'
import { useAppearance } from '../src/components/appearance'
import '../src/components/picture.css'
import ConfirmPage from '../src/pages/ConfirmPage.vue'
import TitleBar from '../src/components/TitleBar.vue'
import { defaultConfig } from '../src/core/config'
import { newImageJob, type Job } from '../src/core/pipeline'
import { autoCrop, readPixels } from '../src/core/image'
import { SAMPLE_JOB, SAMPLE_EXISTING_TAGS, SAMPLE_IMAGE_DRAFT } from './sample'

const query = new URLSearchParams(location.search)

async function imageJob(): Promise<Job> {
  // 浏览器不一定支持直接从 SVG 文件创建位图，先转成与截图相同的 PNG。
  const image = new Image()
  image.src = '/assets/reading-notes.svg'
  await image.decode()
  const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法绘制预览图')
  context.drawImage(image, 0, 0)
  const blob = await canvas.convertToBlob()
  const job = newImageJob([new File([blob], '读书笔记流程.png', { type: blob.type })], '视觉收藏')
  job.draft = SAMPLE_IMAGE_DRAFT
  job.source = 'https://example.com/reading-notes'
  const img = job.images![0]
  img.autoCrop = img.crop = autoCrop(await readPixels(img.file), [0, 0.12, 1, 0.76])
  return job
}

const job = query.has('image') ? await imageJob() : SAMPLE_JOB
// ?styles=1 正文排版样例：表格、代码、流程图、分隔线、各级标题、中文旁的加粗
if (query.has('styles'))
  job.draft = {
    ...job.draft!,
    title: '图标设计规范速查',
    body: [
      '# 一级标题：设计规范',
      '正文段落，**「不可用 / 已禁用」**——中文标点旁的加粗。行内代码 `ArrowLeft` 和 `R3`。',
      '## 二级标题：圆角',
      '五档圆角速查表',
      '| 档位 | 圆角值 | 适用部位 |\n| :-: | :-: | --- |\n| `R3` | `3.2` | 外框、纸张 |\n| `R` | `2.75` | 卡片、窗口 |\n| `M` | `2.25` | 按钮、标签 |\n| `r` | `1.75` | 内块、线条端 |\n| `S` | `1.15` | 小圆点、脚注 |',
      '### 小标题：工作流',
      '```mermaid\nflowchart LR\n  A["沉淀规则"] --> B["AI 生成初稿"]\n  B --> C["五档尺寸验收"]\n  C -->|"14px 认不出"| D["重画轮廓"]\n  D --> C\n  C -->|"清晰可辨"| E["交付"]\n```',
      '### 小标题：代码块',
      '```ts\nexport const radius = { R3: 3.2, R: 2.75, M: 2.25 }\n```',
      '---',
      '> 引用块：双阶只给本来就有体积的物件。',
      '> [!IMPORTANT]\n> **破局思路**：没写标题的提示框，上方不该空一行。',
    ].join('\n\n'),
  }
const config = defaultConfig()
config.vaultPath = 'D:/演示收藏库'
config.domains.unshift({ id: 1, name: '学习阅读' })
createApp({
  setup() {
    useAppearance(() => config)
  },
  render: () => [
    h(TitleBar, { page: 'home', onlySettings: false }),
    h(ConfirmPage, {
      config,
      job: reactive(job),
      existingTags: SAMPLE_EXISTING_TAGS,
    }),
  ],
}).mount('#app')

if (query.has('crop'))
  void nextTick(() =>
    setTimeout(() => document.querySelector<HTMLButtonElement>('.pic-tools [aria-label=调整裁剪]')?.click(), 500),
  )
if (query.has('source')) {
  void nextTick(() => {
    document.querySelector<HTMLButtonElement>('.tab')?.click()
    if (query.has('link'))
      setTimeout(
        () => document.querySelectorAll<HTMLElement>('.tiptap > ul')[1]?.querySelector<HTMLElement>('li p')?.click(),
        800,
      )
  })
}
// ?savefail=1 模拟收藏库文件夹找不到时点保存，看失败提示框；再加 &closed=1 关掉提示框，看按钮上方那一行
if (query.has('savefail')) {
  Object.assign(window, {
    __TAURI_INTERNALS__: { invoke: () => Promise.reject('收藏库文件夹“D:\\笔记\\收藏库”找不到了，请重新选择') },
  })
  setTimeout(() => {
    document.querySelector<HTMLButtonElement>('.action-row .btn-primary')?.click()
    if (query.has('closed'))
      setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), 300)
  }, 600)
}
