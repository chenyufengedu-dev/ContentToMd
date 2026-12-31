<script setup lang="ts">
import ServiceConnection from '../components/ServiceConnection.vue'
import ServiceFields from '../components/ServiceFields.vue'
import { DEFAULT_ASR_HINT, useModelServices } from './useModelServices'
import ServiceKeyLink from '../components/ServiceKeyLink.vue'
import InfoTip from '../components/InfoTip.vue'
import { computed, nextTick, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Check, ChevronDown, ChevronRight, ErrorCircle, Folder, Plus } from '../components/icons'
import { vPress } from '../components/pressFeedback'
import SelectBox from '../components/SelectBox.vue'
import NewFolderField from '../components/NewFolderField.vue'
import NoticeDialog from '../components/NoticeDialog.vue'
import {
  checkBaseUrl,
  defaultConfig,
  parseConfig,
  SERVICE_KINDS,
  SERVICE_LABELS,
  OTHER_DOMAIN_ID,
  joinCollectionPath,
  notesRoot,
  type ServiceKind,
  FOLDER_NOT_WRITABLE,
} from '../core/config'
import OnboardingBrand from '../components/OnboardingBrand.vue'
import {
  listObsidianVaults,
  listSubfolders,
  canSaveIn,
  pickFolder,
  defaultCollectionFolder,
  ensureSubfolder,
  dirExists,
  noteDestination,
  inspectCollection,
  saveConfig,
  saveOnboarding,
  httpFetch,
  guardClose,
  writeNote,
  type OnboardingProgress,
} from '../shell/tauri'
import { buildWelcomeNote, WELCOME_TITLE } from '../core/welcome'
import { isMac } from '../shell/platform'
import { today } from '../core/note'
import { testService } from '../core/services'
import CopyErrorButton from '../components/CopyErrorButton.vue'
import { describeError, sentence } from '../core/errors'
import { toast } from '../components/useToast'
import type { Config } from '../core/config'

const props = defineProps<{ config: Config; progress?: OnboardingProgress | null }>()
const emit = defineEmits<{ done: [config: Config, welcomePath?: string]; progress: [value: OnboardingProgress] }>()
// 上次中途关掉时的位置和已选的文件夹
const last = props.progress
const saving = ref(false)
const CONNECT_AI_TITLE = '连接 AI'
const OPTIONAL_LABEL = '（选填）'
const STEP_TITLES = ['欢迎', '保存位置', CONNECT_AI_TITLE + OPTIONAL_LABEL]
const APPLICATION_STEPS = '在服务商网站注册并登录，按需充值，然后创建并复制 API 密钥。'
const saveError = ref('')
const defaultFolder = ref('')

const step = ref(Math.min(2, Math.max(0, last?.step ?? 0)))
const direction = ref('forward')
const heading = ref<HTMLElement>()
const result = ref(false)
const askSkip = ref(false)
const folder = ref(last?.folder ?? '')
const usingDefaultFolder = computed(() => !folder.value || folder.value === defaultFolder.value)
const locationKind = ref<'folder' | 'obsidian'>(last?.locationKind ?? 'folder')
const needsVault = computed(() => locationKind.value === 'obsidian' && !vault.value)
const contentScroll = ref<HTMLElement>()
const vaultOpen = ref(false)
const vaultToggle = ref<HTMLButtonElement>()
const vault = ref('')
const subfolder = ref('')
const aiMode = ref<'recommended' | 'custom'>('recommended')
const customKind = ref<ServiceKind>('text')
const customTabs = ref<HTMLButtonElement[]>([])
const customScroll = ref<HTMLElement>()
const recommendedKey = ref('')
const audioOpen = ref(false)
const savedServices = defaultConfig().services
interface OnboardingService {
  kind: ServiceKind
  baseUrl: string
  model: string
  apiKey: string
  status: 'idle' | 'testing' | 'ok' | 'fail'
  message: string
  detail?: string
}
function newService(kind: ServiceKind): OnboardingService {
  return {
    kind,
    baseUrl: savedServices[kind].baseUrl,
    model: savedServices[kind].model,
    apiKey: '',
    status: 'idle',
    message: '',
  }
}
const recommendedServices = reactive({
  text: newService('text'),
  vision: newService('vision'),
  asr: newService('asr'),
})
// 推荐配置的自动检测和自定义的手动测试互不借用密钥、地址或连接状态。
const custom = reactive(defaultConfig())
const editor = useModelServices(
  custom,
  computed(() => savedServices),
)
const sameVision = ref(false)
const manualText = computed(() => editor.state.text.provider === 'custom')
const followsText = computed(() => sameVision.value && customKind.value === 'vision')
const isCustom = computed(() => aiMode.value === 'custom')
const status = (k: ServiceKind) => (isCustom.value ? editor.state[k].test : recommendedServices[k].status)
const entered = (k: ServiceKind) =>
  isCustom.value ? !!(custom.services[k].apiKey || custom.services[k].secretId) : !!recommendedServices[k].apiKey.trim()
const recommendedState = computed(() => {
  const required = [recommendedServices.text, recommendedServices.vision]
  const failed = required.find((s) => s.status === 'fail')
  if (failed) return { status: 'fail', message: '' }
  if (required.every((s) => s.status === 'ok')) return { status: 'ok', message: '文字与图片已连接' }
  if (required.some((s) => s.status === 'testing')) return { status: 'testing', message: '正在测试文字与图片…' }
  return { status: 'idle', message: '' }
})
/** 连接失败的原因显示在底部，这里只说正在测试和成功 */
const statusText = (s: OnboardingService) =>
  s.status === 'testing' ? '正在测试连接…' : s.status === 'fail' ? '' : s.message
