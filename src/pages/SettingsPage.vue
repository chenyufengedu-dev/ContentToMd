<script setup lang="ts">
import { UNSAVED_CHANGES } from '../core/editMessages'
import { vPress } from '../components/pressFeedback'
import {
  computed,
  defineAsyncComponent,
  shallowRef,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue'
import {
  type Config,
  type Domain,
  type ServiceKind,
  SERVICE_KINDS,
  checkBaseUrl,
  SERVICE_LABELS,
  OTHER_DOMAIN_ID,
  isServiceConfigured,
  PROVIDERS,
  PROVIDER_MODELS,
  type Provider,
  checkDomainName,
  nextDomainId,
  mergeCollectionDomains,
  checkSubfolder,
  switchVaultKind,
  storeLabel,
  joinCollectionPath,
  notesRoot,
  defaultConfig,
  annotationBaseColor,
  annotationCss,
  FOLDER_NOT_WRITABLE,
} from '../core/config'
import { useModelServices } from './useModelServices'
import ServiceFields from '../components/ServiceFields.vue'
import CopyErrorButton from '../components/CopyErrorButton.vue'
import AnnotationColorPicker from '../components/AnnotationColorPicker.vue'
import { sentence } from '../core/errors'
import { bundledFontOption, defaultFontLabel, isMac, systemTrashName, trashName } from '../shell/platform'
import {
  saveConfig,
  canSaveIn,
  pickFolder,
  countDomainNotes,
  renameDomain,
  deleteDomain,
  restoreDomain,
  readUsage,
  onUsageRecorded,
  dirExists,
  inspectCollection,
  listObsidianVaults,
  ensureSubfolder,
  listSubfolders,
  listSystemFonts,
  readInterfaceFont,
  storeInterfaceFont,
  guardClose,
  destroyWindow,
} from '../shell/tauri'
import { formatYuan, keyId, summarize, type Price, type UsageRecord } from '../core/cost'
import { DEFAULT_PROMPTS, editablePromptText, promptOverride, requiredPromptText } from '../core/defaultPrompts'
import { fontFileId, loadImportedFont } from '../core/importedFont'
import { MODES, type Mode, type Prompts } from '../core/note'
import InfoTip from '../components/InfoTip.vue'
import SettingCard from '../components/SettingCard.vue'
import ReadingSettings from '../components/ReadingSettings.vue'
import { appearanceLabels, sizeLabels } from '../components/appearance'
import CollectionDashboard from '../components/CollectionDashboard.vue'
import { priceComplete, type KeyIds } from '../core/dashboard'
import type { LibrarySelection } from '../core/library'
// 关于卡片带书写动画的数据（约 110KB），用到才加载，不拖慢启动
const AboutCard = defineAsyncComponent(() => import('../components/AboutCard.vue'))
import SelectBox from '../components/SelectBox.vue'
import NewFolderField from '../components/NewFolderField.vue'
import NoticeDialog from '../components/NoticeDialog.vue'
import UnsavedDialog from '../components/UnsavedDialog.vue'
import { dismiss, toast } from '../components/useToast'
import { Check, ChevronLeft, ChevronRight, Circle, CircleCheck, Plus, X, LoaderCircle } from '../components/icons'

const props = defineProps<{
  config: Config
  firstRun: boolean
  forNote?: boolean
  prompts?: Prompts
  /** 新增页也有没处理完的内容时，关闭弹窗里一起说明 */
  closeNotice?: () => string | undefined
  /** 关闭前先存好新增页的草稿；没存成时不关 */
  beforeClose?: () => Promise<boolean>
}>()
const emit = defineEmits<{
  returnNote: []
  saved: [Config]
  pending: [boolean]
  domainBusy: [boolean]
  browse: [{ root: string; filter: LibrarySelection }]
}>()

// 在副本上编辑，点“保存设置”才写入
const draft = reactive<Config>(JSON.parse(JSON.stringify(props.config)))
const readingPreview = computed(() => ({ appearance: draft.appearance, readingSize: draft.readingSize }))
const saved = ref(JSON.stringify(props.config))
const baseline = computed(() => JSON.parse(saved.value) as Config)
const savedServices = computed(() => baseline.value.services)
if (draft.pendingServices) draft.services = draft.pendingServices
delete draft.pendingServices
const stashed = computed(
  () =>
    !!baseline.value.pendingServices &&
    JSON.stringify(draft.services) === JSON.stringify(baseline.value.pendingServices),
)
const dirty = computed(
  () =>
    JSON.stringify({
      ...draft,
      services: stashed.value ? savedServices.value : draft.services,
      pendingServices: undefined,
    }) !== JSON.stringify({ ...baseline.value, pendingServices: undefined }),
)

const promptKey = ref<Mode>('要点提炼')
const editingPrompts = ref(false)
const editingFont = ref(false)
const annotationStyles: { value: Config['annotationStyle']; label: string }[] = [
  { value: 'background', label: '高亮底色' },
  { value: 'underline', label: '下划线' },
  { value: 'wavy', label: '波浪线' },
]
const displayedAnnotation = computed(() => annotationStyles.find(({ value }) => value === draft.annotationStyle)?.label)
const annotationChoice = ref<Config['annotationStyle']>()
const annotationColorChoice = ref<string>()
const annotationPickerOpen = ref(false)
const annotationColorInvalid = ref(false)
const annotationColorRow = ref<HTMLElement>()
const annotationColorButton = ref<HTMLButtonElement>()
const annotationPreview = computed(() => ({
  ...draft,
  annotationStyle: annotationChoice.value ?? draft.annotationStyle,
  annotationColor: annotationColorChoice.value,
}))
const annotationSwatch = computed(() => ({ '--annotation-swatch': annotationBaseColor(draft) }))
const defaultAnnotationSwatch = computed(() => ({
  '--annotation-swatch': annotationBaseColor({ ...annotationPreview.value, annotationColor: undefined }),
}))
const colorPickerValue = computed(() => annotationBaseColor(annotationPreview.value))
function openAnnotationEditor() {
  annotationPickerOpen.value = false
  annotationColorInvalid.value = false
  annotationColorChoice.value = draft.annotationColor
  annotationChoice.value = draft.annotationStyle
}
function toggleAnnotationPicker() {
  annotationPickerOpen.value = !annotationPickerOpen.value
  annotationColorInvalid.value = false
}
function closeAnnotationPickerOnClick(event: MouseEvent) {
  if (!annotationPickerOpen.value || annotationColorRow.value?.contains(event.target as Node)) return
  toggleAnnotationPicker()
  if (event.target === event.currentTarget) {
    event.stopImmediatePropagation()
    annotationColorButton.value?.focus()
  }
}
function closeAnnotationPickerOnEscape(event: KeyboardEvent) {
  if (!annotationPickerOpen.value || event.defaultPrevented) return
  event.stopPropagation()
  event.preventDefault()
  toggleAnnotationPicker()
  annotationColorButton.value?.focus()
}
function finishAnnotationEditor() {
  if (annotationChoice.value === undefined || annotationColorInvalid.value) return
  draft.annotationStyle = annotationChoice.value
  draft.annotationColor = annotationColorChoice.value
  annotationChoice.value = undefined
}
type PromptFile = NonNullable<Config['promptFiles']>[number]
const pendingImport = ref<PromptFile>()
const promptWarning = '这段内容可能缺少具体的整理要求。例如：保留关键数字和结论。'
function lacksPromptInstruction(text: string) {
  return !!text.trim() && /^[\s\p{N}\p{P}]+$/u.test(text)
}
const newPrompt = ref({ open: false, name: '', text: '', error: '' })
const duplicateImport = computed(() => {
  const file = pendingImport.value
  return file && draft.promptFiles?.find((entry) => entry.mode === file.mode && entry.text === file.text)
})
const pendingDelete = ref<PromptFile>()
let promptSession = 0
let promptUndoToast: number | undefined
function invalidatePromptUndo() {
  promptSession++
  if (promptUndoToast !== undefined) dismiss(promptUndoToast)
  promptUndoToast = undefined
}

let promptSnapshot: Pick<Config, 'promptOverrides' | 'promptFiles' | 'promptFileSelections'>
let fontSnapshot: Pick<Config, 'interfaceFont' | 'importedFonts'>
let fontSession = 0
function openFontEditor() {
  fontSession++
  fontSnapshot = { interfaceFont: draft.interfaceFont, importedFonts: draft.importedFonts }
  fontSearch.value = ''
  fontImportError.value = ''
  editingFont.value = true
  void listFonts().then(async () => {
    await nextTick()
    const results = fontResults.value
    const selected = results?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (results && selected && !fontSearch.value) {
      results.scrollTop = selected.offsetTop - parseFloat(getComputedStyle(results).paddingTop)
    }
  })
}
function cancelFontEditor() {
  Object.assign(draft, fontSnapshot)
  clearUnusedStagedFonts()
  editingFont.value = false
}
function cancelPromptEditor() {
  invalidatePromptUndo()
  Object.assign(draft, promptSnapshot)
  editingPrompts.value = false
}
const promptText = ref('')
const importError = ref('')
const promptUpload = ref<HTMLInputElement>()
const fontUpload = ref<HTMLInputElement>()
const fontResults = ref<HTMLElement>()
const promptOptions = computed(() => [
  { label: '系统默认', value: '' },
  ...(promptSource(promptKey.value) === 'custom' ? [{ label: '自定义指令', value: 'custom' }] : []),
  ...(draft.promptFiles ?? [])
    .filter((file) => file.mode === promptKey.value)
    .map((file) => ({ label: file.name, value: file.id })),
])
const displayedFont = computed(
  () =>
    draft.importedFonts?.find((font) => font.family === fontName.value)?.name ||
    fontName.value ||
    (fontName.value === bundledFontOption?.family ? bundledFontOption.name : defaultFontLabel),
)
function openPromptEditor(mode: Mode) {
  invalidatePromptUndo()
  promptSnapshot = {
    promptOverrides: draft.promptOverrides,
    promptFiles: draft.promptFiles,
    promptFileSelections: draft.promptFileSelections,
  }
  importError.value = ''
  promptKey.value = mode
  const defaultText = editablePromptText(mode, (props.prompts ?? DEFAULT_PROMPTS)[mode])
  promptText.value = promptSource(mode) ? (draft.promptOverrides?.[mode] ?? defaultText) : defaultText
  editingPrompts.value = true
}
function selectPrompt(mode: Mode, id: string) {
  if (id === 'custom') return
  const file = draft.promptFiles?.find((entry) => entry.id === id && entry.mode === mode)
  if (file || draft.promptFileSelections?.[mode]) {
    draft.promptFileSelections = { ...draft.promptFileSelections, [mode]: file?.id }
  }
  promptText.value = file?.text ?? editablePromptText(mode, (props.prompts ?? DEFAULT_PROMPTS)[mode])
  const overrides = { ...draft.promptOverrides }
  if (file) overrides[mode] = file.text
  else delete overrides[mode]
  draft.promptOverrides = Object.keys(overrides).length ? overrides : undefined
}
function promptSource(mode: Mode) {
  const selected = draft.promptFileSelections?.[mode]
  if (selected && draft.promptFiles?.some((file) => file.mode === mode && file.id === selected)) return selected
  const text = promptOverride(props.prompts ?? DEFAULT_PROMPTS, draft, mode)
  if (text === undefined) return ''
  return draft.promptFiles?.find((entry) => entry.mode === mode && entry.text === text)?.id ?? 'custom'
}
async function importPrompt(mode: Mode, event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importError.value = ''
  const session = promptSession
  try {
    if (!/\.md$/i.test(file.name) || file.size > 256 * 1024) throw new Error()
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (decoded.includes('\0')) throw new Error()
    const declaredMode = MODES.find((name) =>
      new RegExp('^#{1,6}\\s*整理方式[：:]\\s*' + name + '\\s*$', 'm').test(decoded),
    )
    if (declaredMode && declaredMode !== mode) {
      importError.value = '文件标注为「' + declaredMode + '」，请核对对应的整理方式。'
      return
    }
    const text = editablePromptText(mode, decoded)
    if (!text) throw new Error()
    if (session !== promptSession || !editingPrompts.value) return
    pendingImport.value = { id: crypto.randomUUID(), mode, name: file.name, text }
  } catch {
    importError.value = '请选择非空且不超过 256 KB 的 UTF-8 Markdown 指令文件。'
  }
}
function confirmPromptImport() {
  const file = pendingImport.value
  if (!file) return
  addPrompt(file)
  pendingImport.value = undefined
}
function addPrompt(file: PromptFile) {
  const editedLegacy = promptSource(file.mode) === 'custom' && promptText.value !== draft.promptOverrides?.[file.mode]
  if (!keepPromptEdits()) return false
  const files = [...(draft.promptFiles ?? [])]
  if (editedLegacy) {
    files.push({ id: crypto.randomUUID(), mode: file.mode, name: '自定义指令', text: promptText.value })
  }
  draft.promptFiles = [...files, file]
  selectPrompt(file.mode, file.id)
  return true
}
function createPrompt() {
  const mode = promptKey.value
  const name = newPrompt.value.name.trim()
  const text = editablePromptText(mode, newPrompt.value.text)
  if (!name || !text) {
    newPrompt.value.error = '请填写指令名称和正文。'
    return
  }
  if (!addPrompt({ id: crypto.randomUUID(), mode, name, text })) {
    newPrompt.value.error = '请先取消新建，补全当前指令的正文。'
    return
  }
  importError.value = ''
  newPrompt.value.open = false
}
function requestPromptDelete(id: string, close: () => void) {
  pendingDelete.value = draft.promptFiles?.find((file) => file.id === id)
  close()
}
function confirmPromptDelete() {
  const file = pendingDelete.value
  if (!file) return
  pendingDelete.value = undefined
  const wasSelected = promptSource(file.mode) === file.id
  const session = promptSession
  draft.promptFiles = draft.promptFiles?.filter((entry) => entry.id !== file.id)
  if (wasSelected) selectPrompt(file.mode, '')
  promptUndoToast = toast('已删除指令「' + file.name + '」。', {
    action: {
      label: '撤销',
      run: () => {
        if (saving.value || session !== promptSession || draft.promptFiles?.some((entry) => entry.id === file.id))
          return
        draft.promptFiles = [...(draft.promptFiles ?? []), file]
        if (wasSelected && !promptSource(file.mode)) {
          selectPrompt(file.mode, file.id)
        }
      },
    },
  })
}
function keepPromptEdits() {
  const mode = promptKey.value
  if (promptSource(mode)) {
    if (!promptText.value.trim()) {
      importError.value = '整理指令不能为空。'
      return false
    }
    const id = promptSource(mode)
    if (id && id !== 'custom')
      draft.promptFiles = draft.promptFiles?.map((file) =>
        file.id === id ? { ...file, text: promptText.value } : file,
      )
    draft.promptOverrides = { ...draft.promptOverrides, [mode]: promptText.value }
  }
  return true
}
function finishPromptEditor() {
  if (keepPromptEdits()) editingPrompts.value = false
}

type ImportedFont = NonNullable<Config['importedFonts']>[number]
const fontSearch = ref('')
const fontImportError = ref('')
const stagedFonts = new Map<string, Uint8Array<ArrayBuffer>>()
let fontChoice = 0

function clearUnusedStagedFonts() {
  const referenced = new Set((draft.importedFonts ?? []).flatMap((font) => ('fileId' in font ? [font.fileId] : [])))
  for (const id of stagedFonts.keys()) if (!referenced.has(id)) stagedFonts.delete(id)
}

function chooseFont(name: string) {
  fontChoice++
  fontName.value = name
}

async function chooseImportedFont(entry: ImportedFont) {
  const session = fontSession
  const choice = ++fontChoice
  fontImportError.value = ''
  try {
    await loadImportedFont(entry, readInterfaceFont, 'fileId' in entry ? stagedFonts.get(entry.fileId) : undefined)
    if (session === fontSession && choice === fontChoice && editingFont.value) fontName.value = entry.family
  } catch {
    if (session === fontSession && choice === fontChoice && editingFont.value)
      fontImportError.value = '无法加载这份字体。请删除后重新导入。'
  }
}

function removeImportedFont(entry: ImportedFont) {
  fontChoice++
  draft.importedFonts = draft.importedFonts?.filter((font) => font.family !== entry.family)
  if (fontName.value === entry.family) fontName.value = ''
}

async function importFont(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  fontImportError.value = ''
  const session = fontSession
  const choice = ++fontChoice
  try {
    if (!/\.(ttf|otf|ttc)$/i.test(file.name) || file.size > 25 * 1024 * 1024) throw new Error()
    const bytes = new Uint8Array(await file.arrayBuffer())
    const fileId = await fontFileId(bytes)
    const existing = draft.importedFonts?.find((font) => 'fileId' in font && font.fileId === fileId)
    const entry = existing ?? { family: 'ctmd-font-' + fileId, name: file.name, fileId }
    await loadImportedFont(entry, readInterfaceFont, bytes)
    if (session !== fontSession || choice !== fontChoice || !editingFont.value) return
    if (!existing) {
      stagedFonts.set(fileId, bytes)
      draft.importedFonts = [...(draft.importedFonts ?? []), entry]
    }
    fontName.value = entry.family
    fontSearch.value = ''
    if (existing) toast(`已导入「${entry.name}」。`)
  } catch {
    if (session !== fontSession || choice !== fontChoice || !editingFont.value) return
    fontImportError.value = '无法导入字体。请选择有效且不超过 25 MB 的 TTF、OTF 或 TTC 文件。'
  }
}
const fontFamilies = ref<[string, ...string[]][]>([])
const fontQuery = computed(() => fontSearch.value.trim().toLowerCase())
const filteredFonts = computed(() =>
  fontFamilies.value.filter((names) => names.some((name) => name.toLowerCase().includes(fontQuery.value))),
)
const filteredImports = computed(
  () => draft.importedFonts?.filter((entry) => entry.name.toLowerCase().includes(fontQuery.value)) ?? [],
)
const showDefaultFont = computed(() => defaultFontLabel.includes(fontQuery.value))
const showBundledFont = computed(() => !!bundledFontOption?.name.includes(fontQuery.value))
const fontListUnavailable = ref(false)
async function listFonts() {
  try {
    fontFamilies.value = (await listSystemFonts()).sort(([a], [b]) => a.localeCompare(b))
    fontListUnavailable.value = fontFamilies.value.length === 0
  } catch {
    fontListUnavailable.value = true
  }
}
const fontName = computed({
  get: () => draft.interfaceFont ?? '',
  set: (value: string) => {
    draft.interfaceFont = value || undefined
  },
})

const KINDS = SERVICE_KINDS

// ---- 每把密钥花了多少（F14，设计稿 设计稿/设置页/状态-费用.png）：按 usage.jsonl 里的密钥编号统计 ----
const dashboard = ref<InstanceType<typeof CollectionDashboard>>()
const usage = shallowRef<UsageRecord[]>([])
const usageState = ref('正在读取调用记录…')
let usageRequest = 0
async function loadUsage() {
  const id = ++usageRequest
  try {
    const data = await readUsage()
    if (id !== usageRequest) return
    usage.value = data
    usageState.value = ''
  } catch {
    if (id === usageRequest) usageState.value = '无法读取本机调用记录。'
  }
}
onMounted(loadUsage)
let refreshTimer: number | undefined
function refreshUsage() {
  window.clearTimeout(refreshTimer)
  refreshTimer = window.setTimeout(() => void loadUsage(), 250)
}
const stopUsage = onUsageRecorded(refreshUsage)
function refreshDashboard() {
  dashboard.value?.refresh()
  refreshUsage()
}
onBeforeUnmount(() => {
  stopUsage()
  usageRequest++
  window.clearTimeout(refreshTimer)
})
// 更换模型或密钥时，已保存的收费信息和编辑中的表单分开识别。
function serviceIds(source: () => Config['services']) {
  const ids = shallowRef<KeyIds>({})
  watch(
    () => KINDS.map((k) => source()[k].apiKey.trim()),
    async (keys, _, cleanup) => {
      let stale = false
      cleanup(() => {
        stale = true
      })
      ids.value = {}
      const result: KeyIds = {}
      await Promise.all(
        KINDS.map(async (k, i) => {
          if (keys[i]) result[k] = await keyId(keys[i])
        }),
      )
      if (!stale) ids.value = result
    },
    { immediate: true },
  )
  return ids
}
const keyIds = serviceIds(() => draft.services)
const savedIds = serviceIds(() => savedServices.value)
// ---- 单价（选填，F14，设计稿 状态-价格收起 / 展开）：平时收起，点“价格（选填）”展开 ----
const TOKEN_FIELDS: { key: keyof Price; label: string }[] = [
  { key: 'input', label: '输入' },
  { key: 'cachedInput', label: '缓存命中的输入' },
  { key: 'output', label: '输出' },
]
// 语音转写按音频时长计费（免费模型不用填）
const ASR_FIELDS: { key: keyof Price; label: string }[] = [{ key: 'perHour', label: '每小时音频' }]
const ALL_PRICE_KEYS: (keyof Price)[] = ['input', 'cachedInput', 'output', 'perHour']
const priceFields = (k: ServiceKind) => (k === 'asr' ? ASR_FIELDS : TOKEN_FIELDS)
const priceUnit = (k: ServiceKind) => (k === 'asr' ? '元 / 小时' : '元 / 百万 tokens')
// 价格区进入设置页时都收起；填过价格的，按钮上写“已填”
const priceOpen = reactive(Object.fromEntries(KINDS.map((k) => [k, false])) as Record<ServiceKind, boolean>)
/** 价格 → 三个输入框里的文字 */
const priceTexts = (p?: Price) => Object.fromEntries(ALL_PRICE_KEYS.map((key) => [key, String(p?.[key] ?? '')]))
/** 输入框里的原样文字：打到一半的“0.”不能被换成 0 或清空，所以不直接显示解析后的数字 */
const priceText = reactive(
  Object.fromEntries(KINDS.map((k) => [k, priceTexts(draft.services[k].price)])) as Record<
    ServiceKind,
    Record<keyof Price, string>
  >,
)
/** 输入框文字 → 单价：空着是没填（undefined），不是非负数是填错了（NaN） */
const parsePrice = (raw: string) => {
  if (!raw.trim()) return undefined
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : NaN
}
const savedPrice = (k: ServiceKind) => savedServices.value[k].price
/** 填的不是数字的那一项 */
const priceError = (k: ServiceKind) => {
  const field = priceFields(k).find((f) => Number.isNaN(parsePrice(priceText[k][f.key])))
  return field ? `${SERVICE_LABELS[k]}的${field.label}须为大于或等于 0 的数字，例如 0.02。` : undefined
}
/** 价格尚未保存：收起后“价格（选填）”旁边有个橙色小点 */
const priceDirty = (k: ServiceKind) =>
  !!priceError(k) || JSON.stringify(savedPrice(k) ?? null) !== JSON.stringify(draft.services[k].price ?? null)
/** 保存设置后，价格改过的服务在“价格（选填）”旁边闪几秒“✓ 已保存” */
const priceJustSaved = reactive<Partial<Record<ServiceKind, boolean>>>({})
/** 撤销设置时同时恢复价格输入框里的原样文字。 */
function resetPrice(k: ServiceKind) {
  const p = draft.services[k].price
  Object.assign(priceText[k], priceTexts(p))
  priceOpen[k] = false
}
/** 错误输入保留原价，保存时统一拦截；全部清空才去掉价格。 */
function setPrice(k: ServiceKind, f: keyof Price, raw: string) {
  priceText[k][f] = raw
  const v = parsePrice(raw)
  if (Number.isNaN(v)) return
  const price: Price = { ...draft.services[k].price, [f]: v }
  draft.services[k].price = Object.values(price).some((x) => x !== undefined) ? price : undefined
}

/** 测试连接那一行右边的小字；这把密钥还没用过时不显示 */
function spendText(k: ServiceKind): string {
  const id = keyIds.value[k]
  if (!id) return ''
  const s = summarize(usage.value, id, new Date())
  if (!s.calls) return ''
  // 同一把密钥可供不同模型使用，缺少任何一项价格都不能显示合计。
  if (s.unknown) return `当前密钥已调用 ${s.calls} 次`
  const y = (v: number) => (v === 0 ? ' 0 元' : formatYuan(v))
  return `当前密钥：本月${y(s.month)}，累计${y(s.total)}，共 ${s.calls} 次调用`
}

// ---- 抽出来的那张卡片：每次进入设置页都从“都没抽出”开始（页面每次重新创建） ----
const open = ref<string | null>(null)
/** 正在收回的卡片：收回动画放完之前，它的标签还留着往卡片里滑 */
const closing = ref<string | null>(null)

async function activate(id: string, fromTitle = false) {
  if (open.value === id && !fromTitle) return
  priceOrigin.value = undefined
  const before = snapshot()
  closing.value = open.value
  open.value = open.value === id ? null : id
  await nextTick()
  const done = animateSwitch(before, closing.value)
  // 标签缩回卡片的动画真正结束后才把它拿掉
  const was = closing.value
  await done
  if (closing.value === was) closing.value = null
}

// 切换动画，参考 Material 的“容器变形”：整个过程是一个容器在变形，动作同步、同一条曲线、文字不乱跑。
// 展开（像从文件柜里抽出一个文件夹）：
//   0～0.3 秒：卡片往下滑，让出标签的位置；同时标签从卡片后面往上滑出来——卡片下移多少，标签就上移多少，
//              标签在屏幕上停在原处；卡片左上角同时从圆角变直。标题文字全程原地不动。下面的卡片一起往下滑。
//   0.2 秒起：说明在卡片顶部淡入，接着设置内容向左滑开、淡入。
// 收回（倒着来，更快）：设置内容滑回右栏，说明淡入；标签滑回卡片里，同时卡片往上回到原位，左上角变回圆角
const OPEN = 300
const CLOSE = 240
const EASE = 'cubic-bezier(0.2, 0, 0, 1)' // 快出慢停（Material 的 emphasized decelerate）
type Snap = Map<Element, DOMRect>

function parts(): Element[] {
  return [...document.querySelectorAll('.settings [data-card], .settings [data-part]')]
}
function snapshot(): Snap {
  return new Map(parts().map((el) => [el, el.getBoundingClientRect()]))
}
function animateSwitch(before: Snap, closingId: string | null): Promise<unknown> {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve()
  let closed: Promise<unknown> = Promise.resolve()
  const run = (el: Element, frames: Keyframe[], opts: KeyframeAnimationOptions) =>
    el.animate(frames, { easing: EASE, fill: 'backwards', ...opts })
  // 展开时内容错开入场：第 i 块在 60 + 100×i 毫秒开始，每块 280ms：从下方 8px 淡入上来；
  // 带一点轻模糊，前 40% 的时间里就变清晰，后面都是清楚的（作者觉得模糊久了看着不清楚，不要回弹）
  const enter = (el: Element, i: number) =>
    run(
      el,
      [
        { opacity: 0, filter: 'blur(3px)', transform: 'translateY(8px)' },
        { filter: 'blur(0)', offset: 0.4 },
        { opacity: 1, filter: 'blur(0)', transform: 'none' },
      ],
      { duration: 280, delay: 60 + 100 * i },
    )
  // 收回时内容不错开，快速淡入到右栏的位置
  const fadeIn = (el: Element) => run(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 150, delay: 40 })
  // 先把所有新位置量完再开始动画（动画一开始，量到的位置就带上了位移）
  const after: Snap = snapshot()
  const moved = new Map<Element, number>()
  for (const card of document.querySelectorAll('.settings [data-card]')) {
    const a = before.get(card)
    if (a) moved.set(card, a.top - after.get(card)!.top)
  }
  for (const el of parts()) {
    const a = before.get(el)
    const b = after.get(el)
    if (!a || !b) continue
    const part = (el as HTMLElement).dataset.part
    const card = (part ? el.closest('[data-card]') : el) as HTMLElement
    const opening = card.classList.contains('open')
    const closing = card.dataset.card === closingId
    const dur = closing ? CLOSE : OPEN
    const dy = moved.get(card) ?? 0
    if (!part) {
      // 卡片：平移回原位置再滑过来。只用平移（交给显卡做，不用每帧重画整张卡片）；
      // 卡片变高时，下面的卡片同时往下滑，正好把多出来的部分盖住，看上去就是卡片在往下展开
      if (dy) run(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: dur })
      // 标签总是相对卡片升降一个标签的高度：展开时从卡片圆角的位置升上来，收回时降回去。
      // 上方的卡片没变时，卡片正好下移一个标签的高度，两者抵消，标签在屏幕上停在原处。
      // 卡片自己的圆角不变：标签的左上圆角从和它重合的位置升起，任何一帧轮廓左上角都是圆的
      const tab = el.querySelector('.tab-shape')
      const tabH = parseFloat(getComputedStyle(el).getPropertyValue('--tab-h')) || 0
      if (opening && tab) {
        run(tab, [{ transform: `translateY(${tabH}px)` }, { transform: 'none' }], { duration: dur })
      } else if (closing && tab) {
        closed = run(tab, [{ transform: 'none' }, { transform: `translateY(${tabH}px)` }], {
          duration: dur,
          fill: 'forwards',
        }).finished.catch(() => {})
      }
      continue
    }
    if (!opening && !closing) continue // 其他卡片里面不放动画
    // 卡片里的各块：先抵消卡片的位移，再从原来的屏幕位置滑到新位置
    const tx = a.left - b.left
    const ty = a.top - b.top - dy
    if (part === 'title') {
      // 标题：屏幕上几乎不动（只有和标签里位置的细微差别，跟着卡片同一条曲线走完）
      run(el, [{ transform: `translate(${tx}px, ${ty}px)` }, { transform: 'none' }], { duration: dur })
    } else if (part === 'desc') {
      // 说明是错开入场的第 1 块
      if (opening) enter(el, 0)
      else fadeIn(el)
    } else {
      // 设置内容：一组一组错开入场（容器在变形，内容不长距离搬家，就地出现）
      const blocks = [...el.children]
      if (opening) blocks.forEach((child, i) => enter(child, i + (card.querySelector('[data-part=desc]') ? 1 : 0)))
      else fadeIn(el)
    }
  }
  return closed
}

