<script setup lang="ts">
// 设置页最下面“关于”卡片的内容，放在 SettingCard 里：
// 收起时一行：小图标、软件名、版本号，右边作者和链接；
// 展开时左右两栏：左边图标和软件名并排（羽毛笔写出 M，接着写出软件名），右边介绍、链接、版本和开源致谢。
// 每次展开都在卡片展开动画结束后写一遍；点左边的图标或软件名重播；系统开了“减少动态效果”时直接显示写好的样子。
// 动画数据在 about-art.json，计算在 aboutWriting.ts，书写过程（和首次引导共用）在 writingStage.ts。
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import art from '../assets/about-art.json'
import { appVersion, openLink } from '../shell/tauri'
import { useUpdate } from './useUpdate'
import { toast } from './useToast'
import { ChevronRight, Github, Link2, MessageCircleMore, User } from './icons'
import FeedbackDialog from './FeedbackDialog.vue'
import { GITHUB_URL } from '../core/projectInfo'
import { TIMELINE } from './aboutWriting'
import { writingPlayer, LETTER_STROKES, reduceMotion } from './writingStage'

const props = defineProps<{ open: boolean }>()

const AUTHOR = 'Caraxes'
const BLOG_URL = 'https://chenyu-blog.vercel.app/'
/** 用到的主要开源项目、许可证和仓库地址（地址取自各依赖自己声明的 repository） */
const CREDITS = [
  { name: '思源黑体（Noto Sans SC）', license: 'SIL OFL 1.1', url: 'https://github.com/notofonts/noto-cjk' },
  { name: 'Tauri', license: 'MIT / Apache-2.0', url: 'https://github.com/tauri-apps/tauri' },
  { name: 'Vue', license: 'MIT', url: 'https://github.com/vuejs/core' },
  { name: 'Tiptap', license: 'MIT', url: 'https://github.com/ueberdosis/tiptap' },
  { name: 'pdf.js', license: 'Apache-2.0', url: 'https://github.com/mozilla/pdf.js' },
  { name: 'mammoth', license: 'BSD-2-Clause', url: 'https://github.com/mwilliamson/mammoth.js' },
  { name: 'zod', license: 'MIT', url: 'https://github.com/colinhacks/zod' },
  { name: 'Motion', license: 'MIT', url: 'https://github.com/motiondivision/motion' },
  { name: 'Lucide', license: 'ISC', url: 'https://github.com/lucide-icons/lucide' },
  { name: 'trash', license: 'MIT', url: 'https://github.com/ArturKovacs/trash' },
  { name: 'gray_matter', license: 'MIT', url: 'https://github.com/the-alchemists-of-arland/gray-matter-rs' },
]
/** 项目仓库入口始终保留，是否开放 Issues 反馈由反馈窗判断。 */
const LINKS = [
  { key: 'author', icon: User, text: AUTHOR, url: '' },
  { key: 'blog', icon: Link2, text: '个人博客', url: BLOG_URL },
  { key: 'github', icon: Github, text: 'GitHub', url: GITHUB_URL },
]