const vaults = ref<{ name: string; path: string }[]>([])
const subfolderList = ref<string[]>([])
const selectedVault = computed(() => vaults.value.find((v) => v.path === vault.value))
const hasUntestedKey = computed(() => SERVICE_KINDS.some((k) => entered(k) && status(k) !== 'ok'))
const canFinish = computed(
  () =>
    !hasUntestedKey.value &&
    (isCustom.value
      ? SERVICE_KINDS.some((k) => status(k) === 'ok')
      : status('text') === 'ok' && status('vision') === 'ok'),
)
const isTesting = computed(() =>
  SERVICE_KINDS.some((k) => status(k) === 'testing' || (isCustom.value && editor.state[k].gettingId)),
)
const finalActionLabel = computed(() => (isTesting.value ? '正在连接…' : canFinish.value ? '开始使用' : '暂时跳过'))
/** 失败原因固定显示在底部，滚动表单时仍能看见。 */
const failure = computed(() => {
  const kind =
    isCustom.value && status(customKind.value) === 'fail'
      ? customKind.value
      : SERVICE_KINDS.find((k) => status(k) === 'fail')
  if (!kind) return
  const name = SERVICE_LABELS[kind]
  const row = editor.state[kind]
  const message = isCustom.value ? row.error || '无法自动获取 AppID。' : recommendedServices[kind].message
  const plain = message.startsWith(name) || (!isCustom.value && kind !== 'asr')
  return {
    kind,
    message: plain ? message : name + '：' + message,
    detail: isCustom.value ? row.detail : recommendedServices[kind].detail,
  }
})
const newFolder = ref(false)
function onFolderCreated(name: string) {
  subfolderList.value = [...subfolderList.value, name].sort((a, b) => a.localeCompare(b))
  subfolder.value = name
  newFolder.value = false
}
const subfolders = computed(() => [
  { value: '', label: '仓库根目录' },
  ...subfolderList.value.map((value) => ({ value, label: value })),
])
onMounted(async () => {
  try {
    defaultFolder.value = await defaultCollectionFolder()
    if (!folder.value) folder.value = defaultFolder.value
  } catch (error) {
    saveError.value = String(error)
  }
  try {
    vaults.value = await listObsidianVaults()
  } catch {
    /* 检测失败时普通文件夹仍可使用，不显示 Obsidian 入口。 */
  }
  if (!last?.vault) return
  if (vaults.value.some((v) => v.path === last.vault)) vault.value = last.vault
  else if (locationKind.value === 'obsidian') {
    // 上次选的仓库已经不在，回到选位置那一步重选
    locationKind.value = 'folder'
    step.value = Math.min(step.value, 1)
  }
})

// 替换、离开和卸载取消旧请求，迟到结果不能覆盖新输入。
const requests = new Map<OnboardingService, AbortController>()
function cancelTests() {
  requests.forEach((controller) => controller.abort())
  requests.clear()
  for (const k of SERVICE_KINDS) editor.cancel(k)
  Object.values(recommendedServices).forEach((s) => {
    if (s.status === 'testing') s.status = 'idle'
  })
}
function scheduleTest(s: OnboardingService) {
  requests.get(s)?.abort()
  s.status = 'idle'
  s.message = ''
  s.detail = undefined
  if (isCustom.value || step.value !== 2 || result.value || !s.apiKey.trim() || !s.model.trim() || !s.baseUrl.trim())
    return
  const controller = new AbortController()
  requests.set(s, controller)
  s.status = 'testing'
  const timer = window.setTimeout(async () => {
    const invalid = checkBaseUrl(s.baseUrl)
    if (invalid) {
      s.status = 'fail'
      s.message = invalid
      return
    }
    try {
      await testService(s.kind, { baseUrl: s.baseUrl, model: s.model, apiKey: s.apiKey }, httpFetch, controller.signal)
      if (controller.signal.aborted) return
      s.status = 'ok'
      s.message = '连接成功'
    } catch (error) {
      if (controller.signal.aborted) return
      s.status = 'fail'
      const provider = s.kind === 'asr' ? '硅基流动' : 'DeepSeek'
      const described = describeError(error, provider)
      s.message = described.message
      s.detail = described.detail
    }
  }, 600)
  controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
}
Object.values(recommendedServices).forEach((s) =>
  watch(
    () => [s.baseUrl, s.model, s.apiKey],
    () => scheduleTest(s),
  ),
)
watch(recommendedKey, (key) => {
  recommendedServices.text.apiKey = key
  recommendedServices.vision.apiKey = key
})
// 手填地址时保留原来的同服务选项。内置预设由「复用密钥」处理，可分别选不同模型。
watch(
  () => [
    sameVision.value,
    manualText.value,
    custom.services.text.baseUrl,
    custom.services.text.model,
    custom.services.text.apiKey,
    isCustom.value,
    step.value,
    saving.value,
  ],
  (_, __, cleanup) => {
    if (!manualText.value) sameVision.value = false
    if (!sameVision.value || !isCustom.value || step.value !== 2 || saving.value) return
    const text = custom.services.text
    editor.changeProvider('vision', 'custom')
    editor.editAddress('vision', text.baseUrl)
    editor.chooseModel('vision', text.model)
    editor.editKey('vision', text.apiKey, false, true)
    // 勾选同服务时沿用原来的双项自动测试，已完成或手动启动的不重复发请求。
    const timer = window.setTimeout(() => {
      for (const k of ['text', 'vision'] as const) if (status(k) === 'idle') void editor.run(k)
    }, 600)
    cleanup(() => window.clearTimeout(timer))
  },
)
function retryFailed() {
  if (isCustom.value) {
    if (failure.value) customKind.value = failure.value.kind
    return
  }
  for (const service of Object.values(recommendedServices)) if (service.status === 'fail') scheduleTest(service)
}
function resumeTests() {
  cancelTests()
  if (!isCustom.value)
    Object.values(recommendedServices).forEach((s) => {
      if (s.status !== 'ok') scheduleTest(s)
    })
}
watch(aiMode, resumeTests)
watch(customKind, (_, previous) => {
  editor.state[previous].ask = false
})
// 分页只滚动字段区，测试按钮和费用确认始终可见。完成时露出回听能力或手填 AppID 的入口。
watch(
  () => editor.state.asr.test,
  (status) => {
    if (customKind.value !== 'asr' || !customScroll.value) return
    if (status === 'ok' || status === 'fail') customScroll.value.scrollTop = customScroll.value.scrollHeight
  },
  { flush: 'post' },
)
watch(vault, async (path) => {
  subfolder.value = path && path === last?.vault ? last.subfolder : ''
  subfolderList.value = []
  newFolder.value = false
  if (!path) return
  try {
    const list = await listSubfolders(path)
    if (vault.value === path) subfolderList.value = list
  } catch (error) {
    if (vault.value === path) saveError.value = String(error)
  }
})
watch(step, resumeTests)
// 每走一步、每换一个文件夹都记下，中途关掉后从原处继续。第一步还没动过时不用记。
watch([step, locationKind, folder, vault, subfolder], () => {
  if (saving.value || result.value || (!step.value && !props.progress)) return
  emit('progress', {
    step: step.value,
    locationKind: locationKind.value,
    folder: usingDefaultFolder.value ? '' : folder.value,
    vault: vault.value,
    subfolder: subfolder.value,
  })
})
// 只有保存错误需要主动滚到末尾，展开转写时保留当前阅读位置。
watch(
  saveError,
  (message) => {
    if (message && contentScroll.value) contentScroll.value.scrollTop = contentScroll.value.scrollHeight
  },
  { flush: 'post' },
)
onBeforeUnmount(cancelTests)