// ---- 收藏库（F31，设计稿 设计稿/设置页/状态-收藏库-Obsidian.webp、状态-收藏库-普通文件夹.webp） ----
const VAULT_KINDS = [
  { kind: 'obsidian', label: '连接 Obsidian 仓库' },
  { kind: 'folder', label: '保存到普通文件夹' },
] as const
const obsidianVaults = ref<{ name: string; path: string }[]>([])
onMounted(() => {
  if (props.forNote) return
  void listObsidianVaults()
    .then((v) => (obsidianVaults.value = v))
    .catch(() => {})
})
// 一层一层出现：先选仓库 → 选中后才显示连接结果 → 连上了才问存到哪个文件夹
/** 当前路径是不是 Obsidian 仓库（里面有 .obsidian）；null 表示还在查 */
const pathIsVault = ref<boolean | null>(null)
/** 在“连接 Obsidian 仓库”下亲手选过文件夹：只有这时才说“不是仓库”，切过来时原来的普通文件夹不算 */
const pickedHere = ref(false)
watch(
  () => draft.vaultPath,
  async (p) => {
    pathIsVault.value = null
    const r = p ? await dirExists(joinCollectionPath(p, '.obsidian')).catch(() => false) : false
    if (draft.vaultPath === p) pathIsVault.value = r // 查的过程中路径又变了，丢掉旧结果
  },
  { immediate: true },
)
const NOT_VAULT = '这个文件夹不是 Obsidian 仓库（里面没有 .obsidian 文件夹）。'
const vaultName = computed(() => draft.vaultPath.split(/[\\/]/).filter(Boolean).at(-1) ?? '')
const connected = computed(() => draft.vault.kind === 'obsidian' && !!draft.vaultPath && pathIsVault.value === true)

