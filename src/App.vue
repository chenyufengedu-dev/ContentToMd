<script setup lang="ts">
import { vPress } from './components/pressFeedback'
import { MODES, type Mode, type Prompts } from './core/note'
import { UNSAVED_CHANGES, DISCARD_WARNING } from './core/editMessages'
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { vPageFade } from './components/pageFade'
import { type Config, type ServiceKind, parseConfig, notesRoot } from './core/config'
import {
  listEditRecoveries,
  readInterfaceFont,
  cleanupAttachmentParts,
  loadConfigJson,
  openDataFolder,
  resetConfig,
  restoreRenamedNotes,
  dirExists,
  ensurePrompts,
  restoreNote,
  loadOnboarding,
  saveOnboarding,
  type OnboardingProgress,
  type OnboardingState,
  inspectCollection,
  onCollectionChanged,
  saveConfig,
  watchCollection,
  restartAfterUpdate,
} from './shell/tauri'
import { loadImportedFont } from './core/importedFont'
import { DEFAULT_PROMPTS, initializePrompts, selectedPrompt } from './core/defaultPrompts'
import { describeError, sentence } from './core/errors'
import { RECOVERY_CLEAR_ERROR } from './core/noteRecovery'
import OnboardingPage from './pages/OnboardingPage.vue'
import WelcomeCelebration from './components/WelcomeCelebration.vue'
import SettingsPage from './pages/SettingsPage.vue'
import { useAppearance } from './components/appearance'
import CollectPage from './pages/CollectPage.vue'
import TitleBar, { type Page } from './components/TitleBar.vue'
import { isMac, trashName } from './shell/platform'
import type { LibraryPreview, LibrarySelection, SearchTarget } from './core/library'
import LibraryPage from './pages/LibraryPage.vue'
import NotePage from './pages/NotePage.vue'
import NoticeDialog from './components/NoticeDialog.vue'
import { GITHUB_URL } from './core/projectInfo'
import { createUpdateCheck, updateKey } from './components/useUpdate'
import { closeWindow, openLink as openUpdateLink } from './shell/tauri'
import { shouldPrompt } from './core/updatePolicy'
import UnsavedDialog from './components/UnsavedDialog.vue'
import CopyErrorButton from './components/CopyErrorButton.vue'
import ToastHost from './components/ToastHost.vue'
import TooltipHost from './components/TooltipHost.vue'
import { toast, toastLater } from './components/useToast'

const config = ref<Config | null>(null)
const prompts = ref<Prompts | null>(null)
watch(
  () => [config.value?.interfaceFont, config.value?.importedFonts] as const,
  async ([font, imported], _, onCleanup) => {
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    const file = imported?.find((entry) => entry.family === font)
    if (file) {
      try {
        await loadImportedFont(file, readInterfaceFont)
      } catch {
        font = undefined
      }
    }
    if (cancelled) return
    if (font) document.documentElement.style.setProperty('--interface-font', JSON.stringify(font))
    else document.documentElement.style.removeProperty('--interface-font')
  },
)
const page = ref<Page>('home')
const closeOrigin = ref<Page | null>(null)
function revealCollectForClose() {
  closeOrigin.value ??= page.value
  page.value = 'home'
}
/** 笔记或设置也没保存时，由那一页的弹窗一起说明，新增页不再单独问 */
const closeHandled = computed(() => noteDirty.value || settingsPending.value)
const closeNotice = () => collect.value?.closeNotice()
const beforeClose = async () => (await collect.value?.prepareClose()) ?? true
function cancelCollectClose() {
  if (closeOrigin.value) page.value = closeOrigin.value
  closeOrigin.value = null
}
const showOnboarding = ref(false)
const onboardingState = ref<OnboardingState>({ finished: false, celebrated: false })
const celebrationPending = ref(false)
const loadError = ref<{ message: string; detail?: string } | null>(null)
const vaultMissing = ref(false)