function go(next: number) {
  if (saving.value) return
  if (next < 0 || next > 2) return
  if (next === 2 && needsVault.value) return
  saveError.value = ''
  direction.value = next > step.value ? 'forward' : 'back'
  step.value = next
}
async function finish(skip = false) {
  if (saving.value || (!skip && !canFinish.value)) return
  saving.value = true
  saveError.value = ''
  cancelTests()
  try {
    const base = parseConfig(JSON.stringify(props.config))
    // 在首次异步操作前只截取当前面板的已验证配置，包括腾讯云身份和实测的时间戳能力。
    const prepared = isCustom.value ? editor.prepared() : undefined
    for (const kind of SERVICE_KINDS) {
      if (status(kind) !== 'ok') continue
      const { baseUrl, model, apiKey } = recommendedServices[kind]
      const service = prepared?.[kind] ?? { baseUrl, model, apiKey: apiKey.trim() }
      if (service.keySource && status(service.keySource) !== 'ok') delete service.keySource
      base.services[kind] = service
    }
    const chosenVault = locationKind.value === 'obsidian' ? vault.value : ''
    base.vaultPath = chosenVault || (usingDefaultFolder.value ? await defaultCollectionFolder(true) : folder.value)
    base.vault = {
      kind: chosenVault ? 'obsidian' : 'folder',
      subfolder: chosenVault ? subfolder.value : '',
    }
    if (!(await dirExists(base.vaultPath))) {
      saveError.value =
        step.value === 2 ? '找不到所选文件夹。请返回上一步，重新选择文件夹。' : '找不到所选文件夹。请重新选择文件夹。'
      return
    }
    if (base.vault.kind === 'obsidian') {
      if (!(await dirExists(joinCollectionPath(base.vaultPath, '.obsidian'))))
        throw new Error('这个文件夹已不是 Obsidian 仓库，请重新选择。')
      if (base.vault.subfolder) await ensureSubfolder(base.vaultPath, base.vault.subfolder)
    }
    const collection = await inspectCollection(base)
    base.domains = collection.config.domains
    await saveConfig(base)
    await saveOnboarding({ finished: true, celebrated: false })
    let welcomeFailure = ''
    let welcomePath: string | undefined
    const domain = base.domains.find((d) => d.id === OTHER_DOMAIN_ID)?.name ?? '其他'
    const date = today()
    if (!collection.hasNotes) {
      try {
        const root = notesRoot(base)
        welcomePath = await writeNote(
          root,
          await noteDestination(root, domain),
          WELCOME_TITLE,
          buildWelcomeNote(domain, date, isMac ? 'macOS' : 'Windows'),
        )
      } catch (error) {
        welcomeFailure = `配置已保存，但欢迎笔记写入失败：${sentence(error)}`
      }
    }
    result.value = true
    emit('done', base, welcomePath)
    if (welcomeFailure) toast(welcomeFailure, { kind: 'error' })
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
  }
}
function finalAction() {
  if (isTesting.value) return
  if (canFinish.value) finish()
  else if (hasUntestedKey.value) askSkip.value = true
  else finish(true)
}
function confirmSkip() {
  askSkip.value = false
  finish(true)
}
function focusHeading() {
  if (contentScroll.value) contentScroll.value.scrollTop = 0
  heading.value?.focus({ preventScroll: true })
}
function onCustomTabKey(event: KeyboardEvent, index: number) {
  const next =
    event.key === 'ArrowRight'
      ? (index + 1) % 3
      : event.key === 'ArrowLeft'
        ? (index + 2) % 3
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? 2
            : undefined
  if (next === undefined) return
  event.preventDefault()
  customKind.value = SERVICE_KINDS[next]
  customTabs.value[next]?.focus()
}
function onModeKey(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  aiMode.value =
    event.key === 'Home'
      ? 'recommended'
      : event.key === 'End'
        ? 'custom'
        : aiMode.value === 'recommended'
          ? 'custom'
          : 'recommended'
  const group = event.currentTarget
  if (group instanceof HTMLElement)
    void nextTick(() => group.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus())
}
async function openFolderPicker() {
  try {
    const path = await pickFolder(folder.value)
    if (!path || !(await usableFolder(path))) return
    folder.value = path
  } catch (error) {
    saveError.value = String(error)
  }
}
let unguard: (() => void) | undefined
let disposed = false
onMounted(() => {
  void guardClose(
    () => saving.value,
    () => toast('正在保存设置，请稍候。'),
  )
    .then((cleanup) => {
      if (disposed) cleanup()
      else unguard = cleanup
    })
    .catch(() => {
      /* 无原生窗口的测试环境无需关闭拦截。 */
    })
})
onBeforeUnmount(() => {
  disposed = true
  unguard?.()
})
async function usableFolder(path: string) {
  saveError.value = (await canSaveIn(path).catch(() => false)) ? '' : FOLDER_NOT_WRITABLE
  return !saveError.value
}
async function chooseVault(path: string) {
  if (!(await usableFolder(path))) return
  vault.value = path
  vaultOpen.value = false
  void nextTick(() => vaultToggle.value?.focus({ preventScroll: true }))
}
</script>