// 下拉框只列出已有文件夹；旁边的新建入口让这一行切换为输入框。
const subfolders = ref<string[]>([])
async function loadSubfolders() {
  if (props.forNote) return
  const p = draft.vaultPath
  const list = connected.value ? await listSubfolders(p).catch(() => []) : []
  if (draft.vaultPath === p) subfolders.value = list
}
watch(connected, loadSubfolders, { immediate: true })
const subfolderOptions = computed(() => {
  const cur = draft.vault.subfolder.trim()
  const all = cur && !subfolders.value.includes(cur) ? [cur, ...subfolders.value] : subfolders.value
  return [{ value: '', label: '仓库最外层（不另建文件夹）' }, ...all.map((f) => ({ value: f, label: f }))]
})
const subfolderChoice = computed({
  get: () => draft.vault.subfolder.trim(),
  set: (v: string) => {
    draft.vault.subfolder = v
    createdFolder.value = ''
  },
})
const subfolderError = computed(() => (connected.value ? checkSubfolder(draft.vault.subfolder) : null))
/** 笔记最后存成什么样：仓库 / 存放文件夹 / 领域 / 标题.md（领域文件夹在存第一条笔记时自动建） */
const notePathPreview = computed(() => `${storeLabel(draft)} / 领域 / 标题.md`)

const newFolder = ref(false)
/** 刚建好的文件夹名：显示“✓ 已新建文件夹”，换了别的选择就不再显示 */
const createdFolder = ref('')
async function onFolderCreated(name: string) {
  await loadSubfolders()
  draft.vault.subfolder = name
  createdFolder.value = name
  newFolder.value = false
}

// 选中方式下面的选中底块，换方式时滑过去（和标题栏的页面切换一样）；两个按钮宽度不同，按实际位置和宽度放
const kindEls = ref<HTMLElement[]>([])
const kindThumb = ref<Record<string, string>>({})
function placeKindThumb() {
  const el = kindEls.value[VAULT_KINDS.findIndex((v) => v.kind === draft.vault.kind)]
  if (el) kindThumb.value = { width: `${el.offsetWidth}px`, transform: `translateX(${el.offsetLeft}px)` }
}
onMounted(placeKindThumb)
watch(() => draft.vault.kind, placeKindThumb, { flush: 'post' })

/** 连上之后仓库列表收起来，点“更换”才展开 */
const changingVault = ref(false)
const showVaultList = computed(() => !connected.value || changingVault.value)
const VAULT_DESC = '选择笔记和图片的保存位置。'
/** 卡片收起时，说明换成当前存放位置，不点开也知道存在哪；还没选好时显示说明 */
const vaultStatus = computed(() => {
  if (!draft.vaultPath) return undefined
  if (draft.vault.kind === 'folder') return { label: '存放在普通文件夹', value: draft.vaultPath }
  return connected.value ? { label: '存放在 Obsidian 仓库', value: storeLabel(draft) } : undefined
})

function setVaultKind(kind: Config['vault']['kind']) {
  vaultProblem.value = ''
  Object.assign(draft, switchVaultKind(draft, kind))
  pickedHere.value = false
  newFolder.value = false
  createdFolder.value = ''
}
function chooseObsidianVault(path: string) {
  pickedHere.value = true
  changingVault.value = false
  if (draft.vaultPath !== path) {
    draft.vaultPath = path
    draft.vault.subfolder = ''
    newFolder.value = false
    createdFolder.value = ''
  }
}
async function pickObsidianFolder() {
  const p = await selectVaultFolder()
  if (p) await connectObsidianVault(p)
}

const vaultProblem = ref('')
async function usableFolder(path: string) {
  vaultProblem.value = ''
  if (await canSaveIn(path).catch(() => false)) return true
  vaultProblem.value = FOLDER_NOT_WRITABLE
  return false
}
async function connectObsidianVault(path: string) {
  if (await usableFolder(path)) chooseObsidianVault(path)
}

async function chooseVault() {
  const p = await selectVaultFolder()
  if (p && (await usableFolder(p))) draft.vaultPath = p
}

async function selectVaultFolder() {
  try {
    return await pickFolder(draft.vaultPath)
  } catch {
    toast('无法打开文件夹选择窗口，请重试。', { kind: 'error' })
  }
}

// ---- 服务 ----
const services = useModelServices(draft, savedServices, resetPrice)
const { state: edit, batch, todo, failed, problem, busy: testing, paused } = services
const serviceOptions = (kind: ServiceKind) =>
  Object.keys(PROVIDER_MODELS[kind]).map((key) => {
    // 选项来自服务商预设表。
    const value = key as Provider
    return { value, label: PROVIDERS[value].label }
  })
const testLabels = { idle: '测试连接', ok: '连接成功', testing: '测试中…', fail: '重新测试' }
const SERVICE_HELP: Record<ServiceKind, string> = {
  text: '用于整理文字、文档和音视频的转写内容。',
  vision: '用于识别图片中的文字、分析图片和视频画面。',
  asr: '将音频或视频中的说话内容转换成文字。',
}
function serviceState(k: ServiceKind) {
  if (!services.hasKey(k) || services.issue(k)) return 'missing'
  if (!services.changed(k) && !priceDirty(k)) return 'saved'
  return stashed.value ? 'stashed' : 'pending'
}
const stateLabels = { missing: '未配置', pending: '待保存', saved: '已保存', stashed: '已暂存' }
const progress = computed(() => {
  if (batch.value) return batch.value
  if (problem.value) return '请检查' + SERVICE_LABELS[problem.value] + '的配置。'
  if (paused.value) return '已取消验证，改动已保留。'
  if (stashed.value) return todo.value.length ? '已暂存，验证通过后才能启用。' : '验证通过，可保存设置。'
  if (failed.value) return SERVICE_LABELS[failed.value] + '未通过，原设置仍生效。'
  if (todo.value.length) return '保存时将验证 ' + todo.value.length + ' 项服务，可能产生费用。'
  if (KINDS.some((k) => services.changed(k) && edit[k].test === 'ok')) return '已通过验证，保存时无需重测'
  return props.firstRun && !pending.value ? '请完成配置后保存' : UNSAVED_CHANGES
})