// ---- 收藏库里打开的笔记（F22）：笔记页盖在收藏库页上面，收藏库页留着，回来时筛选和滚动位置都在 ----
// 从列表打开时复用已读取的全库标签。直接打开草稿或刚保存的笔记时，等返回再加载列表。
const activeNote = shallowRef<{ path: string; tags?: string[]; target?: SearchTarget }>()
const notePath = computed(() => activeNote.value?.path)
const noteDirty = ref(false)
// 仅从整理浮窗去配置时保留当前编辑器、未保存的修改和已完成的转写。
const configuringNote = ref(false)
function configureNote(missing?: ServiceKind[]) {
  configuringNote.value = !!missing?.length
  void goToSettings(missing)
}
function resumeNote() {
  configuringNote.value = false
  settingsPending.value = false
  page.value = 'library'
}
const libraryPreview = shallowRef<LibraryPreview>()
// 仅照顾短时间内切回收藏库的情况，之后只留下原有首屏预览。
watch(libraryPreview, (preview, _, cleanup) => {
  if (!preview?.cached?.length) return
  const timer = window.setTimeout(() => {
    preview.cached = undefined
  }, 60_000)
  cleanup(() => window.clearTimeout(timer))
})
const library = ref<InstanceType<typeof LibraryPage>>()
const notePage = ref<InstanceType<typeof NotePage>>()
const settings = ref<InstanceType<typeof SettingsPage>>()
// 只在设置页使用预览值。保存由原来的设置流程处理，放弃后直接读已保存的值。
useAppearance(() => (page.value === 'settings' ? (settings.value?.readingPreview ?? config.value) : config.value))
const settingsDomainBusy = ref(false)
const writingSettings = computed(() => settingsDomainBusy.value || !!settings.value?.saving)
let scanningConfig: Config | null = null
let scanPending = false
watch(writingSettings, (busy) => {
  if (!busy && scanPending) void syncLibraryDomains()
})

/** 外部新增目录同步到当前会话。正常保存设置或重启时再走既有配置写入。 */
async function syncLibraryDomains() {
  const current = config.value
  if (!current?.vaultPath) return
  if (writingSettings.value || scanningConfig === current) {
    scanPending = true
    return
  }
  scanPending = false
  scanningConfig = current
  try {
    const result = await inspectCollection(current)
    // 扫描期间可能已切换库或在别处改了配置。
    if (writingSettings.value || config.value !== current) {
      // 扫描和保存交错时，等写入完成再按新配置扫描，避免复活已改名或删除的领域。
      if (scanningConfig === current) scanPending = true
    } else if (result.config !== current) {
      config.value = result.config
    }
  } catch {
    // 目录暂时无法访问时保留当前领域，下一次进入或聚焦时重试。
  } finally {
    if (scanningConfig === current) {
      scanningConfig = null
      if (scanPending && !writingSettings.value) void syncLibraryDomains()
    }
  }
}
watch(page, () => void syncLibraryDomains())
const downloadingUpdate = ref(false)
const {
  update,
  visible: updateVisible,
  open: showUpdate,
  check: checkUpdate,
} = createUpdateCheck(() => downloadingUpdate.value)
const requiredUpdate = computed(() => update.value?.level === 'required')
provide(updateKey, {
  update,
  check: checkUpdate,
  open: () => {
    if (requiredUpdate.value && hasPendingUpdateChanges()) {
      toast('请先完成当前任务或保存更改，再更新。')
      return
    }
    if (!downloadingUpdate.value) updateFailed.value = false
    showUpdate()
  },
})

const collect = ref<InstanceType<typeof CollectPage>>()
const updateDownloaded = ref(false)
let activeDownload: AbortController | undefined
const installingUpdate = computed(() => downloadingUpdate.value && updateDownloaded.value)
const downloadedBytes = ref(0)
const downloadTotal = ref<number>()
const updatePercent = computed(() =>
  downloadTotal.value ? Math.min(100, (downloadedBytes.value / downloadTotal.value) * 100) : 0,
)
const updateFailed = ref(false)
const updateTitle = computed(() => {
  if (installingUpdate.value) return '正在安装更新'
  if (downloadingUpdate.value) return '正在下载更新'
  return requiredUpdate.value ? '需要更新才能继续使用' : '发现新版本'
})
const updateCancelText = computed(() => {
  if (downloadingUpdate.value) return '取消下载'
  if (requiredUpdate.value) return '退出软件'
  return update.value?.level === 'recommended' ? '稍后提醒' : '稍后'
})

