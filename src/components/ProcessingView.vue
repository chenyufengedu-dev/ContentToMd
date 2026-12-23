<script setup lang="ts">
// 处理中 / 失败（设计稿：设计稿/处理状态和设置页/定稿-处理中-*.webp）。
// 左边一个缩略图大小的预览框：整理前是笔记骨架加一道很淡的光泽；整理时 AI 生成的文字一个字一个字打出来，
// 骨架被文字挤下去。右边是文件信息和步骤：已完成绿色虚线小圆环，进行中灰色虚线小圆环在转，没开始的不转
import { vPress } from './pressFeedback'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import FileTypeIcon from './FileTypeIcon.vue'
import CopyErrorButton from './CopyErrorButton.vue'
import { Check, X } from './icons'
import { kindOfName, type FileKind } from './fileKind'
import { canUseOriginal, COST_MISSED, type Job, STEP_LABELS } from '../core/pipeline'
import { canRetry as canRetryError, type ErrorCode } from '../core/errors'

const props = defineProps<{
  job: Job
  failed: boolean
  customPromptFailed?: boolean
  summary: { name: string; info: string[] }
  error: { code?: ErrorCode; message: string; detail?: string } | null
  now: number
  /** 预计要等多久 */
  wait?: string | null
}>()
const emit = defineEmits<{
  cancel: []
  retry: []
  retryDefault: []
  editPrompt: []
  useOriginal: []
  back: []
  goSettings: []
}>()

/** 右边文件那一行的小图标：图片、文字类按文件名认，音频、视频各一个 */
const fileKind = computed<FileKind>(() =>
  props.job.images
    ? 'image'
    : props.job.type === '音频'
      ? 'audio'
      : props.job.type === '视频'
        ? 'video'
        : kindOfName(props.job.fileName),
)

// ---- 打字机：显示的字数追着 AI 已生成的字数走，匀速约每秒 25 字，看得清、有“正在写”的感觉；落后超过 800 字才加快，免得和真实进度差太远 ----
const shown = ref(0)
const target = computed(() => props.job.preview ?? '')
let timer: number | undefined
watch(
  target,
  (t) => {
    if (t.length < shown.value) shown.value = 0 // 重试时重新开始
    if (timer === undefined && shown.value < t.length) timer = window.setInterval(tick, 40)
  },
  { immediate: true },
)
function tick() {
  const left = target.value.length - shown.value
  if (left <= 0) {
    clearInterval(timer)
    timer = undefined
    return
  }
  shown.value += left > 800 ? Math.ceil(left / 80) : 1
}
onBeforeUnmount(() => clearInterval(timer))
/** 从第一个字一直往下打；框满了旧的行往上移出去（见 .typing 的样式），开头不会被换掉 */
const typed = computed(() => target.value.slice(0, shown.value))
/** 字多到框放不下时，顶部才渐隐（字少时第一行不能被淡掉） */
const typingEl = ref<HTMLElement>()
const overflowing = ref(false)
watch(typed, () =>
  nextTick(() => {
    const el = typingEl.value
    overflowing.value = !!el && el.scrollHeight > el.clientHeight + 1
  }),
)

/** 骨架：两三组“小标题 + 几行段落”，宽度是占框宽的比例 */
const SKELETON = [
  [38, 94, 86, 58],
  [30, 94, 78, 90, 46],
  [34, 92, 72, 84],
  [28, 90, 64],
]

/** 失败时后面没开始的步骤不显示，免得像是还会继续 */
const visibleSteps = computed(() => {
  const at = props.job.steps.findIndex((s) => s.status === 'failed')
  return props.failed && at >= 0 ? props.job.steps.slice(0, at + 1) : props.job.steps
})
const isAuthError = computed(() => props.error?.code === 'auth')
const canRetry = computed(() => canRetryError(props.error?.code))
const originalReady = computed(() => canUseOriginal(props.job))
// ---- 等得比较久：45 秒没有新文字、也没有换步骤时说明一句 ----
const SLOW_MS = 45_000
const progress = computed(() =>
  [props.job.preview?.length ?? 0, ...props.job.steps.map((s) => `${s.status}${s.note ?? ''}`)].join('|'),
)
const lastProgress = ref(props.now)
watch(progress, () => (lastProgress.value = props.now))
const slow = computed(() => !props.failed && props.now - lastProgress.value > SLOW_MS)

/** 读屏软件听到的进度：只在换步骤时播报，不跟着秒数变 */
const announced = computed(() => {
  const step = props.job.steps.find((s) => s.status === 'running' || s.status === 'failed')
  if (!step) return ''
  return step.status === 'failed' ? `${STEP_LABELS[step.id]}失败` : `正在${STEP_LABELS[step.id]}`
})