<template>
  <div class="onboarding">
    <main class="canvas">
      <section class="guide-frame" aria-label="首次使用引导">
        <div class="guide-sheet">
          <ol v-if="!result" class="progress" aria-label="引导进度">
            <li
              v-for="(title, i) in STEP_TITLES"
              :key="title"
              :class="{ current: step === i }"
              :aria-current="step === i ? 'step' : undefined"
            >
              <span class="sr-only">第 {{ i + 1 }} 步：{{ title }}</span>
            </li>
          </ol>

          <button
            v-if="!result && step > 0"
            v-press
            class="round previous"
            aria-label="上一步"
            title="上一步"
            @click="go(step - 1)"
          >
            <ChevronRight class="back-icon" :size="18" />
          </button>
          <button
            v-if="!result && step < 2"
            v-press
            class="round next"
            :aria-label="step === 0 ? '开始' : '下一步'"
            :disabled="step === 1 && needsVault"
            :title="step === 0 ? '开始' : '下一步'"
            @click="go(step + 1)"
          >
            <ChevronRight :size="18" />
            <span v-if="step === 0" class="start-label">开始</span>
          </button>

          <div
            ref="contentScroll"
            class="content-scroll"
            :class="{ 'has-failure': step === 2 && failure }"
            :inert="saving || undefined"
            :data-direction="direction"
          >
            <Transition name="step" mode="out-in" @after-enter="focusHeading">
              <div v-if="step === 0" key="welcome" class="welcome">
                <h1 ref="heading" tabindex="-1" class="sr-only">{{ STEP_TITLES[0] }}</h1>
                <OnboardingBrand class="welcome-brand" />
                <p class="intro">直接收藏文字、图片和文档，也能用 AI 把音视频整理成笔记。</p>
              </div>
              <div v-else-if="step === 1" key="location" class="location">
                <header class="step-heading">
                  <h1 ref="heading" tabindex="-1">笔记存在哪里</h1>
                  <div v-if="vaults.length" class="mode-switch" role="group" aria-label="保存方式">
                    <span class="mode-thumb" :style="{ '--i': locationKind === 'folder' ? 0 : 1 }" aria-hidden="true" />
                    <button
                      v-press
                      type="button"
                      :aria-pressed="locationKind === 'folder'"
                      @click="locationKind = 'folder'"
                    >
                      普通文件夹
                    </button>
                    <button
                      v-press
                      type="button"
                      :aria-pressed="locationKind === 'obsidian'"
                      @click="locationKind = 'obsidian'"
                    >
                      Obsidian 仓库
                    </button>
                  </div>
                </header>
                <p class="subtitle">
                  {{ locationKind === 'folder' ? '笔记和图片会保存在这个文件夹里。' : '笔记和图片会保存在这里。' }}
                </p>
                <div v-if="locationKind === 'folder'" class="folder-section">
                  <div class="path-row">
                    <div class="path" role="group" aria-label="收藏库文件夹" :title="folder">
                      <Folder :size="18" /><span>{{ folder }}</span>
                    </div>
                    <button v-press class="soft" aria-haspopup="dialog" @click="openFolderPicker">更换</button>
                  </div>
                  <p v-if="usingDefaultFolder" class="helper">默认文件夹不存在时会自动创建。</p>
                </div>
                <div v-else class="obsidian-section">
                  <div class="obsidian-heading">
                    <Folder :size="18" aria-hidden="true" />
                    <span>{{ selectedVault?.name ?? 'Obsidian 仓库' }}</span
                    ><button
                      ref="vaultToggle"
                      v-press
                      class="link"
                      :aria-expanded="vaultOpen"
                      @click="vaultOpen = !vaultOpen"
                    >
                      {{ vaultOpen ? '取消' : selectedVault ? '更换仓库' : '选择仓库'
                      }}<ChevronRight :size="14" :class="{ turned: vaultOpen }" />
                    </button>
                  </div>
                  <div v-if="vaultOpen" class="vault-options">
                    <div class="vault-list" role="radiogroup" aria-label="选择Obsidian 仓库">
                      <button
                        v-for="v in vaults"
                        :key="v.path"
                        v-press
                        role="radio"
                        :aria-checked="vault === v.path"
                        :class="{ selected: vault === v.path }"
                        :title="v.path"
                        @click="chooseVault(v.path)"
                      >
                        <span
                          ><strong>{{ v.name }}</strong
                          ><small>{{ v.path }}</small></span
                        ><Check v-if="vault === v.path" :size="16" />
                      </button>
                    </div>
                  </div>
                  <div v-if="selectedVault && !vaultOpen" class="subfolder">
                    <span>存放文件夹</span>
                    <NewFolderField
                      v-if="newFolder"
                      :vault="vault"
                      :existing="subfolderList"
                      @cancel="newFolder = false"
                      @created="onFolderCreated"
                    />
                    <div v-else class="folder-choice">
                      <SelectBox v-model="subfolder" :options="subfolders" accessible-label="存放文件夹" />
                      <button v-press class="soft" @click="newFolder = true"><Plus :size="16" />新建文件夹</button>
                    </div>
                  </div>
                </div>
              </div>
              <div v-else key="services" class="services" :inert="saving">
                <header class="step-heading">
                  <h1 ref="heading" tabindex="-1">
                    {{ CONNECT_AI_TITLE }}<span class="optional-label">{{ OPTIONAL_LABEL }}</span>
                  </h1>
                  <div class="mode-switch" role="tablist" aria-label="AI 配置方式" @keydown="onModeKey">
                    <span class="mode-thumb" :style="{ '--i': aiMode === 'recommended' ? 0 : 1 }" aria-hidden="true" />
                    <button
                      id="mode-recommended"
                      v-press
                      role="tab"
                      :aria-selected="aiMode === 'recommended'"
                      :tabindex="aiMode === 'recommended' ? 0 : -1"
                      aria-controls="ai-mode-panel"
                      @click="aiMode = 'recommended'"
                    >
                      推荐配置
                    </button>
                    <button
                      id="mode-custom"
                      v-press
                      role="tab"
                      :aria-selected="aiMode === 'custom'"
                      :tabindex="aiMode === 'custom' ? 0 : -1"
                      aria-controls="ai-mode-panel"
                      @click="aiMode = 'custom'"
                    >
                      自定义
                    </button>
                  </div>
                </header>
                <p class="subtitle">
                  跳过也能本地收藏，包括音视频。<span class="cost">测试连接和使用 AI 时，费用由服务商收取。</span>
                </p>
                <Transition name="mode" mode="out-in">
                  <div
                    v-if="aiMode === 'recommended'"
                    id="ai-mode-panel"
                    key="recommended"
                    class="form-flow recommended-panel"
                    role="tabpanel"
                    aria-labelledby="mode-recommended"
                  >
                    <div class="provider-heading">
                      <div class="provider-name">
                        <h2>DeepSeek</h2>
                        <p>整理文字和图片</p>
                      </div>
                      <div class="key-application">
                        <ServiceKeyLink :base-url="recommendedServices.text.baseUrl" />
                        <InfoTip :text="APPLICATION_STEPS" interactive />
                      </div>
                    </div>
                    <input
                      v-model="recommendedKey"
                      type="password"
                      autocomplete="off"
                      spellcheck="false"
                      autocorrect="off"
                      autocapitalize="off"
                      aria-label="DeepSeek API 密钥"
                      :aria-invalid="recommendedState.status === 'fail'"
                      placeholder="粘贴 API 密钥"
                    />
                    <p class="test-state" :class="recommendedState.status" role="status">
                      <span v-if="recommendedState.status === 'testing'" class="spinner" /><Check
                        v-else-if="recommendedState.status === 'ok'"
                        :size="14"
                      />{{ recommendedState.message }}
                    </p>
                    <div class="audio-section">
                      <button v-press class="audio-toggle" :aria-expanded="audioOpen" @click="audioOpen = !audioOpen">
                        音视频转写<span class="audio-hint">处理音视频时需要</span>
                        <span class="test-state" :class="recommendedServices.asr.status" role="status">
                          <span v-if="recommendedServices.asr.status === 'testing'" class="spinner" />
                          <Check v-else-if="recommendedServices.asr.status === 'ok'" :size="14" />
                          {{
                            recommendedServices.asr.status === 'fail' ? '未连接' : statusText(recommendedServices.asr)
                          }}
                        </span>
                        <ChevronDown class="audio-chevron" :size="16" />
                      </button>
                      <template v-if="audioOpen">
                        <div class="provider-heading">
                          <div class="provider-name">
                            <h2>硅基流动</h2>
                            <p>推荐模型 {{ recommendedServices.asr.model.split('/').at(-1) }}</p>
                          </div>
                          <div class="key-application">
                            <ServiceKeyLink :base-url="recommendedServices.asr.baseUrl" />
                            <InfoTip :text="APPLICATION_STEPS" interactive />
                          </div>
                        </div>
                        <input
                          v-model="recommendedServices.asr.apiKey"
                          type="password"
                          autocomplete="off"
                          spellcheck="false"
                          autocorrect="off"
                          autocapitalize="off"
                          placeholder="粘贴 API 密钥"
                          aria-label="音视频转写 API 密钥"
                          :aria-invalid="recommendedServices.asr.status === 'fail'"
                        />
                        <p class="timing-hint">{{ DEFAULT_ASR_HINT }}</p>
                      </template>
                    </div>
                  </div>
                  <div
                    v-else
                    id="ai-mode-panel"
                    key="custom"
                    class="custom-panel"
                    role="tabpanel"
                    aria-labelledby="mode-custom"
                  >
                    <div class="capability-row">
                      <div class="capability-tabs" role="tablist" aria-label="自定义服务用途">
                        <button
                          v-for="(kind, i) in SERVICE_KINDS"
                          :id="`purpose-${kind}`"
                          :key="kind"
                          ref="customTabs"
                          role="tab"
                          :aria-selected="customKind === kind"
                          :tabindex="customKind === kind ? 0 : -1"
                          aria-controls="custom-fields"
                          @click="customKind = kind"
                          @keydown="onCustomTabKey($event, i)"
                        >
                          {{ SERVICE_LABELS[kind] }}<span v-if="kind === 'asr'" class="optional">选填</span
                          ><Check v-if="editor.state[kind].test === 'ok'" :size="12" />
                        </button>
                      </div>
                      <label v-if="manualText && customKind !== 'asr'" class="same-service">
                        <input v-model="sameVision" type="checkbox" />
                        <span>看图使用相同的服务</span>
                      </label>
                    </div>
                    <div
                      id="custom-fields"
                      ref="customScroll"
                      :key="customKind"
                      class="custom-fields form-flow"
                      role="tabpanel"
                      :aria-labelledby="`purpose-${customKind}`"
                    >
                      <ServiceFields
                        :k="customKind"
                        :service="custom.services[customKind]"
                        :editor="editor"
                        :inert="followsText"
                        onboarding
                      />
                    </div>
                    <ServiceConnection :k="customKind" :editor="editor" :saving="saving" pinned>
                      <span
                        v-if="customKind === 'asr' && editor.state.asr.provider === 'tencent'"
                        class="service-hint"
                        role="status"
                      >
                        <span>{{ editor.capability('asr') }}</span
                        ><span>{{ editor.appIdHint(true) }}</span>
                      </span>
                    </ServiceConnection>
                  </div>
                </Transition>
              </div>
            </Transition>
            <p v-if="saveError" class="save-error" role="alert">
              <ErrorCircle :size="15" aria-hidden="true" /><span>{{ saveError }}</span>
            </p>
          </div>
          <p v-if="!result && step === 2 && failure" class="failure" role="alert">
            <span :title="failure.message">{{ failure.message }}</span>
            <CopyErrorButton v-if="failure.detail" :detail="failure.detail" />
            <button v-if="!isCustom || customKind !== failure.kind" v-press class="link" @click="retryFailed">
              {{ isCustom ? '查看' : '重试' }}
            </button>
          </p>
          <button
            v-if="!result && step === 2"
            v-press="'tactile'"
            class="finish-action"
            :class="isTesting || canFinish || saving ? 'primary' : 'soft'"
            :disabled="isTesting || saving"
            :aria-busy="isTesting"
            @click="finalAction"
          >
            {{ saving ? '正在保存…' : finalActionLabel }}
          </button>
          <button
            v-if="!result && step < 2"
            v-press
            class="skip"
            :disabled="saving || (step === 1 && needsVault)"
            @click="hasUntestedKey ? (askSkip = true) : finish(true)"
          >
            暂时跳过
          </button>
        </div>
      </section>
    </main>
    <NoticeDialog
      v-if="askSkip"
      title="跳过未完成的密钥配置？"
      cancel-text="继续配置"
      ok-text="跳过并进入"
      @cancel="askSkip = false"
      @ok="confirmSkip"
    >
      <p>已选的收藏库和连接成功的服务会保留，未通过连接测试的密钥不会保存。</p>
    </NoticeDialog>
  </div>