const main = ref<HTMLElement>()
const priceOrigin = ref<{ open: string | null; top: number; kind: ServiceKind; wasOpen: boolean }>()
const priceBlocked = computed(() => KINDS.filter((k) => saving.value || services.changed(k) || priceDirty(k)))
async function showPrice(k: ServiceKind) {
  if (priceBlocked.value.includes(k)) return
  const scroller = main.value?.closest('.app-body')
  priceOrigin.value = {
    open: open.value,
    top: main.value?.querySelector('[data-card=stats]')?.getBoundingClientRect().top ?? 0,
    kind: k,
    wasOpen: priceOpen[k],
  }
  open.value = 'services'
  requested.value = []
  priceOpen[k] = true
  await nextTick()
  const field = k === 'asr' ? 'perHour' : draft.services[k].price?.input === undefined ? 'input' : 'output'
  const control = main.value?.querySelector<HTMLInputElement>(`[data-service="${k}"] [data-price="${field}"]`)
  control?.focus({ preventScroll: true })
  const price = control?.closest('.price')
  if (price && scroller) {
    const from = price.getBoundingClientRect()
    scroller.scrollTop += from.top - scroller.getBoundingClientRect().top - (scroller.clientHeight - from.height) * 0.58
  }
}
async function returnToFees() {
  const origin = priceOrigin.value
  if (!origin) return
  priceOrigin.value = undefined
  open.value = origin.open
  priceOpen[origin.kind] = origin.wasOpen || !!priceError(origin.kind)
  await nextTick()
  const scroller = main.value?.closest('.app-body')
  const card = main.value?.querySelector('[data-card=stats]')
  if (scroller && card) scroller.scrollTop += card.getBoundingClientRect().top - origin.top
  card?.querySelector<HTMLButtonElement>('[data-fees]')?.focus({ preventScroll: true })
}
const requested = ref<ServiceKind[]>([])
const nextService = computed(() => requested.value.slice(1).find((k) => !isServiceConfigured(draft.services[k])))
async function showServices(missing: ServiceKind[]) {
  const [k] = missing
  if (!k) return
  priceOrigin.value = undefined
  requested.value = missing
  open.value = 'services'
  await nextTick()
  const group = main.value?.querySelector<HTMLElement>(`[data-service="${k}"]`)
  if (!group) return
  const service = draft.services[k]
  const field = checkBaseUrl(service.baseUrl)
    ? 'address'
    : edit[k].provider === 'tencent' && !service.secretId
      ? 'secretId'
      : edit[k].idFailed
        ? 'appId'
        : !service.model.trim() && service.apiKey
          ? 'model'
          : 'key'
  group.querySelector<HTMLInputElement>(`input[data-field="${field}"]`)?.focus({ preventScroll: true })
  const scroller = group.closest('.app-body')
  if (scroller) {
    const rect = group.getBoundingClientRect()
    scroller.scrollTop +=
      rect.top - scroller.getBoundingClientRect().top - Math.max(0, (scroller.clientHeight - rect.height) / 2)
  }
}

// ---- 领域 ----
// 领域列表的增加、改名、删除马上生效、马上写进配置，不排在“保存设置”后面（它们本来就直接动收藏库里的文件夹）；
// 其余设置仍然点“保存设置”才生效，所以这里只把领域写进“上次保存的配置”，不连带保存别的未保存改动
/** 上次保存的配置里的收藏库位置（领域的文件夹操作都按它，不按还没保存的新位置） */
const savedRoot = () => notesRoot(JSON.parse(saved.value) as Config)
const domainBusy = ref(false)
let domainUndoToast: number | undefined
async function persistDomains(): Promise<boolean> {
  const base = JSON.parse(saved.value) as Config
  base.domains = JSON.parse(JSON.stringify(draft.domains))
  const wasBusy = domainBusy.value
  domainBusy.value = true
  try {
    await saveConfig(base)
  } catch (e) {
    draft.domains = (JSON.parse(saved.value) as Config).domains // 没存成就恢复成存好的样子
    domainError.value = `领域列表保存失败：${sentence(e)}`
    return false
  } finally {
    domainBusy.value = wasBusy
  }
  saved.value = JSON.stringify(base)
  emit('saved', base)
  return true
}

const newDomain = ref('')
const domainError = ref<string | null>(null)
const editingId = ref<number | null>(null)
const editingName = ref('')
/** 在领域列表的 v-for 里，所以是数组；同时只有一个 */
const renameInput = ref<HTMLInputElement[]>()

async function addDomain() {
  if (domainBusy.value || saving.value) return
  const err = checkDomainName(newDomain.value, draft.domains)
  domainError.value = err
  if (err) return
  // 新领域放在“其他”前面
  const at = draft.domains.findIndex((d) => d.id === OTHER_DOMAIN_ID)
  draft.domains.splice(at < 0 ? draft.domains.length : at, 0, {
    id: nextDomainId(draft.domains),
    name: newDomain.value.trim(),
  })
  const name = newDomain.value.trim()
  const root = savedRoot()
  domainBusy.value = true
  try {
    if (root) await ensureSubfolder(root, name)
  } catch {
    draft.domains = draft.domains.filter((item) => item.name !== name)
    domainError.value = '无法创建领域文件夹。'
    return
  } finally {
    domainBusy.value = false
  }
  newDomain.value = ''
  if (await persistDomains()) toast(`已新增领域「${name}」。`)
}

async function recreateDomain(domain: Domain) {
  if (domainBusy.value || saving.value) return
  domainBusy.value = true
  domainError.value = null
  try {
    await ensureSubfolder(savedRoot(), domain.name)
    delete domain.missing
    if (await persistDomains()) toast('已重建领域文件夹。')
  } catch {
    domainError.value = '无法重建领域文件夹。'
  } finally {
    domainBusy.value = false
  }
}

async function forgetMissingDomain(id: number) {
  if (domainBusy.value || saving.value) return
  draft.domains = draft.domains.filter((item) => item.id !== id)
  if (await persistDomains()) toast('已移除领域。')
}

function startRename(id: number, name: string) {
  if (domainBusy.value || saving.value) return
  editingId.value = id
  editingName.value = name
  domainError.value = null
  void nextTick(() => renameInput.value?.[0]?.focus())
}

async function finishRename() {
  if (domainBusy.value || saving.value) return
  const d = draft.domains.find((x) => x.id === editingId.value)
  if (!d) return
  const err = checkDomainName(editingName.value, draft.domains, d.id)
  domainError.value = err
  if (err) return
  const name = editingName.value.trim()
  if (name === d.name) {
    editingId.value = null
    return
  }
  const base = JSON.parse(saved.value) as Config
  base.domains = base.domains.map((entry) => (entry.id === d.id ? { ...entry, name } : entry))
  domainBusy.value = true
  try {
    const warnings = await renameDomain(base.vaultPath ? notesRoot(base) : null, d.name, name, base)
    d.name = name
    saved.value = JSON.stringify(base)
    editingId.value = null
    emit('saved', base)
    toast(`领域已改名为「${name}」。`)
    if (warnings.length) domainError.value = '这些笔记的领域属性需要检查。' + warnings.join('；')
  } catch (e) {
    domainError.value = `领域改名失败：${String(e)}`
  } finally {
    domainBusy.value = false
  }
}

/** 确认一次后文件夹进回收站、领域马上从列表里去掉，几秒内可以撤销 */
const askRemove = ref<{
  domain: Domain
  root: string
  contents: Awaited<ReturnType<typeof countDomainNotes>>
  changed?: boolean
} | null>(null)
async function removeDomain(id: number) {
  if (domainBusy.value || saving.value) return
  const d = draft.domains.find((x) => x.id === id)
  if (!d) return
  domainError.value = null
  domainBusy.value = true
  try {
    const root = savedRoot()
    const contents = root ? await countDomainNotes(root, d.name) : { notes: 0, otherFiles: 0, revision: '' }
    askRemove.value = { domain: d, root, contents }
  } catch (e) {
    domainError.value = `无法读取领域文件夹“${d.name}”：${sentence(e)}`
  } finally {
    domainBusy.value = false
  }
}

/** 把文件夹（连同笔记和只有它们在用的图片）放进回收站，再把领域从列表里去掉并马上保存；几秒内可以撤销 */
async function confirmRemove() {
  if (domainBusy.value || saving.value) return
  const a = askRemove.value
  askRemove.value = null
  if (!a) return
  const d = a.domain
  const at = draft.domains.findIndex((x) => x.id === d.id)
  if (at < 0) return
  const root = a.root
  if (root !== savedRoot()) {
    domainError.value = '收藏库已切换，请重新确认删除范围。'
    return
  }
  domainBusy.value = true
  try {
    let images: string[] = []
    let deleted = false
    let recycleIds: string[] | null = null
    try {
      if (root) {
        const result = await deleteDomain(root, d.name, a.contents.revision)
        images = result.images
        deleted = result.existed
        recycleIds = result.recycleIds
      }
    } catch (e) {
      if (String(e).includes('领域里的文件有变化')) {
        try {
          askRemove.value = { domain: d, root, contents: await countDomainNotes(root, d.name), changed: true }
          return
        } catch (error) {
          domainError.value = `无法读取领域文件夹“${d.name}”：${sentence(error)}`
          return
        }
      }
      domainError.value = `领域文件夹删除失败：${sentence(e)}`
      return
    }
    draft.domains.splice(at, 1)
    if (!(await persistDomains())) {
      if (deleted) {
        try {
          if (!recycleIds) throw new Error('无法确认本次删除的文件。')
          await restoreDomain(root, d.name, images, recycleIds)
          domainError.value += ' 删除未生效，文件夹已恢复。'
        } catch (e) {
          domainError.value += ` 自动恢复失败。请从 ${systemTrashName}恢复“${d.name}”及相关图片。详情：${String(e)}`
        }
      }
      return
    }
    domainUndoToast = toast(
      deleted
        ? `已删除领域“${d.name}”，${a.contents.notes ? `文件夹及 ${a.contents.notes} 篇笔记` : '文件夹'}已移入${trashName}。`
        : `已删除领域“${d.name}”。`,
      {
        action:
          !deleted || recycleIds
            ? {
                label: '撤销',
                run: async () => {
                  if (savedRoot() !== root) {
                    toast(`收藏库已切换，请切回原收藏库后从${trashName}恢复。`, { kind: 'error' })
                    return
                  }
                  if (domainBusy.value || saving.value) {
                    domainError.value = '设置正在保存，暂时无法撤销。'
                    return
                  }
                  domainBusy.value = true
                  try {
                    if (recycleIds) await restoreDomain(root, d.name, images, recycleIds)
                    if (!draft.domains.some((x) => x.id === d.id || x.name === d.name))
                      draft.domains.splice(Math.min(at, draft.domains.length), 0, d)
                    const restoredDomains = [...draft.domains]
                    if (await persistDomains()) toast(`已恢复领域「${d.name}」。`)
                    else {
                      draft.domains = restoredDomains
                      domainError.value += ' 文件已恢复。请点击“保存设置”更新领域列表。'
                    }
                  } catch (e) {
                    toast(`撤销失败：${sentence(e)}`, { kind: 'error' })
                  } finally {
                    domainBusy.value = false
                  }
                },
              }
            : undefined,
      },
    )
  } finally {
    domainBusy.value = false
  }
}

// ---- 保存 ----
const saveError = ref<string | null>(null)
const saving = ref(false)
// 服务验证可以取消，开始写入后要等结果，避免提示「已放弃」但配置实际已保存。
const committing = computed(() => saving.value && !batch.value)
/** 保存成功后左边显示 3 秒“✓ 已保存” */
const justSaved = ref(false)
let justSavedTimer: number | undefined

/** 有没保存的改动（含刚粘贴、还没写进配置的新密钥） */
const pending = computed(() => dirty.value || KINDS.some((k) => priceError(k)))
/** 保存条：有改动、第一次使用、刚保存完（显示“已保存”）时浮在底部，其余时间不出现 */
const barShown = computed(() => pending.value || !!baseline.value.pendingServices || props.firstRun || justSaved.value)
onBeforeUnmount(() => window.clearTimeout(justSavedTimer))