function stepText(step: Job['steps'][number]) {
  if (step.status === 'failed') return '失败'
  if (step.status !== 'running' && step.status !== 'done') return ''
  const seconds = step.startedAt ? Math.max(0, Math.round(((step.endedAt ?? props.now) - step.startedAt) / 1000)) : 0
  if (step.status === 'done' && (step.id === 'extract' || step.id === 'transcribe') && step.note) return step.note
  if (step.status === 'done') return `用时 ${seconds} 秒`
  return [step.startedAt ? `已用时 ${seconds} 秒` : '', step.note].filter(Boolean).join('，')
}
function parts(step: Job['steps'][number]) {
  return stepText(step)
    .split(/(\d+)/)
    .map((text) => ({ text, digits: /^\d+$/.test(text) }))
}
</script>

<template>
  <div class="proc">
    <!-- 左：预览框 -->
    <div class="frame note-preview-frame">
      <div class="sheet note-preview-sheet">
        <div v-if="typed" ref="typingEl" class="typing" :class="{ overflowing }">
          <p class="typed">{{ typed }}<span v-if="!failed" class="caret" /></p>
        </div>
        <div class="skeleton" :class="{ shimmer: !failed }" aria-hidden="true">
          <div v-for="(g, i) in SKELETON" :key="i" class="sk-group">
            <span v-for="(w, j) in g" :key="j" :class="j === 0 ? 'sk-h' : 'sk-l'" :style="{ width: `${w}%` }" />
          </div>
        </div>
      </div>
    </div>

    <!-- 右：文件和步骤 -->
    <div class="status">
      <div class="file">
        <FileTypeIcon class="file-icon" :kind="fileKind" :size="16" />
        <span class="file-name">{{ summary.name }}</span>
        <span class="file-info"
          ><span v-for="part in summary.info" :key="part">{{ part }}</span></span
        >
      </div>

      <p class="announce" role="status">{{ announced }}</p>
      <ol class="steps">
        <li v-for="s in visibleSteps" :key="s.id" class="step" :class="s.status">
          <Check
            v-if="s.status === 'done'"
            class="mark"
            :size="14"
            role="img"
            aria-label="已完成"
            aria-hidden="false"
          />
          <X v-else-if="s.status === 'failed'" class="mark" :size="14" />
          <svg v-else class="ring" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6" />
            <path
              v-if="s.status === 'running'"
              d="M8 2a6 6 0 0 1 6 6"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
            />
          </svg>
          <span class="step-name">{{ s.status === 'running' ? `正在${STEP_LABELS[s.id]}` : STEP_LABELS[s.id] }}</span>
          <span class="step-time">
            <template v-for="(part, index) in parts(s)" :key="index">
              <span v-if="part.digits" class="counter" :aria-label="part.text">
                <span
                  v-for="(digit, position) in part.text"
                  :key="part.text.length - position"
                  class="wheel"
                  aria-hidden="true"
                >
                  <Transition name="roll"
                    ><span :key="digit">{{ digit }}</span></Transition
                  >
                </span>
              </span>
              <template v-else>{{ part.text }}</template>
            </template>
          </span>
        </li>
      </ol>

      <template v-if="failed && error">
        <!-- 失败：在原来提示语的位置只写一行原因，不加底色；怎么办交给按钮 -->
        <p class="hint fail-reason">
          {{
            customPromptFailed
              ? '模型返回的内容无法保存为笔记。你可以检查自定义指令，或用系统默认指令重试。'
              : error.message
          }}
          <CopyErrorButton v-if="error.detail" :detail="error.detail" />
        </p>
        <p v-if="job.costMissed" class="hint">{{ COST_MISSED }}</p>
        <div class="buttons">
          <template v-if="customPromptFailed">
            <button v-press class="soft" @click="emit('editPrompt')">编辑指令</button>
            <button v-press="'tactile'" class="primary" @click="emit('retryDefault')">用默认指令重试</button>
          </template>
          <button v-else-if="isAuthError" v-press="'tactile'" class="primary" @click="emit('goSettings')">
            去设置
          </button>
          <button v-else-if="canRetry" v-press="'tactile'" class="primary" @click="emit('retry')">重试</button>
          <button
            v-if="originalReady"
            v-press
            :class="canRetry || isAuthError ? 'soft' : 'primary'"
            @click="emit('useOriginal')"
          >
            先用原文
          </button>
          <button v-press :class="canRetry || isAuthError || originalReady ? 'soft' : 'primary'" @click="emit('back')">
            返回修改
          </button>
        </div>
      </template>
      <template v-else>
        <p v-if="wait" class="hint wait-hint">{{ wait }}</p>
        <p class="hint wait-hint">完成后可编辑并保存。</p>
        <p v-if="slow" class="hint wait-hint" role="status">服务响应较慢，仍在等待。</p>
        <div class="buttons">
          <button v-press class="soft" @click="emit('cancel')">取消</button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.proc {
  display: flex;
  gap: var(--sp-6);
  align-items: stretch;
  padding: var(--sp-6);
  background: var(--card);
  border-radius: var(--panel-radius);
  box-shadow: var(--shadow-card);
}