const version = ref('')
const updates = useUpdate()
const checking = ref(false)
watch(
  () => props.open,
  (open) => {
    if (open) void updates?.check(true)
  },
  { immediate: true },
)
async function checkVersion() {
  if (!updates || checking.value) return
  checking.value = true
  try {
    const result = await updates.check()
    if (result === 'available') updates.open()
    else if (result === 'latest') toast('已是最新版本。')
    else toast('检查更新失败，请点击版本号重试。', { kind: 'error' })
  } finally {
    checking.value = false
  }
}
const showFeedback = ref(false)
const showCredits = ref(false)
const creditsMounted = ref(false)
const creditsEl = ref<HTMLElement>()
let creditsAnim: Animation | null = null
let creditsRun = 0
/** 目标状态立即切换；离场节点等动画结束再移除，允许中途反向。 */
async function toggleCredits() {
  const id = ++creditsRun
  const current = creditsEl.value
  const height = current?.getBoundingClientRect().height ?? 0
  const opacity = current ? getComputedStyle(current).opacity || '1' : '0'
  creditsAnim?.cancel()
  creditsAnim = null
  const opening = !showCredits.value
  showCredits.value = opening
  if (opening) creditsMounted.value = true
  await nextTick()
  if (id !== creditsRun) return
  const el = creditsEl.value
  if (!el || reduceMotion()) {
    creditsMounted.value = opening
    return
  }
  creditsAnim = el.animate(
    [
      { height: `${height}px`, opacity },
      { height: opening ? `${el.scrollHeight}px` : '0px', opacity: opening ? 1 : 0 },
    ],
    { duration: 260, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  )
  creditsAnim.onfinish = () => {
    if (id !== creditsRun) return
    creditsAnim = null
    creditsMounted.value = opening
  }
}
function resetCredits() {
  creditsRun++
  creditsAnim?.cancel()
  creditsAnim = null
  showCredits.value = false
  creditsMounted.value = false
}
appVersion()
  .then((v) => (version.value = v))
  .catch(() => {
    // 浏览器预览里没有外壳，读不到版本号就不显示
  })

async function visit(url: string) {
  try {
    await openLink(url)
  } catch (e) {
    toast(String(e), { kind: 'error' })
  }
}

// ---- 书写动画 ----
const stage = ref<HTMLElement>()
let player: ReturnType<typeof writingPlayer> | undefined

let run = 0
/** 展开时：先停在起笔帧，等卡片展开动画结束再写；收起时停下 */
watch(
  () => props.open,
  async (open) => {
    const focused = document.activeElement
    const focusKey =
      focused instanceof HTMLAnchorElement && focused.closest('.brief') ? focused.dataset.aboutLink : undefined
    const id = ++run
    player?.stop()
    player = undefined
    resetCredits()
    if (!open) return
    await nextTick()
    if (id !== run || !stage.value) return
    player = writingPlayer(stage.value, 'about-l', TIMELINE)
    const card = stage.value.closest('[data-card]')
    const entering = card?.getAnimations({ subtree: true }) ?? []
    // 介绍随卡片入场，重播时不影响右侧内容。
    stage.value.querySelectorAll<HTMLElement>('[data-fade]').forEach((el, i) => {
      el.style.opacity = '1'
      if (!focusKey && !reduceMotion()) {
        el.animate(
          [
            { opacity: 0, transform: 'translateY(6px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 320, delay: 100 + i * 90, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'backwards' },
        )
      }
    })
    if (focusKey) {
      // 两态节点会替换，把键盘焦点交还同名入口，右栏保持可见。
      const link = [...stage.value.querySelectorAll<HTMLAnchorElement>('[data-about-link]')].find(
        (el) => el.dataset.aboutLink === focusKey,
      )
      link?.focus({ preventScroll: true })
    }
    if (entering.length) await Promise.allSettled(entering.map((a) => a.finished))
    if (id === run) player.play()
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  run++
  resetCredits()
  player?.stop()
})
</script>

<template>
  <!-- 收起：一行 -->
  <div v-if="!open" class="brief">
    <span class="lockup small">
      <svg class="mark" viewBox="150 100 815 1050" aria-hidden="true">
        <path v-for="(p, i) in art.m" :key="`m${i}`" :d="p.d" :transform="`translate(${p.x},${p.y})`" />
        <path v-for="(p, i) in art.pen" :key="`p${i}`" :d="p.d" :transform="`translate(${p.x},${p.y})`" />
      </svg>
      <svg class="name" viewBox="0 0 17430 2900" role="img" aria-label="ContentToMd">
        <path v-for="(L, i) in art.letters" :key="i" :d="L.outline" />
      </svg>
    </span>
    <button
      v-if="version"
      type="button"
      class="ver"
      :class="{ 'update-entry': updates?.update.value }"
      :title="checking ? '正在检查更新…' : '检查更新'"
      :aria-label="checking ? '正在检查更新' : '检查更新，当前版本 ' + version"
      :aria-busy="checking"
      @click.stop="checkVersion"
    >
      <span>v{{ version }}</span>
    </button>
    <ul class="links" aria-label="作者与链接">
      <li v-for="l in LINKS" :key="l.key" class="link">
        <component :is="l.icon" :size="16" outline aria-hidden="true" />
        <a v-if="l.url" :data-about-link="l.key" :href="l.url" @click.stop.prevent="visit(l.url)">{{ l.text }}</a>
        <span v-else>{{ l.text }}</span>
      </li>
    </ul>
  </div>

  <!-- 展开：左边图标和软件名书写，右边信息 -->
  <div v-else ref="stage" class="full">
    <button
      class="lockup big"
      type="button"
      aria-label="ContentToMd，点击重播书写动画"
      @click.stop="player?.play(true)"
    >
      <span class="pair">
        <svg class="mark" viewBox="150 100 815 1050" aria-hidden="true">
          <defs>
            <mask id="about-ink" maskUnits="userSpaceOnUse" x="300" y="830" width="700" height="350">
              <polygon data-about="ink-poly" class="ink ink-m" points="" />
              <circle data-about="ink-cap" class="ink" r="0" />
            </mask>
          </defs>
          <g data-about="m" mask="url(#about-ink)">
            <path v-for="(p, i) in art.m" :key="i" :d="p.d" :transform="`translate(${p.x},${p.y})`" />
          </g>
          <g data-about="pen">
            <path v-for="(p, i) in art.pen" :key="i" :d="p.d" :transform="`translate(${p.x},${p.y})`" />
          </g>
        </svg>
        <svg class="name" viewBox="0 0 17430 2900" aria-hidden="true">
          <defs>
            <mask
              v-for="(L, i) in art.letters"
              :id="`about-l${i}`"
              :key="i"
              maskUnits="userSpaceOnUse"
              :x="L.box[0] - 150"
              :y="L.box[1] - 150"
              :width="L.box[2] + 300"
              :height="L.box[3] + 300"
            >
              <g v-for="(_, k) in LETTER_STROKES[i]" :key="k" :data-stroke="`${i}-${k}`">
                <polygon class="ink" points="" />
                <circle class="ink" r="0" />
              </g>
            </mask>
          </defs>
          <g v-for="(L, i) in art.letters" :key="i" :data-letter="i" :mask="`url(#about-l${i})`">
            <path :d="L.outline" />
          </g>
        </svg>
      </span>
    </button>
    <div class="info">
      <p class="tag" data-fade>把值得收藏的内容，整理成自己的笔记。</p>
      <ul class="links" data-fade aria-label="作者与链接">
        <li v-for="l in LINKS" :key="l.key" class="link">
          <component :is="l.icon" :size="16" outline aria-hidden="true" />
          <a v-if="l.url" :data-about-link="l.key" :href="l.url" @click.stop.prevent="visit(l.url)">{{ l.text }}</a>
          <span v-else>{{ l.text }}</span>
        </li>
        <li class="link">
          <MessageCircleMore :size="16" outline aria-hidden="true" />
          <button class="feedback-link" data-about-link="feedback" @click.stop="showFeedback = true">反馈问题</button>
        </li>
      </ul>
      <p class="meta" data-fade>
        <button
          v-if="version"
          type="button"
          class="ver"
          :class="{ 'update-entry': updates?.update.value }"
          :title="checking ? '正在检查更新…' : '检查更新'"
          :aria-label="checking ? '正在检查更新' : '检查更新，当前版本 ' + version"
          :aria-busy="checking"
          @click.stop="checkVersion"
        >
          <span>v{{ version }}</span>
        </button>
        <button type="button" class="credits-btn" :aria-expanded="showCredits" @click.stop="toggleCredits">
          开源致谢<ChevronRight class="chev" :class="{ on: showCredits }" :size="14" aria-hidden="true" />
        </button>
      </p>
      <p
        v-if="creditsMounted"
        ref="creditsEl"
        class="credits"
        :inert="showCredits ? undefined : true"
        :aria-hidden="!showCredits"
      >
        <a v-for="c in CREDITS" :key="c.name" :href="c.url" @click.stop.prevent="visit(c.url)"
          >{{ c.name }}（{{ c.license }}）</a
        >
      </p>
    </div>
  </div>
  <FeedbackDialog v-if="showFeedback" :version="version" @close="showFeedback = false" />
</template>

<style scoped>
/* ---- 图标加软件名（两种状态共用） ---- */
.lockup {
  display: inline-flex;
  align-items: center;
  color: var(--primary);
}
.lockup svg {
  display: block;
  overflow: visible;
}
.lockup path {
  fill: currentColor;
}
.mark path {
  stroke: currentColor;
  stroke-width: 9;
  stroke-linejoin: round;
}

/* ---- 收起 ---- */
.brief {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  min-height: 100%;
}
.small {
  gap: var(--sp-2);
}
.small .mark {
  width: 20px;
  height: 26px;
}
.small .name {
  width: 108px;
  height: 18px;
}
.ver {
  padding: 1px var(--sp-2);
  font-size: var(--fs-xs);
  color: var(--muted);
  background: var(--hover);
  border-radius: var(--radius-pill);
  white-space: nowrap;
}
button.ver {
  height: auto;
  border: 0;
  position: relative;
}
button.ver:hover:not(:disabled),
button.ver[aria-busy='true'] {
  color: var(--accent);
}
button.ver[aria-busy='true'] {
  cursor: progress;
}
button.ver[aria-busy='true']::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  margin: -6px 0 0 -6px;
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  border: 2px solid var(--accent-soft);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: check-version 800ms linear infinite;
}
button.ver[aria-busy='true'] span {
  visibility: hidden;
}
@keyframes check-version {
  to {
    transform: rotate(1turn);
  }
}
@media (prefers-reduced-motion: reduce) {
  button.ver[aria-busy='true']::before {
    animation: none;
  }
}

.meta button.ver {
  background: transparent;
  padding: 0;
}
button.ver.update-entry {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  padding: 0;
  border-radius: 0;
  background: transparent;
  line-height: 1.4;
}
.ver.update-entry::after {
  position: static;
  align-self: center;
  flex: none;
  transform: translateY(-1px);
}
.brief .links {
  margin-left: auto;
}

/* ---- 链接（两种状态共用）：灰色图标加文字，悬停变强调色 ---- */
.links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-5);
  margin: 0;
  padding: 0;
  list-style: none;
}
.link {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-md);
  color: var(--muted);
}
.link a,
.feedback-link {
  color: inherit;
  text-decoration: none;
}
.feedback-link {
  height: auto;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
}
.feedback-link:hover:not(:disabled) {
  background: none;
}
.link:has(a:hover),
.link:has(.feedback-link:hover) {
  color: var(--accent);
}