function hasPendingUpdateChanges() {
  return (
    noteDirty.value ||
    notePage.value?.busy ||
    savingSettings.value ||
    settingsPending.value ||
    settingsDomainBusy.value ||
    collect.value?.hasUnsaved()
  )
}

const dismissedVersions = new Set<string>()
let reminderTimer: number | undefined
let updateTimer: number | undefined

function promptWhenIdle() {
  window.clearTimeout(reminderTimer)
  if (
    !update.value ||
    updateVisible.value ||
    !shouldPrompt(update.value.level, dismissedVersions.has(update.value.version))
  )
    return
  if (
    !config.value ||
    showOnboarding.value ||
    !collect.value ||
    hasPendingUpdateChanges() ||
    document.querySelector('[aria-modal="true"],dialog[open]')
  ) {
    reminderTimer = window.setTimeout(promptWhenIdle, 5000)
    return
  }
  showUpdate()
}

watch(
  update,
  () => {
    updateFailed.value = false
    updateDownloaded.value = false
    promptWhenIdle()
  },
  { flush: 'post' },
)
onMounted(() => {
  void checkUpdate()
  updateTimer = window.setInterval(
    () => {
      if (!downloadingUpdate.value) void checkUpdate()
    },
    6 * 60 * 60 * 1000,
  )
})
onBeforeUnmount(() => {
  activeDownload?.abort()
  window.clearInterval(updateTimer)
  window.clearTimeout(reminderTimer)
})

function dismissUpdate() {
  if (installingUpdate.value) return
  activeDownload?.abort()
  if (requiredUpdate.value) {
    // 取消下载后仍须更新，只有在更新提示中选择「退出软件」才退出。
    if (!downloadingUpdate.value) void closeWindow()
    return
  }
  if (update.value?.level === 'recommended') dismissedVersions.add(update.value.version)
  updateVisible.value = false
}

async function manualDownload() {
  try {
    await openUpdateLink(GITHUB_URL + '/releases')
  } catch {
    toast('无法打开 GitHub，请稍后重试。', { kind: 'error' })
  }
}

const recheckingUpdate = ref(false)
async function recheckUpdate() {
  recheckingUpdate.value = true
  try {
    const result = await checkUpdate()
    if (requiredUpdate.value) {
      toast(result === 'failed' ? '暂时无法检查更新，请稍后重试。' : '当前版本仍需更新。')
    } else {
      toast('已解除更新限制。')
    }
  } finally {
    recheckingUpdate.value = false
  }
}

async function downloadUpdate() {
  if (!update.value || downloadingUpdate.value) return
  updateFailed.value = false
  if (hasPendingUpdateChanges()) {
    toast('请先保存或放弃当前内容，再更新。')
    return
  }
  if (update.value.cached) {
    const requested = update.value.version
    recheckingUpdate.value = true
    try {
      const result = await checkUpdate()
      if (result === 'failed') {
        updateFailed.value = true
        return
      }
      if (!updateVisible.value || !update.value || update.value.version !== requested || update.value.cached) return
    } finally {
      recheckingUpdate.value = false
    }
  }
  downloadedBytes.value = 0
  downloadTotal.value = undefined
  const controller = new AbortController()
  activeDownload = controller
  downloadingUpdate.value = true
  try {
    if (import.meta.env.DEV && import.meta.env.VITE_UPDATE_PREVIEW === '1') {
      downloadTotal.value = 100
      for (let step = 1; step <= 20; step++) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 80))
        if (controller.signal.aborted) return
        downloadedBytes.value = step * 5
      }
      updateDownloaded.value = true
      await new Promise<void>((resolve) => window.setTimeout(resolve, 800))
      updateDownloaded.value = false
      if (controller.signal.aborted) return
      toast('模拟更新完成。')
      updateVisible.value = false
      return
    }
    if (!updateDownloaded.value) {
      await update.value.download?.((event) => {
        if (controller.signal.aborted) return
        if (event.event === 'Started') downloadTotal.value = event.data.contentLength
        if (event.event === 'Progress') downloadedBytes.value += event.data.chunkLength
      }, controller.signal)
      if (controller.signal.aborted) return
      updateDownloaded.value = true
    }
    if (hasPendingUpdateChanges()) {
      toast('请先保存或放弃当前内容，再安装更新。')
      return
    }
    await update.value.install?.()
    updateVisible.value = false
    if (isMac) await restartAfterUpdate()
  } catch {
    if (!controller.signal.aborted) updateFailed.value = true
  } finally {
    activeDownload = undefined
    downloadingUpdate.value = false
  }
}