/* ---- 预览框：一圈厚而淡的灰边，像缩略图的相框 ---- */
.sheet {
  gap: var(--sp-4);
}
/* 打出来的字：框满后贴着底部，旧的行往上移出去，顶部渐隐 */
.typing {
  flex: 0 0 auto; /* 文字不让位，下面的骨架让位 */
  max-height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  overflow: hidden;
}
.typing.overflowing {
  mask-image: linear-gradient(to bottom, transparent, #000 24px);
}
.typed {
  flex: none;
  margin: 0;
  font-size: var(--fs-sm);
  line-height: 1.8;
  color: var(--fg);
  white-space: pre-line;
}
.caret {
  display: inline-block;
  width: 1px;
  height: 1em;
  margin-left: 2px;
  vertical-align: -2px;
  background: var(--fg-strong);
  animation: blink 1s steps(1) infinite;
}
@keyframes blink {
  50% {
    opacity: 0;
  }
}
.skeleton {
  flex: 1 1 0;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
  overflow: hidden;
  /* 越往下越淡 */
  mask-image: linear-gradient(to bottom, #000 65%, transparent);
}
.sk-group {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.sk-h,
.sk-l {
  display: block;
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--hover);
}
.sk-h {
  height: 10px;
  background: var(--line);
}
.sk-l {
  height: 7px;
}
.counter {
  display: inline-flex;
  vertical-align: bottom;
  font-variant-numeric: tabular-nums;
}
.wheel {
  display: inline-grid;
  overflow: hidden;
}
.wheel > span {
  grid-area: 1/1;
}
@media (prefers-reduced-motion: no-preference) {
  .roll-enter-active,
  .roll-leave-active {
    transition: transform 220ms ease-out;
  }
  .roll-enter-from {
    transform: translateY(100%);
  }
  .roll-leave-to {
    transform: translateY(-100%);
  }
  .skeleton {
    container-type: inline-size;
  }
  .shimmer :is(.sk-h, .sk-l) {
    position: relative;
    overflow: hidden;
  }
  .shimmer :is(.sk-h, .sk-l)::after {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 44cqw;
    background: linear-gradient(100deg, transparent, color-mix(in srgb, var(--fg) 10%, transparent), transparent);
    animation: sweep 2.4s ease-in-out infinite;
  }
}
@keyframes sweep {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(100cqw);
  }
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ---- 右：文件和步骤 ---- */
.status {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center; /* 右边的文字和按钮整体在竖直方向上居中 */
}
.file {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  column-gap: var(--sp-2);
  row-gap: 2px;
}
.file-icon {
  color: var(--muted);
}
.file-name {
  font-size: var(--fs-lg);
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 元信息和图标左对齐 */
.file-info {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  column-gap: var(--sp-2);
  font-size: var(--fs-sm);
  color: var(--muted);
}
.steps {
  margin: var(--sp-5) 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}
.step {
  display: grid;
  grid-template-columns: 14px max-content 1fr;
  align-items: center;
  gap: var(--sp-2);
  color: var(--faint);
}
.announce {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
}
.ring {
  width: 14px;
  height: 14px;
}
.ring circle {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-dasharray: 2.2 2.5;
}
.step-time {
  margin-left: var(--sp-2);
  font-size: var(--fs-sm);
  color: var(--faint);
}
.step.done {
  color: var(--ok);
}
.step.running {
  color: var(--fg-strong);
}
.step.running .ring circle {
  opacity: 0.5;
}
.step.running .ring {
  color: var(--muted);
  animation: spin 2.4s linear infinite;
}
.step.failed {
  color: var(--err);
}
.step.failed .step-time {
  color: var(--err);
}
.hint {
  margin: var(--sp-3) 0 0;
  font-size: var(--fs-sm);
  color: var(--faint);
}
.wait-hint {
  font-size: var(--fs-xs);
}
.fail-reason {
  color: var(--err);
}
.hint + .hint {
  margin-top: var(--sp-1);
}
/* 按钮紧跟在提示语下面 */
.buttons {
  margin-top: var(--sp-4);
  display: flex;
  gap: var(--sp-2);
}
.buttons button {
  height: var(--h-xs);
  padding: 0 var(--px-sm);
  font-size: var(--fs-sm);
}
.soft {
  border: 0;
  background: var(--hover);
}
.soft:hover:not(:disabled) {
  background: var(--line);
}
</style>