</template>

<style scoped>
.onboarding {
  --guide-width: 640px;
  --guide-height: 440px;
  min-height: 0;
  background: var(--bg);
}
.canvas {
  height: calc(100dvh - var(--titlebar-h));
  display: grid;
  place-items: center;
  padding: var(--sp-6);
  box-sizing: border-box;
}
/* 与 NoteCard 的框体使用完全相同的令牌与表达式，不复制卡片的按钮/抽出行为。 */
.guide-frame {
  --ring: calc(var(--sp-4) / 4);
  width: min(var(--guide-width), 100%);
  height: min(var(--guide-height), 100%);
  padding: var(--ring);
  border: 0;
  border-radius: calc(var(--panel-radius) + var(--ring));
  background: var(--line);
  box-shadow: var(--shadow-card);
  box-sizing: border-box;
}
.guide-sheet {
  height: 100%;
  position: relative;
  border-radius: var(--panel-radius);
  background: var(--card);
  overflow: hidden;
}
.progress {
  position: absolute;
  top: var(--sp-6);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  list-style: none;
  padding: 0;
  margin: 0;
  height: var(--sp-4);
}
.progress li {
  position: relative;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
}
.progress li::after {
  /* 实心点始终盖在光晕上方；光晕结束时也不会把点涂白。 */
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--line-strong);
}
.progress li.current {
  width: 7px;
  height: 7px;
}
.progress li.current::after {
  background: var(--accent);
}
.progress li.current::before {
  content: '';
  position: absolute;
  inset: -4px;
  border-radius: inherit;
  background: var(--accent);
  opacity: 0.1;
  filter: blur(2px);
  animation: breathe 3s ease-in-out 2;
}
.round {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--chip-bg);
  z-index: 2;
}
.round.previous {
  left: var(--sp-5);
  color: var(--muted);
}
.round.next {
  right: var(--sp-5);
}
.round svg {
  transition: translate var(--ease);
}
.back-icon {
  rotate: 180deg;
}
.round.next:hover:not(:disabled) svg {
  translate: 1px 0;
}
.round.previous:hover:not(:disabled) svg {
  translate: -1px 0;
}
.round:disabled {
  opacity: 1;
  color: var(--faint);
  background: var(--card-muted);
}
.start-label {
  position: absolute;
  top: calc(100% + var(--sp-2));
  color: var(--muted);
  font-size: var(--fs-md);
  font-weight: normal;
  white-space: nowrap;
}
.content-scroll {
  --gutter: var(--sp-4);
  position: absolute;
  /* 三步共用左右边距，内侧为焦点光圈和滚动条留出空间。 */
  inset-inline: calc(var(--sp-7) * 2 - var(--gutter));
  top: calc(var(--sp-7) + var(--sp-1));
  bottom: calc(var(--sp-5) + var(--h-md));
  padding: var(--sp-2) var(--gutter) var(--bottom-space, calc(var(--sp-2) * 2));
  box-sizing: border-box;
  scrollbar-gutter: stable both-edges;
}
.content-scroll,
.form-flow {
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}
.content-scroll:has(.services) {
  display: flex;
  flex-direction: column;
}
/* 错误优先占用按钮上方的留白，较长的消息才需要缩短表单。 */
.content-scroll:has(.services + .save-error):not(.has-failure) {
  --bottom-space: 0;
}
.content-scroll.has-failure {
  --bottom-space: var(--sp-5);
}
.failure {
  position: absolute;
  bottom: calc(var(--sp-5) + var(--h-md));
  min-height: var(--sp-6);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  max-width: calc(100% - var(--sp-7) * 4);
  color: var(--err);
  font-size: var(--fs-sm);
  white-space: nowrap;
}
.failure > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
:is(.content-scroll, .form-flow)::-webkit-scrollbar {
  width: var(--sp-2);
}
:is(.content-scroll, .form-flow)::-webkit-scrollbar-thumb {
  border-radius: var(--radius-pill);
  background: var(--line-strong);
}
:is(.content-scroll, .form-flow)::-webkit-scrollbar-track {
  background: transparent;
}
p,
h2 {
  margin: 0;
}
h1 {
  outline: none;
}
.step-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-4);
}
.step-heading h1 {
  margin: 0;
  font-size: var(--fs-2xl);
  font-weight: var(--fw-title);
  line-height: 1.35;
  color: var(--fg-strong);
}
.optional-label {
  font-size: var(--fs-action);
  font-weight: normal;
  color: var(--muted);
  vertical-align: calc(var(--sp-1) / 4);
}
.subtitle {
  color: var(--muted);
}
.welcome {
  min-height: 100%;
  padding-top: var(--sp-4);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-4);
  text-align: center;
  box-sizing: border-box;
}
/* 补偿羽毛轮廓、右侧字标和句末标点带来的视觉偏移。 */
.welcome-brand {
  margin-inline-end: var(--sp-4);
}
@media (prefers-reduced-motion: no-preference) {
  .intro {
    animation: intro-in 320ms var(--motion-ease-out) 300ms backwards;
  }
}
@keyframes intro-in {
  from {
    opacity: 0;
  }
}
.intro {
  margin-inline-start: var(--sp-2);
  font-size: var(--fs-action);
  color: var(--muted);
  line-height: 1.6;
}
.location {
  padding-top: calc(var(--sp-7) * 2);
}
.location .subtitle {
  margin-top: var(--sp-2);
  font-size: var(--fs-action);
  line-height: 1.6;
}
.folder-section,
.obsidian-section {
  margin-top: var(--sp-6);
}
.path-row {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
}
.path {
  font-size: var(--fs-action);
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: var(--h-md);
  padding: 0 var(--sp-4);
  border-radius: var(--radius-md);
  background: var(--card-muted);
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
}
.path svg {
  flex-shrink: 0;
  color: var(--muted);
}
.path span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.soft {
  background: var(--hover);
  border: 0;
}
.helper {
  color: var(--faint);
  font-size: var(--fs-sm);
  line-height: 1.6;
}
.folder-section .helper {
  margin-top: var(--sp-2);
}
.obsidian-heading {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.obsidian-heading .link {
  padding: var(--sp-1) var(--sp-2);
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
}
.turned {
  rotate: -90deg;
}
.vault-options {
  margin-top: var(--sp-2);
}
.vault-list {
  display: flex;
  flex-direction: column;
}
.vault-list button {
  height: auto;
  min-height: 44px;
  border: 0;
  border-radius: var(--radius-sm);
  padding: var(--sp-1) var(--sp-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
}
.vault-list button.selected {
  background: var(--accent-soft);
}
.vault-list button > span {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  min-width: 0;
}
.vault-list strong {
  font-weight: var(--fw-label);
}
.vault-list small {
  font-size: var(--fs-xs);
  color: var(--faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 240px;
}
.vault-list svg {
  color: var(--accent);
}
.subfolder {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--sp-4);
  align-items: baseline;
  margin-top: var(--sp-2);
}
.folder-choice {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--sp-2);
}
.folder-choice .soft {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
}
.services {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding-top: var(--sp-4);
}
.services .step-heading,
.services .subtitle {
  flex: none;
}
.services .subtitle {
  margin-block: var(--sp-4);
  line-height: 1.65;
}
.cost {
  margin-inline-start: var(--sp-1);
}
/* 服务切换、展开转写时标题和费用说明留在原位，长表单单独滚动。 */
.form-flow {
  min-height: 0;
  margin-inline: calc(0px - var(--gutter));
  padding: var(--sp-1) var(--gutter);
  overflow-anchor: none;
  scroll-padding-block: var(--sp-4);
}
/* 与 TitleBar/SettingsPage 同一滑块结构、圆角和260ms曲线，两个选项等宽。 */
.mode-switch {
  --mode-pad: 3px;
  --mode-gap: 2px;
  position: relative;
  display: flex;
  width: calc(var(--sp-7) * 6);
  box-sizing: border-box;
  gap: var(--mode-gap);
  padding: var(--mode-pad);
  background: var(--card-muted);
  border-radius: var(--radius-pill);
}
.mode-thumb {
  position: absolute;
  top: var(--mode-pad);
  left: var(--mode-pad);
  width: calc((100% - 2 * var(--mode-pad) - var(--mode-gap)) / 2);
  height: var(--h-xs);
  border-radius: var(--radius-pill);
  background: var(--card);
  box-shadow: var(--shadow-card);
  transform: translateX(calc(var(--i) * (100% + var(--mode-gap))));
  transition: transform 260ms var(--motion-ease-out);
}
.mode-switch button {
  position: relative;
  flex: 1;
  min-width: 0;
  height: var(--h-xs);
  padding: 0 var(--sp-1);
  white-space: nowrap;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--muted);
}
.mode-switch button:hover:not(:disabled) {
  background: none;
  color: var(--fg);
}
.mode-switch button:is([aria-selected='true'], [aria-pressed='true']) {
  color: var(--accent);
}
.provider-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  margin-bottom: var(--sp-2);
}
.provider-name {
  display: flex;
  align-items: baseline;
  gap: var(--sp-4);
}
.provider-name h2 {
  line-height: 1.5;
  font-size: var(--fs-lg);
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
}
.provider-name p {
  color: var(--muted);
  line-height: 1.6;
}
.key-application {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  flex-shrink: 0;
}
/* 用两组服务之间的留白显示连接状态，输入密钥时不挤动下方内容。 */
.recommended-panel > .test-state {
  min-height: var(--sp-5);
}
.audio-section {
  border-top: 1px solid var(--line);
  padding-top: var(--sp-2);
}
.audio-section .provider-heading {
  margin-top: var(--sp-1);
  margin-bottom: var(--sp-1);
}
/* 将按压底色向两侧延伸，保留文字的左边缘。透明边框让点击范围略高于底色。 */
.audio-toggle {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: var(--h-md);
  width: calc(100% + var(--gutter) * 2);
  margin-inline: calc(0px - var(--gutter));
  padding: 0 var(--gutter);
  box-sizing: border-box;
  border: solid transparent;
  border-width: calc((var(--h-md) - var(--h-dialog)) / 2) 0;
  border-radius: var(--radius-sm);
  background: transparent padding-box;
  font-size: var(--fs-action);
  font-weight: var(--fw-label);
  color: var(--fg);
}
.audio-toggle:hover:not(:disabled) {
  background: var(--hover-soft) padding-box;
}
.audio-toggle:focus {
  outline: none;
}
.audio-toggle:focus-visible::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  outline: calc(var(--sp-1) / 2) solid var(--accent);
  outline-offset: calc(var(--sp-1) / -2);
}
.audio-toggle[aria-expanded='true'] {
  color: var(--fg-strong);
}
.audio-hint {
  color: var(--faint);
  font-size: var(--fs-sm);
  font-weight: normal;
}
.audio-chevron {
  margin-left: auto;
  color: var(--muted);
}
.audio-toggle:hover .audio-chevron {
  color: var(--accent);
}
.audio-toggle[aria-expanded='true'] .audio-chevron {
  transform: rotate(180deg);
}
.custom-panel {
  display: flex;
  min-height: 0;
  flex-direction: column;
}
.custom-fields {
  margin-bottom: var(--sp-1);
}
.service-hint {
  flex: 1;
  color: var(--muted);
  font-size: var(--fs-sm);
  line-height: 1.5;
  display: flex;
  flex-wrap: wrap;
  column-gap: var(--sp-1);
}
.capability-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--line);
  margin-bottom: var(--sp-2);
}
.capability-tabs {
  display: flex;
  gap: var(--sp-5);
}
.capability-tabs button {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: 0 var(--sp-1);
  border: 0;
  border-radius: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--muted);
}
.capability-tabs button:hover:not(:disabled) {
  background: transparent;
}
.capability-tabs button:first-child {
  padding-left: 0;
}
.capability-tabs button:focus {
  outline: none;
}
.capability-tabs button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.capability-tabs button[aria-selected='true'] {
  border-bottom-color: var(--accent);
  color: var(--accent);
}
.capability-tabs svg {
  color: var(--ok);
}
.timing-hint {
  margin-top: var(--sp-1);
  color: var(--muted);
  font-size: var(--fs-sm);
}
.same-service {
  display: flex;
  align-items: center;
  font-size: var(--fs-sm);
  white-space: nowrap;
}
.same-service input {
  margin: 0 var(--sp-2) 0 0;
  accent-color: var(--accent);
}
.mode-enter-active,
.mode-leave-active {
  transition:
    opacity 120ms ease,
    transform 150ms var(--motion-ease-out);
}
.mode-enter-from,
.mode-leave-to {
  opacity: 0;
  transform: translateY(3px);
}
.reduce-motion .mode-thumb,
.reduce-motion .mode-enter-active,
.reduce-motion .mode-leave-active {
  transition: none;
}
.reduce-motion .mode-enter-from,
.reduce-motion .mode-leave-to {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .mode-thumb,
  .mode-enter-active,
  .mode-leave-active {
    transition: none;
  }
  .mode-enter-from,
  .mode-leave-to {
    transform: none;
  }
}
.optional {
  font-size: var(--fs-xs);
  color: var(--muted);
  background: var(--chip-bg);
  padding: 0 var(--sp-1);
  border-radius: var(--radius-sm);
}
input:not([type='checkbox']) {
  height: var(--h-md);
  width: 100%;
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  padding: 0 var(--sp-4);
  background: var(--card-muted);
  color: var(--fg);
  font: inherit;
}
input:disabled {
  color: var(--muted);
}
input::placeholder {
  color: var(--faint);
}
input:focus-visible {
  background: var(--card);
  outline: 1px solid var(--accent);
  box-shadow: 0 0 0 var(--sp-1) var(--accent-soft);
}
.test-state {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-sm);
  grid-column: 1 / -1;
}
.test-state.idle {
  color: var(--faint);
}
.test-state.ok {
  color: var(--ok);
}
.test-state.fail {
  color: var(--err);
}
.test-state.testing {
  color: var(--muted);
}
.spinner {
  width: 10px;
  height: 10px;
  border: 1px solid var(--line);
  border-top-color: var(--accent);
  border-radius: var(--radius-pill);
  animation: spin 1s linear infinite;
}
.skip {
  position: absolute;
  bottom: var(--sp-5);
  left: 50%;
  transform: translateX(-50%);
  border: 0;
  background: transparent;
  color: var(--muted);
  padding: 0 var(--sp-4);
}
.skip:hover:not(:disabled) {
  background: var(--hover-soft);
  color: var(--fg);
}
.finish-action {
  position: absolute;
  bottom: var(--sp-5);
  left: 50%;
  transform: translateX(-50%);
  min-width: 120px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.step-enter-active,
.step-leave-active {
  transition:
    opacity 140ms ease,
    transform 180ms var(--motion-ease-out);
}
.step-enter-from {
  opacity: 0;
  transform: translateX(8px);
}
.step-leave-to {
  opacity: 0;
  transform: translateX(-6px);
}
[data-direction='back'] .step-enter-from {
  transform: translateX(-8px);
}
[data-direction='back'] .step-leave-to {
  transform: translateX(6px);
}
@keyframes breathe {
  0%,
  100% {
    opacity: 0.06;
    transform: scale(0.85);
  }
  50% {
    opacity: 0.15;
    transform: scale(1.1);
  }
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .progress li::before,
  .spinner {
    animation: none;
  }
  .step-enter-active,
  .step-leave-active,
  .round svg {
    transition: none;
  }
  .step-enter-from,
  .step-leave-to {
    transform: none;
  }
}
@media (max-width: 760px) {
  .canvas {
    padding: var(--sp-4);
  }
  .round.previous {
    left: var(--sp-4);
  }
  .round.next {
    right: var(--sp-4);
  }
}
.save-error {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  text-align: left;
  color: var(--err);
  font-size: var(--fs-md);
  line-height: 1.6;
}
:not(.services) + .save-error {
  margin-top: var(--sp-3);
}
.save-error > svg {
  flex: none;
  margin-top: calc((1.6em - 15px) / 2);
}
</style>