function refreshLibraryOnFocus() {
  void syncLibraryDomains()
  if (page.value === 'library' && !notePath.value) void library.value?.load(true)
  if (page.value === 'settings') settings.value?.refreshDashboard?.()
}
onMounted(() => window.addEventListener('focus', refreshLibraryOnFocus))
onBeforeUnmount(() => window.removeEventListener('focus', refreshLibraryOnFocus))

// 找不到收藏库时，隔几秒看一次文件夹有没有放回来（也可能是移动硬盘重新接上）
const VAULT_CHECK_MS = 3000
watch(vaultMissing, (missing, _old, cleanup) => {
  if (!missing) return
  let checking = false
  const timer = window.setInterval(async () => {
    if (checking || !config.value) return
    checking = true
    try {
      const root = notesRoot(config.value)
      if (!(await dirExists(root)) || !vaultMissing.value || notesRoot(config.value) !== root) return
      if (await repairVault(root)) toast(RENAME_RESTORED)
      vaultMissing.value = false
      refreshLibraryOnFocus()
    } catch {
      // 暂时读不到就等下一次
    } finally {
      checking = false
    }
  }, VAULT_CHECK_MS)
  cleanup(() => window.clearInterval(timer))
})

const watchedRoot = computed(() => (config.value?.vaultPath && !vaultMissing.value ? notesRoot(config.value) : ''))
watch(watchedRoot, (root, _old, cleanup) => {
  libraryPreview.value = undefined
  let active = true
  let stop: (() => void) | undefined
  cleanup(() => {
    active = false
    stop?.()
  })
  if (!root) {
    void watchCollection('').catch(() => {})
    return
  }
  void onCollectionChanged((location, change) => {
    if (!active || location !== root) return
    if (change === 'originals') {
      if (page.value === 'library' && !notePath.value) library.value?.refreshOriginals()
    } else refreshLibraryOnFocus()
    void notePage.value?.refreshFile()
  })
    .then((release) => {
      if (!active) return release()
      stop = release
      return watchCollection(root)
    })
    .catch(() => {
      // 文件监听不可用时继续使用窗口回到前台的检查。
    })
})