// 只在保存条实际遮住当前操作时挪动设置页。跟踪同组的测试结果和价格校验，避免给整个窗口永久留白。
const saveBar = ref<HTMLElement>()
const activeControl = ref<HTMLElement>()
function trackControl(event: Event) {
  if (!(event.target instanceof Element)) return
  const control = event.target.closest<HTMLElement>('input, textarea, select, button')
  activeControl.value = control && !control.closest('.save-bar, .title-text, .service-head') ? control : undefined
}
watch(
  [saveBar, activeControl],
  ([bar, control], _, onCleanup) => {
    const scroller = bar?.closest('.app-body')
    if (!bar || !control || !scroller || typeof ResizeObserver === 'undefined') return
    const service = control.closest('.service')
    const observer = new ResizeObserver(() => {
      if (!control.isConnected || !barShown.value) return
      const box = bar.getBoundingClientRect()
      // 入场时有位移，按最终位置计算，避免动画结束后还挡住一小截。
      const style = getComputedStyle(bar)
      const bottom = window.innerHeight - parseFloat(style.bottom)
      const top = bottom - box.height
      const related =
        control.closest('.price') || control.matches('.price-toggle')
          ? service?.querySelector('.price')
          : service?.querySelector('.row')
      let delta = 0
      for (const el of [control, service?.querySelector(':scope > .err'), related]) {
        if (!el) continue
        const r = el.getBoundingClientRect()
        if (r.right > box.left && r.left < box.right && r.top < bottom && r.bottom > top)
          delta = Math.max(delta, r.bottom - top)
      }
      if (delta > 0)
        scroller.scrollBy({
          top: Math.ceil(delta + parseFloat(style.paddingTop)),
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        })
    })
    observer.observe(bar)
    observer.observe(service ?? control)
    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)

/** 撤销：恢复成上次保存的样子 */
async function storePending(remove = false) {
  if (domainBusy.value || saving.value) return false
  const snapshot = JSON.parse(saved.value) as Config
  if (remove) delete snapshot.pendingServices
  else snapshot.pendingServices = JSON.parse(JSON.stringify(draft.services))
  saving.value = true
  saveError.value = null
  try {
    await saveConfig(snapshot)
    saved.value = JSON.stringify(snapshot)
    emit('saved', snapshot)
    return true
  } catch (e) {
    saveError.value = String(e)
    return false
  } finally {
    saving.value = false
  }
}
async function revert() {
  if (domainBusy.value || saving.value) return
  if (baseline.value.pendingServices && !(await storePending(true))) return
  invalidatePromptUndo()
  const snapshot = JSON.parse(saved.value) as Config
  for (const key of Object.keys(draft) as (keyof Config)[]) {
    if (!Object.hasOwn(snapshot, key)) Reflect.deleteProperty(draft, key)
  }
  Object.assign(draft, snapshot)
  clearUnusedStagedFonts()
  services.reset()
  for (const k of KINDS) {
    resetPrice(k)
  }
  saveError.value = null
}
/** 只确认本次提交的快照；没有剩余改动时才返回 true，允许切页或关闭。 */
async function save(): Promise<boolean> {
  if (saving.value || domainBusy.value) return false
  for (const k of KINDS) {
    const error = priceError(k)
    if (error) {
      priceOpen[k] = true
      saveError.value = error
      void activate('services')
      return false
    }
  }
  if (testing.value) return false
  if (problem.value) {
    await showServices([problem.value])
    return false
  }
  const priceChanged = KINDS.filter(priceDirty)
  saveError.value = null
  if (draft.vault.kind === 'obsidian') {
    if (!connected.value) {
      saveError.value = '请选择 Obsidian 仓库。'
      return false
    }
    if (subfolderError.value) {
      saveError.value = subfolderError.value
      return false
    }
  }
  invalidatePromptUndo()
  saving.value = true
  try {
    const submitted: Config = JSON.parse(JSON.stringify(draft))
    const queue = todo.value
    if (queue.length) {
      const invalid = await services.verify(queue)
      if (invalid) {
        if (!disposed && !paused.value) await showServices([invalid])
        return false
      }
      if (disposed || todo.value.length || problem.value) return false
    }
    submitted.services = services.prepared()
    if (submitted.vault.kind === 'obsidian' && submitted.vaultPath && submitted.vault.subfolder.trim())
      await ensureSubfolder(submitted.vaultPath, submitted.vault.subfolder.trim())
    if (submitted.vaultPath && notesRoot(submitted) !== savedRoot())
      submitted.domains = (await inspectCollection({ ...submitted, domains: defaultConfig().domains })).config.domains
    for (const font of submitted.importedFonts ?? []) {
      if (!('fileId' in font)) continue
      const bytes = stagedFonts.get(font.fileId)
      if (bytes && (await storeInterfaceFont(bytes)) !== font.fileId) throw new Error('字体文件校验失败。')
    }
    await saveConfig(submitted)
    for (const font of submitted.importedFonts ?? []) {
      if ('fileId' in font) stagedFonts.delete(font.fileId)
    }
    clearUnusedStagedFonts()
    if (notesRoot(draft) === notesRoot(submitted)) draft.domains = submitted.domains
    services.commit(submitted.services)
    saved.value = JSON.stringify(submitted)
    emit('saved', submitted)
    for (const k of priceChanged) if (!priceDirty(k)) priceJustSaved[k] = true
    justSaved.value = true
    window.clearTimeout(justSavedTimer)
    justSavedTimer = window.setTimeout(() => {
      justSaved.value = false
      for (const k of KINDS) priceJustSaved[k] = false
    }, 1200)
    if (!pending.value && priceOrigin.value && priceChanged.includes(priceOrigin.value.kind)) await returnToFees()
    // 保存期间的新输入仍待保存，切页/关闭入口必须继续留在设置页。
    return !pending.value
  } catch (e) {
    saveError.value = String(e)
    return false
  } finally {
    saving.value = false
  }
}
async function saveFromBar() {
  if (!(await save()) || !props.forNote) return
  // 等 pending 通知父组件，防止刚保存完又询问是否保存。
  await nextTick()
  if (!pending.value && !disposed) emit('returnNote')
}

// ---- 有没保存的改动：告诉外面（切换页面前要问），关闭软件时自己问 ----
watch(pending, (v) => emit('pending', v))
watch(domainBusy, (v) => emit('domainBusy', v), { flush: 'sync' })
// 同一收藏库的目录扫描只同步领域，不把其他尚未保存的输入标成已保存。
watch(
  () => props.config.domains,
  (domains) => {
    const base = JSON.parse(saved.value) as Config
    if (notesRoot(props.config) !== notesRoot(base) || JSON.stringify(domains) === JSON.stringify(base.domains)) return
    const local = draft.domains.filter((d) => !base.domains.some((old) => old.name === d.name))
    base.domains = JSON.parse(JSON.stringify(domains))
    saved.value = JSON.stringify(base)
    // 撤销删除后若写配置失败，保留等待下次保存的领域。
    draft.domains = mergeCollectionDomains(
      base,
      local.map((d) => d.name),
    ).domains
  },
)
defineExpose({ save, openPromptEditor, showServices, saving, committing, refreshDashboard, readingPreview })

const askClose = ref(false)
async function closeSoftware() {
  if ((await props.beforeClose?.()) === false) askClose.value = false
  else await destroyWindow()
}
async function saveAndClose() {
  if (await save()) await closeSoftware()
  else askClose.value = false // 没存成：留在设置页，保存条上会写原因
}
let unguard: (() => void) | undefined
let disposed = false
onBeforeUnmount(() => {
  invalidatePromptUndo()
  if (domainUndoToast !== undefined) dismiss(domainUndoToast)
  disposed = true
  unguard?.()
})
onMounted(() => {
  guardClose(
    () => domainBusy.value || (pending.value && !props.firstRun) || committing.value || (props.forNote && saving.value),
    () => {
      if (committing.value || (saving.value && props.forNote)) return
      if (domainBusy.value) toast('领域操作尚未完成，请稍后关闭。', { kind: 'error' })
      else askClose.value = true
    },
    props.forNote,
  )
    .then((f) => {
      if (disposed) f()
      else unguard = f
    })
    .catch(() => {}) // 浏览器预览里没有窗口
})
</script>

<template>
  <main
    ref="main"
    class="settings"
    aria-label="设置"
    @focusin="trackControl"
    @input="trackControl"
    @click="trackControl"
  >
    <p v-if="firstRun" class="banner">请选择收藏库并配置三项模型服务，然后保存设置。</p>
    <div v-if="forNote" class="return-note">
      <button v-press class="link" :disabled="saving" @click="emit('returnNote')">
        <ChevronLeft :size="16" />返回笔记
      </button>
    </div>
    <SettingCard
      v-else
      id="vault"
      title="收藏库"
      :desc="VAULT_DESC"
      :status="vaultStatus"
      :open="open === 'vault'"
      :closing="closing === 'vault'"
      @activate="activate('vault', $event)"
    >
      <div class="vault-kinds" role="radiogroup" aria-label="收藏库方式">
        <span class="vault-thumb" :style="kindThumb" aria-hidden="true" />
        <button
          v-for="v in VAULT_KINDS"
          ref="kindEls"
          :key="v.kind"
          v-press
          class="vault-kind"
          :class="{ on: draft.vault.kind === v.kind }"
          role="radio"
          :aria-checked="draft.vault.kind === v.kind"
          @click="setVaultKind(v.kind)"
        >
          {{ v.label }}
        </button>
      </div>
      <div v-if="draft.vault.kind === 'folder'" class="row">
        <span class="path" :class="{ missing: !draft.vaultPath }">{{ draft.vaultPath || '未配置' }}</span>
        <button v-press class="soft" @click="chooseVault">选择文件夹</button>
      </div>
      <p v-if="vaultProblem" class="err" role="alert">{{ vaultProblem }}</p>
      <div v-if="draft.vault.kind !== 'folder'" class="obsidian">
        <div v-if="showVaultList" class="field">
          <span v-if="obsidianVaults.length">找到 {{ obsidianVaults.length }} 个 Obsidian 仓库，请选择一个。</span>
          <span v-else>未找到 Obsidian 仓库，请手动选择仓库文件夹。</span>
          <ul v-if="obsidianVaults.length" class="vault-list" role="radiogroup" aria-label="Obsidian 仓库">
            <li v-for="v in obsidianVaults" :key="v.path">
              <button
                v-press
                class="vault-item"
                role="radio"
                :aria-checked="draft.vaultPath === v.path"
                @click="connectObsidianVault(v.path)"
              >
                <component
                  :is="draft.vaultPath === v.path ? CircleCheck : Circle"
                  :size="16"
                  class="vault-radio"
                  aria-hidden="true"
                />
                <span class="vault-name" :title="v.name">{{ v.name }}</span>
                <span class="vault-path" :title="v.path">{{ v.path }}</span>
              </button>
            </li>
          </ul>
        </div>
        <div v-if="showVaultList">
          <button v-press class="vault-other" @click="pickObsidianFolder">
            {{ obsidianVaults.length ? '选择其他文件夹' : '选择文件夹' }}
          </button>
        </div>
        <p v-if="connected" class="ok vault-state">
          <Check :size="16" aria-hidden="true" />已连接：{{ vaultName }}
          <button v-press class="vault-other" @click="changingVault = !changingVault">
            {{ changingVault ? '收起' : '更换' }}
          </button>
        </p>
        <p v-else-if="pickedHere && pathIsVault === false" class="err vault-state">{{ NOT_VAULT }}</p>
        <div v-if="connected" class="field folder-field">
          <span>存放文件夹</span>
          <NewFolderField
            v-if="newFolder"
            :vault="draft.vaultPath"
            :existing="subfolders"
            @cancel="newFolder = false"
            @created="onFolderCreated"
          />
          <div v-else class="folder-choice">
            <SelectBox v-model="subfolderChoice" :options="subfolderOptions" accessible-label="存放文件夹" size="md" />
            <button v-press class="soft" @click="newFolder = true"><Plus :size="16" />新建文件夹</button>
          </div>
          <span v-if="!newFolder && subfolderError" class="err">{{ subfolderError }}</span>
          <template v-else-if="!newFolder">
            <span v-if="createdFolder" class="ok vault-state">
              <Check :size="16" aria-hidden="true" />文件夹“{{ createdFolder }}”已创建；保存设置后使用。
            </span>
            <span class="vault-hint">保存路径：{{ notePathPreview }}</span>
          </template>
        </div>
      </div>
    </SettingCard>

    <SettingCard
      id="services"
      :title="forNote ? 'AI 服务' : '模型服务'"
      desc="分别配置文字整理、看图理解和语音转写服务。测试连接和保存时的验证可能产生费用。"
      :open="open === 'services'"
      :closing="closing === 'services'"
      @activate="activate('services', $event)"
    >
      <div v-for="k in KINDS" :key="k" class="service" :data-service="k" :class="{ targeted: requested[0] === k }">
        <div class="service-head">
          <h3>{{ SERVICE_LABELS[k] }}</h3>
          <InfoTip :text="SERVICE_HELP[k]" />
          <span class="service-status" :class="serviceState(k)">{{ stateLabels[serviceState(k)] }}</span>
          <button v-if="priceOrigin?.kind === k" v-press class="link" @click="returnToFees">返回 AI 费用</button>
          <button
            v-if="requested[0] === k && nextService"
            v-press
            class="next-service"
            @click="showServices([nextService, k])"
          >
            还需配置{{ SERVICE_LABELS[nextService] }}
          </button>
        </div>
        <ServiceFields
          :k="k"
          :service="draft.services[k]"
          :editor="services"
          :providers="serviceOptions(k)"
          :inert="!!batch"
        />
        <p v-if="services.issue(k)" class="err">{{ services.issue(k) }}</p>
        <div class="row">
          <button
            v-press
            class="soft small connection"
            :class="'is-' + edit[k].test"
            :disabled="
              saving ||
              edit[k].test === 'testing' ||
              edit[k].gettingId ||
              edit[k].ask ||
              !!services.issue(k) ||
              !services.hasKey(k)
            "
            :aria-label="
              SERVICE_LABELS[k] + '，' + (edit[k].test === 'ok' ? '连接成功，可重新测试' : testLabels[edit[k].test])
            "
            @mouseenter="edit[k].retest = edit[k].test === 'ok'"
            @mouseleave="edit[k].retest = false"
            @focus="edit[k].retest = edit[k].test === 'ok'"
            @blur="edit[k].retest = false"
            @click="services.manualTest(k)"
          >
            <LoaderCircle v-if="edit[k].test === 'testing'" :size="14" class="test-spinner" aria-hidden="true" />
            <Check v-else-if="edit[k].test === 'ok' && !edit[k].retest" :size="14" aria-hidden="true" />
            {{ edit[k].test === 'ok' && edit[k].retest ? '重新测试' : testLabels[edit[k].test] }}
          </button>
          <button v-press class="price-toggle" :aria-expanded="priceOpen[k]" @click="priceOpen[k] = !priceOpen[k]">
            价格（{{
              draft.services[k].price ? (priceComplete(k, draft.services[k]) ? '已填写' : '未填全') : '选填'
            }}）<ChevronRight :size="14" class="chev" :class="{ down: priceOpen[k] }" aria-hidden="true" />
            <span v-if="!priceOpen[k] && priceDirty(k)" class="dot" title="价格修改尚未保存" />
          </button>
          <Transition name="fade">
            <span v-if="priceJustSaved[k]" class="price-saved"><Check :size="14" aria-hidden="true" />已保存</span>
          </Transition>
          <span v-if="edit[k].error" class="err" role="alert">{{ edit[k].error }}</span>
          <CopyErrorButton v-if="edit[k].detail" :detail="edit[k].detail" />
          <span v-if="edit[k].info" class="service-info" role="status">{{ edit[k].info }}</span>
          <button v-if="edit[k].listFailed" v-press class="link" @click="services.load(k)">重试</button>
          <span v-if="spendText(k)" class="spend">{{ spendText(k) }}</span>
        </div>
        <div v-if="edit[k].ask" class="row test-notice" @keydown.esc="edit[k].ask = false">
          <span>将发送一段示例语音测试转写和回听，可能产生费用。</span>
          <button v-press class="link" @click="edit[k].ask = false">取消</button>
          <button v-press class="soft small" @click="services.manualTest(k)">继续测试</button>
        </div>
        <div v-if="priceOpen[k]" class="price" :inert="!!batch">
          <label v-for="f in priceFields(k)" :key="f.key" class="price-field">
            <span class="price-label">{{ f.label }}</span>
            <span class="price-input">
              <input
                :value="priceText[k][f.key]"
                :data-price="f.key"
                :aria-label="SERVICE_LABELS[k] + '，' + f.label + '单价，' + priceUnit(k)"
                inputmode="decimal"
                placeholder="未填"
                @input="setPrice(k, f.key, ($event.target as HTMLInputElement).value)"
              />
              <span class="unit">{{ priceUnit(k) }}</span>
            </span>
          </label>
          <p class="price-note">
            {{
              k === 'asr'
                ? '选填，用于估算音频转写费用；免费模型无需填写。以服务商账单为准。'
                : '选填，用于估算费用。价格请查服务商官网，实际费用以账单为准。部分服务商分时段定价，高峰时段费用可能更高。'
            }}
          </p>
          <div class="price-actions">
            <span v-if="priceError(k)" class="price-status">{{ priceError(k) }}</span>
            <button v-press class="price-collapse" @click="priceOpen[k] = false">
              收起<ChevronRight :size="14" class="collapse-arrow" />
            </button>
          </div>
        </div>
      </div>
    </SettingCard>

    <SettingCard
      v-if="!forNote"
      id="domains"
      title="领域"
      desc="整理时 AI 会把内容放进合适的领域；没有合适的领域时，会在确认页建议新建一个。也可以在这里自己添加。"
      :open="open === 'domains'"
      :closing="closing === 'domains'"
      @activate="activate('domains', $event)"
    >
      <ul class="domains" :inert="domainBusy || saving">
        <li v-for="d in draft.domains" :key="d.id">
          <template v-if="editingId === d.id">
            <input ref="renameInput" v-model="editingName" @keyup.enter="finishRename" @keyup.esc="editingId = null" />
            <button v-press class="link" @click="finishRename">确定</button>
            <button v-press class="link" @click="editingId = null">取消</button>
          </template>
          <template v-else-if="d.missing">
            <span>{{ d.name }}（文件夹已不存在）</span>
            <button v-press class="link" @click="recreateDomain(d)">重建文件夹</button>
            <button v-press class="link danger" @click="forgetMissingDomain(d.id)">从领域列表移除</button>
          </template>
          <template v-else>
            <button class="chip-name" title="点击改名" @click="startRename(d.id, d.name)">{{ d.name }}</button>
            <span v-if="d.folderIssue" :title="d.folderIssue" class="err">{{ d.folderIssue }}</span>
            <button
              v-if="d.id !== OTHER_DOMAIN_ID"
              v-press="'icon'"
              class="chip-x hit-area"
              :aria-label="`删除领域 ${d.name}`"
              @click="removeDomain(d.id)"
            >
              <X :size="13" />
            </button>
          </template>
        </li>
      </ul>
      <div class="row">
        <input
          v-model="newDomain"
          class="grow"
          :disabled="domainBusy || saving"
          placeholder="新领域名"
          @keyup.enter="addDomain"
        />
        <button v-press class="soft" :disabled="domainBusy || saving" @click="addDomain">添加</button>
      </div>
      <p v-if="domainError" class="err">{{ domainError }}</p>
    </SettingCard>

    <UnsavedDialog
      v-if="askClose"
      :busy="saving"
      :lock-while-saving="forNote || committing"
      @save="saveAndClose"
      @discard="closeSoftware"
      @stay="askClose = false"
    >
      <p v-if="closeNotice?.()">新增页还有内容：{{ closeNotice() }}</p>
    </UnsavedDialog>

    <!-- 删除领域：一次确认中说明笔记数、回收站和撤销 -->
    <NoticeDialog
      v-if="askRemove"
      :title="`删除领域“${askRemove.domain.name}”？`"
      tone="error"
      danger
      cancel-text="取消"
      ok-text="删除"
      @cancel="askRemove = null"
      @ok="confirmRemove"
    >
      <p v-if="askRemove.changed" class="field-error">领域里的文件有变化，请重新确认。</p>
      <template v-if="askRemove.contents.revision">
        <p>
          整个领域文件夹将移入 {{ systemTrashName }}，包含 {{ askRemove.contents.notes }} 篇笔记和
          {{ askRemove.contents.otherFiles }} 个其他文件。
        </p>
        <p>仅由这些笔记引用的附件也会移入{{ trashName }}。</p>
      </template>
      <template v-else>
        <p>将删除该领域设置；如有同名文件夹，也会移入 {{ systemTrashName }}。</p>
        <p>删除后可在提示条中撤销。</p>
      </template>
    </NoticeDialog>

    <SettingCard
      v-if="!forNote"
      id="prompts"
      title="整理指令"
      desc="为每种整理方式选择指令。可以使用系统默认、编辑自定义指令或导入 Markdown 文件。"
      :open="open === 'prompts'"
      :closing="closing === 'prompts'"
      @activate="activate('prompts', $event)"
    >
      <div v-if="open === 'prompts'" class="settings-shortcuts">
        <button
          v-for="mode in MODES"
          :key="mode"
          type="button"
          class="settings-entry"
          @click.stop="openPromptEditor(mode)"
        >
          {{ mode }}<ChevronRight :size="14" aria-hidden="true" />
        </button>
      </div>
      <span v-else class="prompts-summary">管理四种整理方式的指令<ChevronRight :size="14" aria-hidden="true" /></span>
    </SettingCard>
    <NoticeDialog
      v-if="editingPrompts"
      class="prompt-editor"
      :title="'编辑' + promptKey + '指令'"
      cancel-text="取消"
      ok-text="完成"
      @cancel="cancelPromptEditor"
      @ok="finishPromptEditor"
    >
      <div class="custom-settings">
        <div class="editor-toolbar">
          <SelectBox
            :model-value="promptSource(promptKey)"
            :options="promptOptions"
            accessible-label="指令来源"
            @update:model-value="selectPrompt(promptKey, String($event))"
          >
            <template #option-action="{ value, close }">
              <button
                v-if="value && value !== 'custom'"
                type="button"
                class="prompt-remove"
                aria-label="删除指令"
                @click.stop="requestPromptDelete(String(value), close)"
              >
                <X :size="16" class="prompt-remove-icon" aria-hidden="true" />
              </button>
            </template>
          </SelectBox>
          <button type="button" class="soft" @click="newPrompt = { open: true, name: '', text: '', error: '' }">
            新建指令
          </button>
          <button type="button" class="soft" @click="promptUpload?.click()">导入 Markdown</button>
          <input ref="promptUpload" hidden type="file" accept=".md" @change="importPrompt(promptKey, $event)" />
        </div>
        <p v-if="importError" role="alert">{{ importError }}</p>
        <div class="prompt-field">
          <p id="prompt-editor-hint">
            {{
              promptSource(promptKey)
                ? '请核对指令与当前整理方式是否相符，点「完成」后可保存设置。'
                : '系统默认指令为只读，可选中文字复制。'
            }}
          </p>
          <textarea
            v-model="promptText"
            :readonly="!promptSource(promptKey)"
            aria-label="整理指令"
            aria-describedby="prompt-editor-hint"
            rows="11"
          />
          <p v-if="promptSource(promptKey) && lacksPromptInstruction(promptText)" class="prompt-warning" role="status">
            {{ promptWarning }}
          </p>
        </div>
        <details v-if="requiredPromptText(promptKey)">
          <summary>查看返回格式</summary>
          <pre>{{ requiredPromptText(promptKey) }}</pre>
        </details>
      </div>
    </NoticeDialog>
    <NoticeDialog
      v-if="newPrompt.open"
      :title="'新建' + promptKey + '指令'"
      cancel-text="取消"
      ok-text="完成"
      @cancel="newPrompt.open = false"
      @ok="createPrompt"
    >
      <div class="custom-settings">
        <label>指令名称 <input v-model="newPrompt.name" type="text" maxlength="128" /></label>
        <div class="new-prompt-body">
          <label>指令正文 <textarea v-model="newPrompt.text" rows="8" placeholder="输入 Markdown 指令" /></label>
          <p v-if="newPrompt.error" class="new-prompt-error" role="alert">{{ newPrompt.error }}</p>
          <p v-else-if="lacksPromptInstruction(newPrompt.text)" class="prompt-warning" role="status">
            {{ promptWarning }}
          </p>
        </div>
      </div>
    </NoticeDialog>
    <NoticeDialog
      v-if="pendingImport"
      :title="duplicateImport ? '发现重复指令' : '确认导入指令'"
      cancel-text="取消"
      :ok-text="duplicateImport ? '仍然导入' : '确认导入'"
      @cancel="pendingImport = undefined"
      @ok="confirmPromptImport"
    >
      <p v-if="duplicateImport">
        「{{ pendingImport.name }}」与已导入的「{{ duplicateImport.name }}」内容一致，仍然导入吗？
      </p>
      <p v-else>确定将「{{ pendingImport.name }}」导入「{{ pendingImport.mode }}」吗？</p>
      <p v-if="lacksPromptInstruction(pendingImport.text)" class="prompt-warning">{{ promptWarning }}</p>
    </NoticeDialog>
    <NoticeDialog
      v-if="pendingDelete"
      title="删除指令"
      cancel-text="取消"
      ok-text="删除"
      danger
      @cancel="pendingDelete = undefined"
      @ok="confirmPromptDelete"
    >
      <p>确定删除「{{ pendingDelete.name }}」吗？如果正在使用该指令，将切回系统默认。</p>
    </NoticeDialog>
    <SettingCard
      v-if="!forNote"
      id="appearance"
      title="个性化"
      desc="调整外观、字号、界面字体和正文标注。"
      :open="open === 'appearance'"
      :closing="closing === 'appearance'"
      @activate="activate('appearance', $event)"
    >
      <div v-if="open === 'appearance'" class="settings-shortcuts">
        <ReadingSettings v-model:appearance="draft.appearance" v-model:reading-size="draft.readingSize" />
        <button type="button" class="settings-entry" @click.stop="openFontEditor">
          <span>界面字体</span><span class="entry-value">{{ displayedFont }}</span
          ><ChevronRight :size="14" aria-hidden="true" />
        </button>
        <button type="button" class="settings-entry" @click.stop="openAnnotationEditor">
          <span>正文标注</span>
          <span class="entry-value annotation-value">
            {{ displayedAnnotation }}<span class="annotation-swatch" :style="annotationSwatch" aria-hidden="true" />
          </span>
          <ChevronRight :size="14" aria-hidden="true" />
        </button>
      </div>
      <dl v-else class="appearance-summary">
        <div>
          <dt>外观模式</dt>
          <dd>{{ appearanceLabels[draft.appearance] }}</dd>
        </div>
        <div>
          <dt>正文字号</dt>
          <dd>{{ sizeLabels[draft.readingSize] }} · {{ draft.readingSize }} px</dd>
        </div>
        <div>
          <dt>界面字体</dt>
          <dd>{{ displayedFont }}</dd>
        </div>
        <div>
          <dt>正文标注</dt>
          <dd class="annotation-value">
            {{ displayedAnnotation }}<span class="annotation-swatch" :style="annotationSwatch" aria-hidden="true" />
          </dd>
        </div>
      </dl>
    </SettingCard>
    <NoticeDialog
      v-if="annotationChoice !== undefined"
      title="正文标注"
      cancel-text="取消"
      ok-text="完成"
      :ok-disabled="annotationColorInvalid"
      @click.capture="closeAnnotationPickerOnClick"
      @keydown.esc="closeAnnotationPickerOnEscape"
      @cancel="annotationChoice = undefined"
      @ok="finishAnnotationEditor"
    >
      <div class="custom-settings">
        <div class="settings-picker">
          <div class="picker-toolbar annotation-control">
            <span>标注样式</span>
            <SelectBox v-model="annotationChoice" :options="annotationStyles" accessible-label="标注样式" size="md" />
          </div>
          <div class="annotation-control">
            <span>标注颜色</span>
            <div ref="annotationColorRow" class="annotation-color-anchor">
              <button
                ref="annotationColorButton"
                type="button"
                class="annotation-value"
                :aria-expanded="annotationPickerOpen"
                @click="toggleAnnotationPicker"
              >
                <span
                  class="annotation-swatch"
                  :style="{ '--annotation-swatch': colorPickerValue }"
                  aria-hidden="true"
                />
                自选颜色
              </button>
              <AnnotationColorPicker
                v-if="annotationPickerOpen"
                class="annotation-picker-popover"
                :color="colorPickerValue"
                :custom="annotationColorChoice !== undefined"
                @color="annotationColorChoice = $event"
                @invalid="annotationColorInvalid = $event"
              >
                <button
                  v-if="annotationColorChoice"
                  v-press
                  type="button"
                  class="link annotation-reset"
                  @click="annotationColorChoice = undefined"
                >
                  <span class="annotation-swatch" :style="defaultAnnotationSwatch" aria-hidden="true" />恢复默认
                </button>
              </AnnotationColorPicker>
            </div>
          </div>
        </div>
        <div class="settings-preview">
          <p class="entry-value">标注预览</p>
          <p
            class="annotation-sample"
            :data-highlight-color="annotationPreview.highlightColor"
            :data-annotation-style="annotationPreview.annotationStyle"
            :style="annotationCss(annotationPreview)"
          >
            <mark>这里是一段标注文字。</mark>
          </p>
        </div>
      </div>
    </NoticeDialog>
    <NoticeDialog
      v-if="editingFont"
      title="界面字体"
      cancel-text="取消"
      ok-text="完成"
      @cancel="cancelFontEditor"
      @ok="editingFont = false"
    >
      <div class="custom-settings">
        <div class="settings-picker">
          <div class="editor-toolbar picker-toolbar">
            <input v-model="fontSearch" type="search" placeholder="搜索本机和已导入字体" aria-label="搜索字体" />
            <button type="button" class="soft" @click="fontUpload?.click()">导入字体</button>
            <input ref="fontUpload" hidden type="file" accept=".ttf,.otf,.ttc" @change="importFont" />
          </div>
          <div ref="fontResults" class="font-results picker-results" aria-label="可选字体">
            <button
              v-if="showDefaultFont"
              type="button"
              class="settings-entry"
              :aria-pressed="!fontName"
              @click="chooseFont('')"
            >
              {{ defaultFontLabel }}<Check v-if="!fontName" :size="14" />
            </button>
            <button
              v-if="bundledFontOption && showBundledFont"
              type="button"
              class="settings-entry"
              :aria-pressed="fontName === bundledFontOption.family"
              @click="chooseFont(bundledFontOption.family)"
            >
              {{ bundledFontOption.name }}<Check v-if="fontName === bundledFontOption.family" :size="14" />
            </button>
            <div v-for="font in filteredImports" :key="font.family" class="font-import-row">
              <button
                type="button"
                class="settings-entry"
                :aria-pressed="fontName === font.family"
                @click="chooseImportedFont(font)"
              >
                {{ font.name }}<Check v-if="fontName === font.family" :size="14" />
              </button>
              <button
                type="button"
                class="chip-x"
                :aria-label="`删除字体 ${font.name}`"
                @click="removeImportedFont(font)"
              >
                <X :size="14" />
              </button>
            </div>
            <button
              v-for="[font, ...aliases] in filteredFonts"
              :key="font"
              type="button"
              class="settings-entry"
              :aria-pressed="fontName === font || aliases.includes(fontName)"
              @click="chooseFont(font)"
            >
              {{ font }}<Check v-if="fontName === font || aliases.includes(fontName)" :size="14" />
            </button>
            <p v-if="fontListUnavailable" class="entry-value">无法读取本机字体，仍可导入字体文件。</p>
            <p
              v-else-if="!showDefaultFont && !showBundledFont && !filteredFonts.length && !filteredImports.length"
              class="entry-value"
            >
              未找到匹配的字体。
            </p>
          </div>
        </div>
        <p v-if="fontImportError" role="alert">{{ fontImportError }}</p>
        <div class="settings-preview">
          <p class="entry-value">字体预览</p>
          <div
            :style="{
              fontFamily: fontName
                ? JSON.stringify(fontName) + ', var(--default-interface-font)'
                : 'var(--default-interface-font)',
            }"
          >
            <p>把值得收藏的内容，整理成自己的笔记。</p>
            <p>ContentToMd</p>
            <p>0123456789</p>
          </div>
        </div>
      </div>
    </NoticeDialog>

    <CollectionDashboard
      v-if="!forNote"
      ref="dashboard"
      :config="baseline"
      :open="open"
      :closing="closing"
      :usage="usage"
      :usage-state="usageState"
      :ids="savedIds"
      :blocked="priceBlocked"
      @activate="activate"
      @browse="emit('browse', $event)"
      @price="showPrice"
    />
    <SettingCard
      v-if="!forNote"
      id="privacy"
      title="隐私说明"
      :open="open === 'privacy'"
      :closing="closing === 'privacy'"
      @activate="activate('privacy', $event)"
    >
      <ul class="privacy">
        <li>整理时会按需向你配置的服务发送材料、文件名、本次要求、分享文字、领域名称和已有标签，用于整理和分类。</li>
        <li>软件没有自己的服务器，不收集任何使用数据。</li>
        <li v-if="isMac">密钥加密后只保存在这台 Mac 上，换电脑后要重新填写。</li>
        <li v-else>密钥只保存在本机的 Windows 凭据管理器里。</li>
      </ul>
    </SettingCard>

    <SettingCard
      v-if="!forNote"
      id="about"
      title="关于"
      center
      :open="open === 'about'"
      :closing="closing === 'about'"
      @activate="activate('about', $event)"
    >
      <AboutCard :open="open === 'about'" />
    </SettingCard>

    <!-- 保存条（Discord、Shopify 后台的做法）：有改动时从底部浮起，保存后显示“已保存”再落下；平时不出现 -->
    <Transition name="bar">
      <div v-if="barShown" ref="saveBar" class="save-bar" role="status">
        <span v-if="saveError" class="err">保存失败：{{ saveError }}</span>
        <span v-else-if="justSaved && !pending" class="saved-ok"><Check :size="16" aria-hidden="true" />已保存</span>
        <span v-else class="bar-text" :class="{ invalid: !!problem || (!!failed && !stashed) }">{{ progress }}</span>
        <button v-if="batch" v-press class="soft" @click="services.cancelBatch">取消</button>
        <button
          v-else-if="(pending || baseline.pendingServices) && !firstRun"
          v-press
          class="soft"
          :disabled="saving || domainBusy"
          @click="revert"
        >
          撤销
        </button>
        <button
          v-if="
            failed && edit[failed].offline && !stashed && !problem && !testing && !saving && !KINDS.some(priceError)
          "
          v-press
          class="link stash"
          @click="storePending()"
        >
          暂存设置
        </button>
        <button
          v-press="'tactile'"
          class="primary"
          :disabled="
            saving || testing || domainBusy || !!problem || (!pending && !baseline.pendingServices && !firstRun)
          "
          @click="saveFromBar"
        >
          {{ batch ? '正在验证…' : saving ? '保存中…' : stashed && todo.length ? '验证并保存' : '保存设置' }}
        </button>
      </div>
    </Transition>
  </main>
