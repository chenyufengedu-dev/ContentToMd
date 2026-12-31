<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { isServiceConfigured, notesRoot, SERVICE_LABELS, type Config, type ServiceKind } from '../core/config'
import { DEFAULT_PROMPTS, resolvePrompts } from '../core/defaultPrompts'
import { AppError, describeError } from '../core/errors'
import { toAiDataUrls, readPixels } from '../core/image'
import { organizeModes, organizePlan, organizeJob, type OrganizeSource } from '../core/organize'
import { runJob, type Job } from '../core/pipeline'
import type { Mode, NoteMode, Prompts } from '../core/note'
import { readVideoFrames } from '../core/videoFrames'
import { audioInput } from '../shell/audioInput'
import { appendUsage, httpFetch, readVideoAttachment } from '../shell/tauri'
import { MODE_ICONS } from './modeIcons'
import { ModeRefine, LoaderCircle, X } from './icons'
import { vPress } from './pressFeedback'

const props = defineProps<{
  source: OrganizeSource
  current: NoteMode
  config: Config
  prompts?: Prompts
  tags: string[]
  active: boolean
  blocked: boolean
}>()
const emit = defineEmits<{
  result: [job: Job, original: string]
  transcribed: [text: string]
  busy: [value: boolean]
  configure: [ServiceKind[]]
}>()
const choices = computed(() => organizeModes(props.source))
const selected = ref<Mode>(
  choices.value.find((m) => m === props.current) ?? (props.source.type === '图片' ? '视觉收藏' : '要点提炼'),
)
const includeFrames = ref(false)
const includeText = ref(false)
const plan = computed(() =>
  organizePlan(props.source, selected.value, { frames: includeFrames.value, text: includeText.value }),
)
const missing = computed(() => plan.value.services.filter((k) => !isServiceConfigured(props.config.services[k])))
const empty = computed(() => {
  const p = plan.value
  return !p.original.trim() && !p.media && !p.images.length
})
const issue = computed(() => {
  if (empty.value) return '请先补充正文。'
  return missing.value.length ? '未配置' + missing.value.map((k) => SERVICE_LABELS[k]).join('、') : ''
})
// 正文变化后要重新选择，监听素材引用以免每次打字都读取补充文字。
watch(
  () => props.source,
  () => {
    includeText.value = false
  },
)
const trigger = ref<HTMLButtonElement>()
const popup = ref<HTMLElement>()
const open = ref(false)
const visible = computed(() => open.value && props.active)
const message = ref('')
const progress = ref('')
const position = ref({})
function chooseMode(mode: Mode) {
  selected.value = mode
  message.value = ''
}
function place() {
  const el = trigger.value,
    box = popup.value
  if (!el || !box) return
  const anchor = el.getBoundingClientRect()
  const paper = el.closest('.paper')?.getBoundingClientRect()
  const min = (paper?.top ?? 0) + 8,
    max = (paper?.bottom ?? innerHeight) - 8
  if (anchor.bottom < min || anchor.top > max) {
    if (anchor.height) close()
    return
  }
  const height = Math.min(box.offsetHeight, max - min)
  const above = anchor.top - height - 6
  const below = anchor.bottom + 6
  const top = below + height <= max ? below : above >= min ? above : Math.max(min, max - height)
  position.value = {
    left: Math.max((paper?.left ?? 0) + 8, anchor.right - box.offsetWidth) + 'px',
    top: top + 'px',
    maxHeight: max - min + 'px',
  }
}
function close(focus = false) {
  open.value = false
  message.value = ''
  if (focus) trigger.value?.focus({ preventScroll: true })
}
function outside(e: Event) {
  if (e.target instanceof Node && !popup.value?.contains(e.target) && !trigger.value?.contains(e.target)) close()
}
function escape(e: KeyboardEvent) {
  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault()
    close(true)
  }
}
watch(
  visible,
  (on, _, cleanup) => {
    if (!on) return
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    if (popup.value) observer?.observe(popup.value)
    place()
    popup.value?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true })
    cleanup(() => {
      observer?.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    })
  },
  { flush: 'post' },
)
watch(
  () => props.blocked,
  (blocked) => {
    if (blocked) {
      close()
      cancel()
    }
  },
)
let running: AbortController | undefined
let partial: Pick<Job, 'chunkStarts' | 'transcribedChunks' | 'timing'> | undefined
function cancel() {
  if (!running) return
  running.abort()
  running = undefined
  progress.value = ''
  emit('busy', false)
  if (!props.blocked) {
    open.value = true
    message.value = '已取消整理，原笔记已保留。'
  }
}
onBeforeUnmount(() => running?.abort())
async function start() {
  if (running || props.blocked || !visible.value || empty.value || !choices.value.includes(selected.value)) return
  if (missing.value.length) {
    message.value = ''
    emit('configure', missing.value)
    return
  }
  const p = plan.value
  const job = organizeJob(p)
  if (p.transcribe && partial) Object.assign(job, { ...partial, transcribedChunks: partial.transcribedChunks?.slice() })
  const controller = new AbortController()
  running = controller
  const signal = controller.signal
  const config = props.config
  const root = notesRoot(config)
  close()
  progress.value = p.media ? '读取原文件…' : p.images.length ? '读取原图…' : '正在整理…'
  emit('busy', true)
  let succeeded = false
  try {
    let file: File | null = null
    if (p.media) {
      const blob = await readVideoAttachment(root, p.media, signal).catch(() => {
        throw new AppError('decode', '无法读取原文件，请检查收藏库附件。')
      })
      signal.throwIfAborted()
      file = new File([blob], p.media.split('/').at(-1) ?? '', { type: blob.type })
    }
    const frames = p.frames ? file : null
    const audio = audioInput(p.transcribe ? file : null, p.type, signal)
    let completed = false
    const onUpdate = () => {
      if (signal.aborted) return
      const current = job.steps.find((s) => s.status === 'running')
      progress.value =
        current?.id === 'transcribe'
          ? '正在转写…'
          : current?.id === 'extract'
            ? '读取声音…'
            : (current?.note ?? '正在整理…')
      // 每次进入下一段转写时保留已完成的片段。取消后，旧任务不得再改写重试用的数据。
      if (p.transcribe && job.transcribedChunks?.length)
        partial = {
          chunkStarts: job.chunkStarts?.slice(),
          transcribedChunks: [...job.transcribedChunks],
          timing: job.timing?.slice(),
        }
      if (
        p.transcribe &&
        !completed &&
        job.transcript?.trim() &&
        job.steps.some((s) => s.id === 'transcribe' && s.status === 'done')
      ) {
        completed = true
        partial = undefined
        emit('transcribed', job.transcript)
      }
    }
    await runJob(job, {
      config,
      prompts: resolvePrompts(props.prompts ?? DEFAULT_PROMPTS, config),
      existingTags: props.tags,
      fetch: httpFetch,
      ...audio,
      cancel: signal,
      toAiUrls: toAiDataUrls,
      readPixels,
      readVideoFrames: frames ? (cancel, mode, range) => readVideoFrames(frames, cancel, mode, range) : undefined,
      onUpdate,
      onUsage: (record) => void appendUsage(record).catch(() => {}),
    })
    signal.throwIfAborted()
    // 新增页可在空画面时手动截图，编辑已有笔记时不能拿补充文字冒充整理结果。
    const noFrames = p.type === '视频' && p.mode === '视觉收藏' && !job.frameTimes?.length
    if (noFrames || !job.draft?.body.trim()) throw new AppError('no_text', '没有可用的整理结果，请换一种整理方式。')
    succeeded = true
    emit('result', job, p.type === '图片' ? '' : job.transcript || props.source.original)
  } catch (e) {
    if (signal.aborted) return
    message.value = describeError(e).message
  } finally {
    if (running === controller) {
      running = undefined
      progress.value = ''
      emit('busy', false)
      if (!succeeded) {
        open.value = true
        await nextTick()
        place()
      }
    }
  }
}
</script>
<template>
  <div class="organizer">
    <div v-if="progress" role="status" class="running">
      <LoaderCircle :size="14" class="spinner" />{{ progress
      }}<button v-press class="link" @click="cancel">取消</button>
    </div>
    <button
      v-else-if="choices.length"
      ref="trigger"
      v-press
      class="organize"
      :disabled="blocked"
      :aria-expanded="visible"
      aria-haspopup="dialog"
      @click="open ? close() : (open = true)"
    >
      <ModeRefine :size="16" />{{ source.local ? 'AI 整理' : '重新整理' }}
    </button>
    <span v-else class="no-source">未保留原始素材</span>
    <Teleport to="body">
      <section v-if="visible" ref="popup" role="dialog" class="organize-pop" aria-label="整理笔记" :style="position">
        <header>
          整理方式<button v-press class="close-menu" aria-label="收起整理选项" @click="close(true)">
            <X :size="16" />
          </button>
        </header>
        <div class="choices" role="group" aria-label="整理方式">
          <button v-for="m in choices" :key="m" v-press :aria-pressed="selected === m" @click="chooseMode(m)">
            <component :is="MODE_ICONS[m]" :size="17" />{{ m }}
          </button>
        </div>
        <p role="status">{{ message || plan.help }}</p>
        <div v-if="plan.offerFrames" class="extra-source">
          <label>
            分析视频画面
            <input v-model="includeFrames" type="checkbox" role="switch" @change="message = ''" />
          </label>
          <p>{{ plan.frames ? '选取关键画面，和讲解内容一起整理。' : '不发送视频画面。' }}</p>
        </div>
        <div v-if="plan.offerText" class="extra-source">
          <label>
            结合补充文字
            <input v-model="includeText" type="checkbox" role="switch" @change="message = ''" />
          </label>
          <p class="extra-text">{{ source.supplement }}</p>
        </div>
        <footer>
          <p :class="{ issue: !!issue }" aria-live="polite">{{ issue || plan.hint }}</p>
          <button v-press="'tactile'" class="primary" :disabled="empty" @click="start">
            {{ !empty && missing.length ? '去配置' : '开始整理' }}
          </button>
        </footer>
      </section></Teleport
    >
  </div>