/* ---- 展开 ---- */
.full {
  display: flex;
  align-items: stretch; /* 分隔线撑满整个内容高度 */
}
.big {
  flex: none;
  gap: var(--sp-4);
  /* 起笔时羽毛笔在 M 的起点，比写完时偏左约 35px，左边留出这段距离 */
  padding: 0 var(--sp-7);
  border: 0;
  height: auto; /* 不用全局按钮的固定高度，跟着内容撑满，分隔线才能到底 */
  border-right: 1px solid var(--line);
  border-radius: 0;
  background: transparent;
  cursor: pointer;
}
/* 图标和软件名不是普通操作按钮，不用全局按钮的悬停底块 */
.big:hover:not(:disabled),
.big:active:not(:disabled) {
  background: transparent;
  box-shadow: none;
}
.big:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: var(--sp-1);
}
.pair {
  display: inline-flex;
  align-items: center; /* 和图标上下居中；图标的重心在下方的 M，名字再往下挪一点 */
  gap: var(--sp-4);
}
.big .mark {
  width: 48px;
  height: 62px;
}
.big .name {
  width: 168px;
  height: 28px;
  margin-top: var(--sp-2);
}
.ink {
  fill: #fff; /* 遮罩里白色＝露出，不是界面颜色 */
  stroke: #fff;
  stroke-width: 10;
  stroke-linejoin: round;
}
.ink-m {
  /* 覆盖原M描边及抗锯齿边缘；仍由原轮廓限定实际墨迹。 */
  stroke-width: 40;
}
.info {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: var(--sp-3);
  min-width: 0;
  padding-left: var(--sp-7);
}
.tag,
.meta,
.credits {
  margin: 0;
}
.tag {
  font-size: var(--fs-md);
  color: var(--muted);
}
.meta {
  display: flex;
  align-items: center;
  gap: var(--sp-6);
  font-size: var(--fs-sm);
  color: var(--muted);
}
.credits-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  height: auto; /* 不用全局按钮的固定高度，否则这一行比上面几行间距大 */
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.credits-btn:focus {
  outline: none;
}
.credits-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.credits-btn:hover:not(:disabled) {
  background: transparent;
  color: var(--accent);
}
.chev {
  transition: transform var(--ease);
}
.chev.on {
  transform: rotate(90deg);
}
.credits {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-1) var(--sp-4);
  font-size: var(--fs-xs);
  line-height: 1.7;
  color: var(--muted);
  overflow: hidden; /* 展开动画时高度从 0 长出来，内容不溢出 */
}
.credits a {
  color: inherit;
  text-decoration: none;
}
.credits a:hover {
  color: var(--accent);
}
</style>