</template>

<style scoped src="../components/settingsInput.css"></style>
<style scoped>
.appearance-summary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sp-2);
  margin: 0;
}
.appearance-summary > div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-2);
}
.appearance-summary dd {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--muted);
}
.annotation-value {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
}
.annotation-swatch {
  inline-size: var(--fs-md);
  block-size: var(--fs-md);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--annotation-swatch);
}
.annotation-picker-popover .annotation-reset {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  padding: 0;
  color: var(--muted);
  font-size: var(--fs-xs);
}
.annotation-reset .annotation-swatch {
  inline-size: var(--fs-xs);
  block-size: var(--fs-xs);
}
.annotation-control {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2);
}
.annotation-color-anchor {
  position: relative;
}
.annotation-picker-popover {
  position: absolute;
  z-index: 1;
  inset-block-start: calc(100% + var(--sp-1));
  inset-inline-start: 0;
  inline-size: 16rem;
  box-sizing: border-box;
  box-shadow: var(--shadow-pop);
}
@media (max-width: 720px) {
  .annotation-picker-popover {
    inset-inline: auto 0;
    max-inline-size: min(16rem, 50vw);
  }
}
.prompt-editor :deep(.dialog) {
  width: min(760px, 100%);
  max-height: calc(100vh - 2 * var(--sp-6));
  overflow: auto;
}
.settings-shortcuts {
  display: grid;
}
.settings-entry {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  padding-inline: var(--sp-2);
  background: transparent;
  border: 0;
  text-align: left;
}
.settings-entry > :is(.entry-value, svg) {
  margin-inline-start: auto;
}
.settings-entry > .entry-value + svg {
  margin-inline-start: 0;
}
.entry-value {
  color: var(--muted);
}