</template>
<style scoped>
@keyframes spin {
  to {
    transform: rotate(1turn);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .spinner {
    animation: spin 1s linear infinite;
  }
}
.primary {
  flex: none;
}
.organizer {
  margin-left: auto;
  flex: none;
}
.organize,
.running,
.choices button,
.close-menu {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-1);
  border: 0;
  padding: 0;
}
.organize,
.running,
.close-menu {
  background: none;
}
.choices button,
.close-menu {
  color: var(--muted);
}
.organize,
.close-menu {
  height: var(--h-xs);
  border-radius: var(--radius-sm);
}
.organize {
  font-weight: var(--fw-label);
  color: var(--accent);
}
.close-menu {
  width: var(--h-xs);
}
.organize:hover,
.close-menu:hover,
.choices button:hover {
  background: var(--hover);
}
.running,
.no-source,
.organize-pop p {
  font-size: var(--fs-sm);
  color: var(--muted);
  line-height: 1.55;
}
.organize-pop {
  position: fixed;
  z-index: 30;
  width: min(calc(11 * var(--h-dialog)), 95vw);
  border-radius: var(--panel-radius);
  box-shadow: var(--shadow-pop);
  border: 1px solid var(--line);
  background: var(--card);
  padding: var(--pad-card);
  overflow: auto;
  overscroll-behavior: contain;
}
.organize-pop header,
.organize-pop footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.organize-pop header {
  font-size: var(--fs-action);
  font-weight: var(--fw-heading);
}
.choices {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sp-2);
  margin-top: var(--sp-2);
}
.choices:has(> :nth-child(3):last-child) {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.choices button {
  height: var(--h-md);
  background: var(--card-muted);
  border-radius: var(--radius-md);
  font-weight: var(--fw-label);
}
.choices button[aria-pressed='true'] {
  color: var(--accent);
  background: var(--accent-soft);
  font-weight: var(--fw-heading);
}
.organize-pop p {
  margin: 0;
}
.choices + p {
  margin-top: var(--sp-2);
}
.extra-source {
  margin-top: var(--sp-4);
  padding-top: var(--sp-4);
  border-top: 1px solid var(--line);
}
.extra-source label {
  display: flex;
  width: fit-content;
  align-items: center;
  gap: var(--sp-2);
  min-height: var(--sp-6);
  margin-bottom: var(--sp-1);
  font-weight: var(--fw-label);
  cursor: pointer;
}
.extra-source input {
  appearance: none;
  margin: 0;
  width: var(--h-dialog);
  height: calc(var(--h-dialog) / 2 + var(--sp-1) / 2);
  padding: calc(var(--sp-1) / 2);
  background: var(--line-strong);
  border-radius: var(--radius-md);
  cursor: inherit;
}
.extra-source input::before {
  content: '';
  display: block;
  height: 100%;
  aspect-ratio: 1;
  background: var(--card);
  border-radius: 50%;
}
.extra-source input:checked {
  background: var(--accent);
}
.extra-source input:checked::before {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: no-preference) {
  .extra-source input::before {
    transition: transform var(--page-fade-duration) ease;
  }
}
.extra-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: calc(3 * var(--h-dialog));
  overflow: auto;
}
.organize-pop footer {
  margin-top: var(--sp-4);
}
.organize-pop .issue {
  color: var(--accent);
}
</style>