function returnOrganized(path: string) {
  activeNote.value = undefined
  noteDirty.value = false
  void library.value?.returnOrganized(path)
}
function closeNote() {
  activeNote.value = undefined
  noteDirty.value = false
  void library.value?.load(true)
}
/** 笔记删除了：回到收藏库，提示条上给「撤销」（从回收站还原笔记和图片） */
function onNoteDeleted(info: {
  root: string
  path: string
  images: string[]
  recycleIds: string[] | null
  recoveryFailed: boolean
}) {
  closeNote()
  const n = info.images.length
  const ids = info.recycleIds
  const warning = info.recoveryFailed ? '未能清除这篇笔记的恢复副本。' : ''
  toast(`已移入${trashName}：笔记${n ? `及 ${n} 张图片` : ''}。${warning}`, {
    kind: info.recoveryFailed ? 'error' : 'ok',
    action: ids
      ? {
          label: '撤销',
          run: async () => {
            try {
              await restoreNote(info.root, info.path, info.images, ids)
              toast('笔记已恢复。')
              void library.value?.load(true)
            } catch (e) {
              const msg = String(e)
              toast(`撤销失败：${msg.endsWith('。') ? msg : `${msg}。`}`, { kind: 'error' })
            }
          },
        }
      : undefined,
  })
}
/** 保存成功页的「打开文档」：进收藏库里这条笔记的笔记页 */
function openSavedNote(path: string, tags?: string[], target?: SearchTarget) {
  page.value = 'library'
  activeNote.value = { path, tags, target }
}
/** 标题栏点别的页：笔记有改动没保存时先问；点“收藏库”回到列表 */
const pendingPage = ref<Page | null>(null)
/** 设置页有没保存的改动：切换页面前问“保存 / 放弃更改 / 取消” */
const settingsPending = ref(false)
interface LibraryJump {
  root: string
  filter: LibrarySelection
}
const initialFilter = shallowRef<LibrarySelection>()
const askSettings = shallowRef<{ page: Page; jump?: LibraryJump } | null>(null)
watch(page, (p) => {
  if (p !== 'library') initialFilter.value = undefined
})
const savingSettings = ref(false)
async function saveSettingsAndGo() {
  const to = askSettings.value
  savingSettings.value = true
  const ok = await settings.value?.save()
  savingSettings.value = false
  askSettings.value = null
  if (ok && to) {
    settingsPending.value = false
    navigate(to.page, to.jump)
  } // 没存成就留在设置页，保存条上写着原因
}
function discardSettingsAndGo() {
  const to = askSettings.value
  askSettings.value = null
  settingsPending.value = false
  if (to) navigate(to.page, to.jump)
}
function navigate(p: Page, jump?: LibraryJump) {
  if (notePage.value?.busy || settings.value?.committing) return
  if (configuringNote.value && (p === 'settings' || writingSettings.value)) return
  if (page.value === 'settings' && p !== 'settings' && settingsDomainBusy.value) {
    toast('领域操作尚未完成，请稍后切换。', { kind: 'error' })
    return
  }
  if (page.value === 'settings' && p !== 'settings' && settingsPending.value) {
    askSettings.value = { page: p, jump }
    return
  }
  if (configuringNote.value) {
    resumeNote()
    if (p === 'library') return
  }
  if (notePath.value && noteDirty.value) {
    pendingPage.value = p
    return
  }
  if (jump) {
    if (!config.value || notesRoot(config.value) !== jump.root) {
      toast('收藏库已更换，请从新统计中选择。')
      return
    }
    initialFilter.value = jump.filter
  }
  if (notePath.value && p === 'library') closeNote()
  page.value = p
}
async function saveNoteAndLeave() {
  const saved = await notePage.value?.saveEdits()
  const p = pendingPage.value
  pendingPage.value = null
  // 没存成就留在笔记页，那里会说明原因。
  if (!saved) return
  closeNote()
  if (p) page.value = p
}
async function leaveNote() {
  if (!(await notePage.value?.discardEdits())) {
    pendingPage.value = null
    toast(RECOVERY_CLEAR_ERROR, { kind: 'error' })
    return
  }
  const p = pendingPage.value
  pendingPage.value = null
  closeNote()
  if (p) page.value = p
}

/** 设置文件坏了，也没有可用的备份 */
const configDamaged = ref(false)
const resettingConfig = ref(false)
async function startOver() {
  resettingConfig.value = true
  try {
    await resetConfig()
    await saveOnboarding({ finished: false, celebrated: true })
  } catch (error) {
    toast(sentence(error), { kind: 'error' })
    return
  } finally {
    resettingConfig.value = false
  }
  configDamaged.value = false
  await start()
}
async function showDataFolder() {
  try {
    await openDataFolder()
  } catch {
    toast('无法打开文件夹，请重试。', { kind: 'error' })
  }
}

const RENAME_RESTORED = '已恢复上次领域改名时中断的笔记。'
/** 每次重新找到收藏库时，收拾上次中断留下的文件。返回放回了几篇笔记 */
async function repairVault(root: string) {
  await cleanupAttachmentParts(root).catch(() => {})
  return restoreRenamedNotes(root).catch(() => 0)
}