.editor-toolbar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.editor-toolbar > :first-child {
  flex: 1;
  min-width: 0;
}
.editor-toolbar button {
  white-space: nowrap;
}
.prompt-remove {
  display: inline-grid;
  place-items: center;
  flex: none;
  height: auto;
  padding: var(--sp-1);
  border: 0;
  background: transparent;
  opacity: 0;
}
[role='option']:hover .prompt-remove,
.prompt-remove:focus-visible {
  opacity: 1;
}
.prompt-remove-icon {
  scale: 0.875;
}
.prompt-remove:hover:not(:disabled),
.prompt-remove:focus-visible {
  background: transparent;
  color: var(--err);
}
.custom-settings textarea[readonly] {
  background: var(--hover);
  resize: none;
}
.prompt-field {
  display: grid;
  gap: var(--sp-1);
  margin-top: var(--sp-1);
}
.custom-settings .prompt-field > p {
  margin: 0;
  color: var(--muted);
}
.settings-picker {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}
.picker-toolbar {
  padding: var(--sp-2);
  border-bottom: 1px solid var(--line);
}
.picker-results {
  position: relative;
  padding: var(--sp-1);
  padding-block: var(--sp-2);
  max-height: 11rem;
  overflow: auto;
}
.font-import-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--sp-1);
}
.picker-results button[aria-pressed='true'] {
  color: var(--accent);
  background: var(--hover);
}
.custom-settings {
  display: grid;
  gap: var(--sp-2);
}
.new-prompt-body {
  display: grid;
  gap: var(--sp-1);
}
.new-prompt-body textarea {
  display: block;
}
.custom-settings .new-prompt-error {
  margin: 0;
  color: var(--err);
}
p.prompt-warning {
  margin: 0;
  color: var(--warn);
}
.custom-settings .prompt-field > .prompt-warning {
  color: var(--warn);
}
.custom-settings :is(input, select, textarea, pre) {
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  padding: var(--sp-2);
  border: 1px solid transparent;
  background: var(--card-muted);
  border-radius: var(--radius-md);
  color: inherit;
  font: inherit;
}
.custom-settings pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.custom-settings button {
  justify-self: start;
}
.settings-preview {
  display: grid;
  gap: var(--sp-2);
  padding: var(--sp-3);
  border-radius: var(--radius-md);
  background: var(--hover);
}
.settings-preview p {
  margin: 0;
}
/* 和确认页同一套：浅灰底上的白卡片，尺寸只用 src/style.css 的令牌（卡片本身见 SettingCard.vue） */
.settings {
  max-width: 880px;
  margin: 0 auto;
  padding: var(--sp-5) var(--sp-5) calc(var(--h-md) + var(--sp-7) * 2); /* 留出保存条的位置 */
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
}
.return-note {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--bg);
  padding-block: var(--sp-2);
}
.return-note .link {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  min-height: var(--h-xs);
}
h3 {
  margin: 0;
  font-size: var(--fs-md);
  font-weight: var(--fw-heading);
  color: var(--fg-strong);
}
.banner {
  margin: 0;
  padding: var(--sp-3) var(--sp-4);
  background: var(--warn-bg);
  color: var(--warn);
  border-radius: var(--radius-md);
}
.row {
  display: flex;
  gap: var(--sp-2);
  align-items: center;
  flex-wrap: wrap;
}
/* 价格（选填）：灰色小字按钮，箭头展开时朝下；展开的一块浅灰底、无边框 */
.price-toggle {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: var(--h-xs);
  padding: 0 var(--sp-2);
  border: 0;
  background: none;
  font-size: var(--fs-sm);
  color: var(--muted);
}
.price-toggle:hover:not(:disabled) {
  background: var(--hover);
}
.chev {
  transition: transform var(--ease);
}
.chev.down {
  transform: rotate(90deg);
}
.price {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--sp-2) var(--sp-4);
  margin-top: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-radius: var(--radius-md);
  background: var(--card-muted);
}
.price-field {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  min-width: 0;
}
.price-label {
  font-size: var(--fs-xs);
  color: var(--muted);
}
.price-input {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.price-input input {
  width: 96px;
  height: var(--h-xs);
  font-size: var(--fs-sm);
}
.unit {
  font-size: var(--fs-xs);
  color: var(--faint);
  white-space: nowrap;
}
.price-note {
  grid-column: 1 / -1;
  margin: 0;
  font-size: var(--fs-xs);
  color: var(--faint);
}
.price-actions {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-2);
}
.price-status {
  margin-right: auto;
  font-size: var(--fs-xs);
  color: var(--warn);
}
.price-collapse {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-1);
  min-width: 64px;
  height: var(--h-sm);
  padding: 0 var(--px-sm);
  border: 0;
  background: var(--card);
  color: var(--muted);
  font-size: var(--fs-sm);
}
.price-collapse:hover:not(:disabled) {
  background: var(--card);
  color: var(--fg);
}
.collapse-arrow {
  transform: rotate(-90deg);
}
.dot {
  width: 6px;
  height: 6px;
  margin-left: var(--sp-1);
  border-radius: 50%;
  background: var(--attention);
}
.price-saved {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: var(--fs-sm);
  color: var(--ok);
}
.spend {
  margin-left: auto;
  font-size: var(--fs-xs);
  color: var(--faint);
}
.soft {
  border: 0;
  background: var(--hover);
}
.soft:hover:not(:disabled) {
  background: var(--line);
}
.soft.small,
.primary.small {
  height: var(--h-xs);
  padding: 0 var(--px-sm);
  font-size: var(--fs-sm);
}
.custom-settings textarea:focus {
  background: var(--card);
  border-color: var(--accent);
  outline: none;
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.grow {
  flex: 1;
}
.path {
  flex: 1;
  min-width: 0;
  min-height: var(--h-md);
  display: flex;
  align-items: center;
  padding: 0 var(--px-sm);
  background: var(--card-muted);
  border-radius: var(--radius-md);
  overflow-wrap: anywhere;
}
.service-status.missing,
.path.missing {
  color: var(--warn);
}
.service-status {
  color: var(--muted);
  font-size: var(--fs-xs);
}
.service-status.pending,
.next-service {
  color: var(--accent);
}
.next-service {
  margin-left: auto;
  height: auto;
  padding: 0 var(--sp-1);
  border: 0;
  background: transparent;
  font-size: var(--fs-xs);
}
.next-service:hover {
  text-decoration: underline;
}
@media (prefers-reduced-motion: no-preference) {
  .targeted .service-head h3 {
    animation: service-target 1.2s ease-out;
  }
}
@keyframes service-target {
  0%,
  50% {
    color: var(--accent);
  }
}
.service-status.missing {
  padding: 0 var(--sp-2);
  background: var(--warn-bg);
  border-radius: var(--radius-pill);
}

/* ---- 收藏库：一组两选一的胶囊，下面按方式显示 ---- */
/* 尺寸和标题栏的页面切换一样（TitleBar 的 .switch） */
.vault-kinds {
  position: relative;
  display: inline-flex;
  gap: 2px;
  margin-bottom: var(--sp-3);
  padding: 3px;
  background: var(--card-muted);
  border-radius: var(--radius-pill);
}
.vault-thumb {
  position: absolute;
  top: 3px;
  left: 0;
  height: var(--h-xs);
  border-radius: var(--radius-pill);
  background: var(--card);
  box-shadow: var(--shadow-card);
  transition:
    transform 260ms cubic-bezier(0.2, 0, 0, 1),
    width 260ms cubic-bezier(0.2, 0, 0, 1);
}
.vault-kind {
  position: relative; /* 文字在选中底块上面 */
  height: var(--h-xs);
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--muted);
  transition: color 260ms cubic-bezier(0.2, 0, 0, 1);
}
.vault-kind:hover:not(:disabled) {
  background: none;
  color: var(--fg);
}
/* 选中不加粗：字宽一变，底块就对不齐了 */
.vault-kind.on,
.vault-kind.on:hover:not(:disabled) {
  color: var(--accent);
}
.obsidian {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}
.vault-list {
  margin: 0;
  padding: 0;
  list-style: none;
  background: var(--card-muted);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.vault-list li + li {
  border-top: 1px solid var(--line);
}
/* 每一行都是能点的选项：前面一个圆圈，悬停变色，选中是靛蓝的对勾圆 */
.vault-item {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  width: 100%;
  height: var(--h-md);
  padding: 0 var(--px-sm);
  border: 0;
  border-radius: 0;
  background: none;
  font-size: var(--fs-md);
  color: var(--fg-strong);
  text-align: left;
  cursor: pointer;
}
.vault-item:hover:not(:disabled) {
  background: var(--hover);
}
.vault-radio {
  flex: none;
  color: var(--faint);
}
.vault-item[aria-checked='true'] .vault-radio {
  color: var(--accent);
}
.vault-name {
  flex: none;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--fw-label);
}
.vault-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-sm);
  color: var(--faint);
}
/* “选择其他文件夹”：灰色小字加下划线，不抢视线 */
.vault-other {
  height: auto;
  padding: 0;
  border: 0;
  background: none;
  font-size: var(--fs-sm);
  color: var(--muted);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.vault-other:hover:not(:disabled) {
  background: none;
  color: var(--fg);
}
.folder-choice {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--sp-2);
}
.folder-choice button {
  height: var(--h-md);
  font-size: var(--fs-action);
  white-space: nowrap;
}
.folder-choice .select {
  align-self: center;
}
.folder-choice button {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
}
.folder-field {
  width: 100%;
  max-width: var(--settings-folder-width);
}
.vault-hint {
  font-size: var(--fs-xs);
  color: var(--faint);
}
.vault-state {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: 0;
}