/** 启动时要说的话：页面出来后再依次显示。启动失败时留着，重试成功后照样显示 */
const startNotices: Parameters<typeof toastLater>[] = []
async function start() {
  loadError.value = null
  try {
    const { json, status } = await loadConfigJson()
    if (status === 'damaged') {
      configDamaged.value = true
      return
    }
    if (status === 'recovered') startNotices.push(['设置文件已损坏，已恢复上次可用的设置。'])
    if (status === 'restored') startNotices.push(['找不到设置文件，已恢复上次可用的设置。'])
    onboardingState.value = await loadOnboarding()
    showOnboarding.value = json === null && !onboardingState.value.finished
    const disk = (await ensurePrompts(DEFAULT_PROMPTS)) as Prompts
    let loadedConfig = parseConfig(json, disk)
    prompts.value = await initializePrompts(loadedConfig, disk)
    if (MODES.some((mode) => loadedConfig.promptFileSelections?.[mode] && !selectedPrompt(loadedConfig, mode))) {
      startNotices.push(['部分自定义指令文件缺失或无效，受影响的整理方式已使用系统默认指令。'])
    }
    if (!showOnboarding.value && loadedConfig.vaultPath) {
      vaultMissing.value = !(await dirExists(notesRoot(loadedConfig)))
      if (!vaultMissing.value) {
        if (await repairVault(notesRoot(loadedConfig))) startNotices.push([RENAME_RESTORED])
        try {
          const collection = await inspectCollection(loadedConfig)
          if (collection.config !== loadedConfig) {
            loadedConfig = collection.config
            await saveConfig(loadedConfig)
          }
        } catch {
          startNotices.push(['已有领域同步失败，请重新打开软件后重试。', { kind: 'error' }])
        }
      }
    }
    config.value = loadedConfig
  } catch (e) {
    // 外壳没附系统原因时直接返回一句话
    loadError.value = typeof e === 'string' ? { message: e } : describeError(e)
    return
  }
  await nextTick()
  for (const notice of startNotices.splice(0)) toastLater(...notice)
  if (showOnboarding.value) return
  try {
    const root = notesRoot(config.value)
    const records = (
      await listEditRecoveries(() => toastLater('部分未保存的修改无法读取，已保留恢复副本。', { kind: 'error' }))
    ).filter((r) => r.root === root)
    const latest = records.sort((a, b) => b.savedAt - a.savedAt)[0]
    if (latest && !vaultMissing.value) openSavedNote(latest.path)
  } catch {
    toastLater('未保存的修改读取失败，请稍后重试。', { kind: 'error' })
  }
}
onMounted(start)

async function goToSettings(missing?: ServiceKind[]) {
  page.value = 'settings'
  if (!missing?.length) return
  await nextTick()
  await settings.value?.showServices(missing)
}

async function editFailedPrompt(mode: Mode) {
  page.value = 'settings'
  await nextTick()
  settings.value?.openPromptEditor(mode)
}

async function onSaved(c: Config) {
  config.value = c
  vaultMissing.value = !!c.vaultPath && !(await dirExists(notesRoot(c)))
}
async function saveOnboardingProgress(progress: OnboardingProgress) {
  onboardingState.value.progress = progress
  // 记不下就从头开始，不打断引导。
  await saveOnboarding({ ...onboardingState.value }).catch(() => {})
}
function finishOnboarding(c: Config, welcomePath?: string) {
  config.value = c
  onboardingState.value.finished = true
  delete onboardingState.value.progress
  page.value = 'home'
  showOnboarding.value = false
  celebrationPending.value = !onboardingState.value.celebrated
  if (welcomePath) {
    toast('欢迎笔记已放进收藏库，可以先看看。', {
      action: { label: '去看看', run: () => openSavedNote(welcomePath) },
    })
  }
}
async function markCelebrated() {
  onboardingState.value.celebrated = true
  try {
    await saveOnboarding({ ...onboardingState.value })
  } catch {
    toast('礼花播放记录保存失败，下次启动可能再次播放。', { kind: 'error' })
  }
}
</script>