/* ---- 模型服务：每家一组，三个输入框一行 ---- */
.service + .service {
  margin-top: var(--sp-4);
  padding-top: var(--sp-4);
  border-top: 1px solid var(--line);
}
.service-head {
  display: flex;
  gap: var(--sp-2);
  align-items: center;
  margin-bottom: var(--sp-2);
}
.connection {
  min-width: calc(var(--h-md) * 3);
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: var(--sp-1);
}
.connection.is-ok {
  color: var(--ok);
}
.connection.is-fail,
.bar-text.invalid {
  color: var(--err);
}
.service-info,
.test-notice {
  font-size: var(--fs-sm);
  color: var(--muted);
}
.test-notice {
  margin-top: var(--sp-3);
}
@media (prefers-reduced-motion: no-preference) {
  .test-spinner {
    animation: service-spin 1s linear infinite;
  }
}
@keyframes service-spin {
  to {
    transform: rotate(1turn);
  }
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  font-size: var(--fs-xs);
  color: var(--muted);
}
.ok,
.prompts-summary {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.ok {
  color: var(--ok);
  font-size: var(--fs-sm);
}
.err {
  color: var(--err);
  font-size: var(--fs-sm);
}

/* ---- 领域：浅灰小标签，点名字改名，× 删除 ---- */
.domains {
  list-style: none;
  padding: 0;
  margin: 0 0 var(--sp-3);
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-2);
}
.domains li {
  min-height: var(--h-sm);
  display: flex;
  gap: 2px;
  align-items: center;
  padding: 0 calc(var(--px-sm) / 2) 0 var(--px-sm);
  background: var(--chip-bg);
  border-radius: var(--radius-chip);
  font-size: var(--fs-sm);
}
.domains li input {
  height: var(--h-xs);
}
.domains li:has(> .chip-name:only-child) {
  padding-right: var(--px-sm);
}
.chip-name {
  height: auto;
  padding: 0;
  border: 0;
  background: none;
  font-size: var(--fs-sm);
}
.chip-name:hover:not(:disabled) {
  background: none;
  color: var(--fg-strong);
}
.chip-x {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--faint);
  display: grid;
  place-items: center;
}

/* ---- 隐私说明 ---- */
.privacy {
  margin: 0;
  padding-left: var(--sp-4);
  font-size: var(--fs-sm);
  line-height: 1.8;
  color: var(--muted);
}

.save-bar {
  position: fixed;
  left: 50%;
  bottom: var(--sp-4);
  z-index: 10;
  width: min(480px, calc(100vw - var(--sp-5) * 2));
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-5);
  border-radius: var(--panel-radius);
  background: var(--card);
  border: 1px solid var(--pop-border);
  box-shadow: var(--shadow-pop);
  transform: translateX(-50%);
}
.save-bar .bar-text,
.save-bar .saved-ok,
.save-bar .err {
  margin-right: auto;
  font-size: var(--fs-md);
}
.bar-text {
  color: var(--fg);
}
.save-bar .primary {
  min-width: 88px;
}
/* 浮起和落下：只动平移和透明度，快出慢停 */
.bar-enter-active,
.bar-leave-active {
  transition:
    opacity 240ms cubic-bezier(0.2, 0, 0, 1),
    transform 240ms cubic-bezier(0.2, 0, 0, 1);
}
.bar-enter-from,
.bar-leave-to {
  opacity: 0;
  transform: translate(-50%, 16px);
}
.saved-ok {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-weight: var(--fw-label);
  color: var(--ok);
}
/* “已保存”出现和消失：只淡入淡出加一点上移 */
.fade-enter-active,
.fade-leave-active {
  transition:
    opacity var(--ease),
    transform var(--ease);
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
</style>