<template>
  <template v-if="loadError || configDamaged">
    <TitleBar page="home" :only-settings="false" hide-navigation />
    <NoticeDialog
      v-if="loadError"
      title="无法启动"
      tone="error"
      cancel-text="打开所在文件夹"
      ok-text="重试"
      focus-ok
      dismiss-to-neutral
      @cancel="showDataFolder"
      @ok="start"
    >
      <p>{{ loadError.message }}</p>
      <p>收藏库里的笔记不受影响。</p>
      <p v-if="loadError.detail"><CopyErrorButton :detail="loadError.detail" /></p>
    </NoticeDialog>
    <NoticeDialog
      v-else
      title="无法读取设置"
      tone="error"
      cancel-text="打开所在文件夹"
      ok-text="重新设置"
      :busy="resettingConfig"
      dismiss-to-neutral
      @cancel="showDataFolder"
      @ok="startOver"
    >
      <p>收藏库里的笔记不受影响。重新设置后，需要再次选择收藏库并填写密钥。</p>
    </NoticeDialog>
  </template>
  <template v-else-if="config">
    <TitleBar :page="page" :only-settings="false" :hide-navigation="showOnboarding" @navigate="navigate" />
    <!-- 标题栏下面的内容区自己滚动，整个窗口不出滚动条，标题栏的宽度和位置就不会跟着页面变 -->
    <OnboardingPage
      v-if="showOnboarding"
      :config="config"
      :progress="onboardingState.progress"
      @progress="saveOnboardingProgress"
      @done="finishOnboarding"
    />
    <div v-else v-page-fade="`${page}:${notePath ?? ''}`" class="app-body">
      <div v-if="page === 'library' || closeOrigin === 'library' || configuringNote" v-show="page === 'library'">
        <LibraryPage
          v-if="!notePath || activeNote?.tags"
          v-show="!notePath"
          ref="library"
          :preview="libraryPreview"
          :initial-filter="initialFilter"
          :hidden-for-note="!!notePath"
          :config="config"
          @preview="libraryPreview = $event"
          @go-home="page = 'home'"
          @go-settings="page = 'settings'"
          @open="openSavedNote"
        />
        <NotePage
          v-if="notePath"
          ref="notePage"
          :key="notePath"
          :configuring="configuringNote"
          :config="config"
          :path="notePath"
          :prompts="prompts ?? DEFAULT_PROMPTS"
          :initial-tags="activeNote?.tags"
          :search-target="activeNote?.target"
          :close-notice="closeNotice"
          :before-close="beforeClose"
          @back="closeNote"
          @organized="returnOrganized"
          @deleted="onNoteDeleted"
          @dirty="(v) => (noteDirty = v)"
          @go-settings="configureNote"
          @reveal-for-close="resumeNote"
          @config-changed="(c) => (config = c)"
        />
      </div>
      <div v-if="page === 'settings' || closeOrigin === 'settings'" v-show="page === 'settings'">
        <SettingsPage
          ref="settings"
          :for-note="configuringNote"
          :prompts="prompts ?? DEFAULT_PROMPTS"
          :config="config"
          :first-run="false"
          :close-notice="closeNotice"
          :before-close="beforeClose"
          @saved="onSaved"
          @return-note="navigate('library')"
          @browse="navigate('library', $event)"
          @pending="(v) => (settingsPending = v)"
          @domain-busy="(v) => (settingsDomainBusy = v)"
        />
      </div>
      <div v-show="page === 'home'">
        <p v-if="vaultMissing" class="fatal">
          找不到收藏库：{{ notesRoot(config) }}。请到设置中重新选择。
          <button v-press class="link" @click="goToSettings()">去设置</button>
        </p>
        <CollectPage
          v-if="prompts"
          ref="collect"
          :active="page === 'home'"
          :close-handled="closeHandled"
          :config="config"
          :prompts="prompts"
          @go-settings="goToSettings"
          @edit-prompt="editFailedPrompt"
          @config-changed="(c) => (config = c)"
          @open-note="openSavedNote"
          @collected="navigate('library')"
          @show="navigate('home')"
          @reveal-for-close="revealCollectForClose"
          @close-cancelled="cancelCollectClose"
        />
      </div>
    </div>
    <WelcomeCelebration
      v-if="celebrationPending && !showOnboarding && page === 'home'"
      :played="onboardingState.celebrated"
      @played="markCelebrated"
      @finished="celebrationPending = false"
    />
    <TooltipHost />
    <UnsavedDialog
      v-if="askSettings"
      :busy="savingSettings"
      :lock-while-saving="configuringNote || settings?.committing"
      @save="saveSettingsAndGo"
      @discard="discardSettingsAndGo"
      @stay="askSettings = null"
    />
    <NoticeDialog
      v-if="updateVisible && update"
      :title="updateTitle"
      :cancel-text="updateCancelText"
      :hide-actions="installingUpdate"
      :dismiss-to-neutral="requiredUpdate"
      :busy="installingUpdate || recheckingUpdate"
      :ok-text="downloadingUpdate ? undefined : updateFailed ? '重试' : updateDownloaded ? '安装更新' : '下载并安装'"
      @cancel="dismissUpdate"
      @ok="downloadUpdate"
    >
      <template v-if="downloadingUpdate">
        <p v-if="!installingUpdate" role="status">
          {{
            downloadTotal
              ? Math.floor(updatePercent) + '%'
              : downloadedBytes
                ? (downloadedBytes / 1048576).toFixed(1) + ' MB'
                : '正在连接下载服务器…'
          }}
        </p>
        <div
          v-if="downloadTotal || installingUpdate"
          class="update-progress"
          role="progressbar"
          :aria-label="installingUpdate ? '正在安装更新' : '安装包下载进度'"
          :aria-valuenow="installingUpdate ? undefined : updatePercent"
        >
          <div class="update-progress-fill" :style="{ width: installingUpdate ? '100%' : updatePercent + '%' }" />
        </div>
        <p v-if="installingUpdate" role="status">安装完成后将自动重启。</p>
      </template>
      <p v-else-if="updateFailed" role="status">
        {{ updateDownloaded ? '更新安装失败，请重试。' : '更新下载失败，请检查网络连接。' }}
        <button class="link" @click="manualDownload">前往 GitHub 下载</button>
      </p>
      <p v-else>当前版本 v{{ update.current }}，最新版本 v{{ update.version }}。</p>
      <button
        v-if="requiredUpdate && !downloadingUpdate"
        class="link"
        :disabled="recheckingUpdate"
        @click="recheckUpdate"
      >
        {{ recheckingUpdate ? '正在检查更新…' : '重新检查更新' }}
      </button>
      <p v-if="!downloadingUpdate && !updateFailed && update.notes" class="update-notes">{{ update.notes }}</p>
    </NoticeDialog>
    <NoticeDialog
      v-if="pendingPage"
      :title="UNSAVED_CHANGES"
      group-actions
      neutral-text="继续编辑"
      cancel-text="放弃修改"
      ok-text="保存并离开"
      :busy="notePage?.busy"
      @neutral="pendingPage = null"
      @cancel="leaveNote"
      @ok="saveNoteAndLeave"
    >
      <p>{{ DISCARD_WARNING }}</p>
    </NoticeDialog>
  </template>
  <!-- 一直挂着：读取设置时就可能发出提示，那时页面还没出来 -->
  <ToastHost :below-search="page === 'library' && !notePath" />
</template>

<style scoped>
.app-body {
  height: calc(100vh - var(--titlebar-h));
  overflow-y: auto;
}
.fatal {
  color: var(--err);
  padding: var(--sp-5);
}
.update-progress {
  height: 5px;
  margin-block: var(--sp-2);
  overflow: hidden;
  border-radius: var(--radius-pill);
  background: var(--hover);
}
.update-progress-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--primary);
}
@media (prefers-reduced-motion: no-preference) {
  .update-progress-fill {
    transition: width 180ms linear;
  }
}
.update-notes {
  max-height: 12rem;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
