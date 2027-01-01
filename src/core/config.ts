// 配置的结构、默认值和检查。纯 TypeScript，不依赖外壳（方案第 11 节“可维护性”）

import { z } from 'zod'
import { migratePromptChoices } from './defaultPrompts'
import type { Prompts } from './note'

export const SERVICE_KINDS = ['text', 'vision', 'asr'] as const
export type ServiceKind = (typeof SERVICE_KINDS)[number]

export const SERVICE_LABELS: Record<ServiceKind, string> = {
  text: '文字整理',
  vision: '看图理解',
  asr: '语音转写',
}

/** “其他”不能删除（方案第 10.2 节） */
export const OTHER_DOMAIN_ID = 99

export const PROVIDERS = {
  deepseek: { label: 'DeepSeek', url: 'https://api.deepseek.com', apply: 'https://platform.deepseek.com/api_keys' },
  qwen: {
    label: '通义千问',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apply: 'https://bailian.console.aliyun.com/?tab=model#/api-key',
  },
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1', apply: 'https://platform.openai.com/api-keys' },
  glm: {
    label: '智谱',
    url: 'https://open.bigmodel.cn/api/paas/v4',
    apply: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
  },
  silicon: {
    label: '硅基流动',
    url: 'https://api.siliconflow.cn/v1',
    apply: 'https://cloud.siliconflow.cn/account/ak',
  },
  tencent: {
    label: '腾讯云',
    url: 'https://asr.cloud.tencent.com',
    apply: 'https://console.cloud.tencent.com/cam/capi',
  },
  custom: { label: '自定义', url: '', apply: '' },
}
export type Provider = keyof typeof PROVIDERS
export const TENCENT_ENGINES = [
  { value: '16k_zh', label: '中文通用（16k_zh）' },
  { value: '16k_yue', label: '粤语（16k_yue）' },
  { value: '16k_en', label: '英语（16k_en）' },
]
export const PROVIDER_MODELS: Record<ServiceKind, Partial<Record<Provider, string>>> = {
  text: { deepseek: 'deepseek-flash', qwen: 'qwen-plus', openai: 'gpt-4.1-mini', glm: 'glm-4-flash', custom: '' },
  vision: { qwen: 'qwen-vl-plus', glm: 'glm-4v-plus', openai: 'gpt-4o-mini', deepseek: 'deepseek-flash', custom: '' },
  asr: { tencent: TENCENT_ENGINES[0].value, silicon: 'FunAudioLLM/SenseVoiceSmall', openai: 'whisper-1', custom: '' },
}
export function providerOf(baseUrl: string): Provider {
  const url = baseUrl.trim().replace(/\/+$/, '')
  for (const [key, provider] of Object.entries(PROVIDERS)) {
    // 枚举的是 PROVIDERS 自身的键。
    if (provider.url === url) return key as Provider
  }
  return 'custom'
}
export function servicePreset(kind: ServiceKind, provider: Provider) {
  return { baseUrl: PROVIDERS[provider].url, model: PROVIDER_MODELS[kind][provider] ?? '' }
}

const DEFAULT_SERVICES: Record<ServiceKind, { baseUrl: string; model: string }> = {
  text: servicePreset('text', 'deepseek'),
  vision: servicePreset('vision', 'deepseek'),
  asr: servicePreset('asr', 'silicon'),
}

// 仅为内置服务地址提供官方申请入口，自定义地址不猜测服务商。
export function keyApplicationUrl(baseUrl: string) {
  return PROVIDERS[providerOf(baseUrl)].apply
}

const DEFAULT_DOMAINS = [{ id: OTHER_DOMAIN_ID, name: '其他' }]

const serviceSchema = (kind: ServiceKind) =>
  z
    .object({
      baseUrl: z.string().catch(DEFAULT_SERVICES[kind].baseUrl), // OpenAI 兼容接口地址，不含 /chat/completions 等路径
      model: z.string().catch(DEFAULT_SERVICES[kind].model),
      apiKey: z.string().catch(''),
      secretId: z.string().optional().catch(undefined),
      appId: z.string().optional().catch(undefined),
      keySource: z.enum(SERVICE_KINDS).optional().catch(undefined),
      timing: z.enum(['word', 'sentence', 'text']).optional().catch(undefined),
      // 单价（元 / 百万 tokens，选填，F14）：填了才算花费；填错的项当没填
      price: z
        .object({
          input: z.number().nonnegative().optional().catch(undefined),
          cachedInput: z.number().nonnegative().optional().catch(undefined),
          output: z.number().nonnegative().optional().catch(undefined),
          perHour: z.number().nonnegative().optional().catch(undefined),
        })
        .optional()
        .catch(undefined),
    })
    .catch({ ...DEFAULT_SERVICES[kind], apiKey: '' })

const SERVICES_SCHEMA = z.object({
  text: serviceSchema('text'),
  vision: serviceSchema('vision'),
  asr: serviceSchema('asr'),
})
const DomainSchema = z.object({
  id: z.number().int(), // 交给 AI 选择的编号；改名不改编号
  name: z.string(), // 同时是收藏库里的文件夹名
  missing: z.boolean().optional(),
  folderIssue: z.string().optional(),
})

const HighlightColorSchema = z.enum(['yellow', 'green', 'blue'])
export const READING_SIZES = [14, 15, 17, 19] as const
export const DEFAULT_READING_SIZE = 15

/**
 * 配置文件的结构。读取时缺的或坏掉的字段用默认值补上（方便以后加字段）；
 * 整个文件不是合法 JSON 时由调用方报错，不悄悄换成默认配置
 */
const ConfigSchema = z.object({
  schema: z.literal(1).catch(1),
  appearance: z.enum(['system', 'light', 'dark']).catch('system'),
  readingSize: z.literal(READING_SIZES).catch(DEFAULT_READING_SIZE),
  highlightColor: HighlightColorSchema.catch('yellow'),
  annotationStyle: z.enum(['background', 'underline', 'wavy']).catch('background'),
  annotationColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional()
    .catch(undefined),
  interfaceFont: z.string().trim().max(128).optional().catch(undefined),
  promptFiles: z
    .array(
      z
        .object({
          id: z.string(),
          mode: z.enum(['要点提炼', '原文精修', '视觉收藏', '提取内容']),
          name: z.string(),
          text: z.string(),
          revision: z.string().optional(),
          missing: z.boolean().optional(),
        })
        .nullable()
        .catch(null),
    )
    .transform((files) => files.filter((file) => file !== null))
    .optional()
    .catch(undefined),
  importedFonts: z
    .array(
      z.union([
        z.object({ family: z.string(), name: z.string(), fileId: z.string().regex(/^[a-f0-9]{64}$/) }),
        z.object({ family: z.string(), name: z.string(), data: z.string() }),
      ]),
    )
    .optional()
    .catch(undefined),
  promptOverrides: z
    .partialRecord(z.enum(['_通用', '要点提炼', '原文精修', '视觉收藏', '提取内容']), z.string())
    .optional()
    .catch(undefined),
  promptFileSelections: z
    .partialRecord(z.enum(['要点提炼', '原文精修', '视觉收藏', '提取内容']), z.string())
    .optional()
    .catch(undefined),
  legacyPromptHashes: z.record(z.string(), z.string()).optional().catch(undefined),
  vaultPath: z.string().catch(''),
  // F31：obsidian 时笔记存到仓库里的 subfolder，“打开笔记”用 Obsidian；folder 时直接存在 vaultPath。
  // otherPath 是另一种方式上次用的文件夹，切回去时还原（见 switchVaultKind）
  vault: z
    .object({
      kind: z.enum(['folder', 'obsidian']).catch('folder'),
      subfolder: z.string().catch(''),
      otherPath: z.string().optional().catch(undefined),
    })
    .catch({ kind: 'folder', subfolder: '' }),
  services: SERVICES_SCHEMA.catch(() => defaultServices()),
  pendingServices: SERVICES_SCHEMA.optional().catch(undefined),
  domains: z
    .array(DomainSchema)
    .min(1)
    .catch(() => DEFAULT_DOMAINS.map((d) => ({ ...d }))),
})

export type Config = z.infer<typeof ConfigSchema>

const annotationColors = { yellow: '#f2996c', green: '#7bc29a', blue: '#6dafe0' }
/** 下划线和波浪线很细，默认用深一些的同色 */
const lineColors = { yellow: '#d9713f', green: '#438363', blue: '#437ca5' }

/** 色块和选色板显示的颜色：自选色优先，没选过就是当前样式的默认色 */
export const annotationBaseColor = ({ annotationStyle, annotationColor, highlightColor }: Config) =>
  annotationColor ?? (annotationStyle === 'background' ? annotationColors : lineColors)[highlightColor]

export function annotationCss({ annotationStyle, annotationColor, highlightColor }: Config) {
  if (annotationStyle === 'underline') return { '--annotation-custom': annotationColor ?? lineColors[highlightColor] }
  if (annotationStyle === 'background') {
    return {
      '--annotation-custom': annotationColor,
      // 底色和默认高亮一样半透明，选了深色也看得清字
      '--annotation-fill': annotationColor && `color-mix(in srgb, ${annotationColor} 35%, transparent)`,
    }
  }
  const stroke = annotationColor ?? lineColors[highlightColor]
  const wave = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 4"><path d="M0 2C2 2 2 .8 4 .8S6 2 8 2S10 3.2 12 3.2S14 2 16 2" fill="none" stroke="${stroke}" stroke-width="1.25"/></svg>`
  return {
    '--annotation-custom': annotationColor,
    '--annotation-wave': `url("${'data:image/svg+xml,'}${encodeURIComponent(wave)}")`,
  }
}
export type ServiceConfig = Config['services'][ServiceKind]
export type Domain = z.infer<typeof DomainSchema>

function defaultServices(): Config['services'] {
  return {
    text: { ...DEFAULT_SERVICES.text, apiKey: '' },
    vision: { ...DEFAULT_SERVICES.vision, apiKey: '' },
    asr: { ...DEFAULT_SERVICES.asr, apiKey: '' },
  }
}

export function defaultConfig(): Config {
  return ConfigSchema.parse({})
}

/** 读取已保存的配置；json 为 null 表示还没有配置过 */
export function parseConfig(json: string | null, base?: Prompts): Config {
  const config = ConfigSchema.parse(json ? JSON.parse(json) : {})
  migratePromptChoices(config, base)
  return config
}

export const FOLDER_NOT_WRITABLE = '此位置无法保存笔记，请选择其他文件夹。'

/** 接口地址只允许 HTTPS：密钥和内容不能明文传输（《代码规范》第 7 节第 8 条）。没问题时返回 null */
export function checkBaseUrl(url: string): string | null {
  if (!/^https:\/\/[^\s/]+/i.test(url.trim())) return '接口地址须以 https:// 开头。'
  try {
    const parsed = new URL(url.trim())
    if (!parsed.username && !parsed.password && !/[?#\\\s]/.test(url.trim())) return null
  } catch {
    // 地址还没填完。
  }
  return '请填写不含账号、密码或查询参数的接口地址。'
}

export function sameConnection(a: ServiceConfig, b: ServiceConfig) {
  return (
    a.baseUrl === b.baseUrl &&
    a.model === b.model &&
    a.apiKey === b.apiKey &&
    a.secretId === b.secretId &&
    a.appId === b.appId
  )
}

export const validAppId = (value?: string) => /^\d{5,12}$/.test(value ?? '')
export function isTencent(s: ServiceConfig) {
  return providerOf(s.baseUrl) === 'tencent'
}
export function isDefaultAsr(s: ServiceConfig) {
  return providerOf(s.baseUrl) === 'silicon' && s.model.trim() === DEFAULT_SERVICES.asr.model
}
export function hasTencentFields(s: ServiceConfig) {
  return s.secretId !== undefined || s.appId !== undefined
}
export function isServiceConfigured(s: ServiceConfig): boolean {
  if (!s.model.trim() || !s.apiKey.trim() || checkBaseUrl(s.baseUrl)) return false
  if (isTencent(s))
    return !!s.secretId?.trim() && validAppId(s.appId) && TENCENT_ENGINES.some((e) => e.value === s.model)
  return !hasTencentFields(s)
}

/** 设置页里的密钥显示为 sk-****abcd（方案第 13 节） */
export function maskKey(key: string): string {
  if (!key) return ''
  if (key.length <= 4) return '****'
  const prefix = key.startsWith('sk-') ? 'sk-' : ''
  return `${prefix}****${key.slice(-4)}`
}

/** 文件夹名里不能有的字符（方案第 8 节） */
const ILLEGAL = /[\\/:*?"<>|]/

/** Windows 设备名即使带扩展名也不可用。同步到 Windows 前就在两端统一处理。 */
export function reservedDevice(name: string) {
  return /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])$/i.test(name.split('.')[0].trimEnd())
}
function folderProblem(name: string) {
  if (name.startsWith('.')) return '文件夹名不能以点开头。'
  if (name.endsWith('.')) return '文件夹名不能以点结尾。'
  if (reservedDevice(name)) return '这是 Windows 保留名称，请换一个名称。'
  if ([...name].some((c) => c.charCodeAt(0) < 32)) return '文件夹名不能包含控制字符。'
  return null
}

/** 检查领域名；没问题时返回 null */
export function checkDomainName(name: string, domains: Domain[], selfId?: number): string | null {
  const n = name.trim()
  if (!n) return '请填写领域名。'
  if (ILLEGAL.test(n)) return '领域名不能包含：\\ / : * ? " < > |'
  if (n === '附件') return '“附件”用于存放图片和文件，请换一个领域名。'
  const problem = folderProblem(n)
  if (problem) return problem
  if (n.length > 20) return '领域名最多 20 个字。'
  // Windows 文件夹名不分大小写，只差大小写的两个领域会落进同一个文件夹
  if (domains.some((d) => d.name.toLowerCase() === n.toLowerCase() && d.id !== selfId))
    return '该领域名已存在，请换一个名称。'
  return null
}

/** 换收藏库方式：两种方式各记各的文件夹，换过去用那边上次的，当前的记下来留着换回来用 */
export function switchVaultKind(c: Config, kind: Config['vault']['kind']): Config {
  if (c.vault.kind === kind) return c
  return { ...c, vaultPath: c.vault.otherPath ?? '', vault: { ...c.vault, kind, otherPath: c.vaultPath } }
}

/** 给用户看的存放位置：Obsidian 是“仓库名 / 子文件夹”，普通文件夹是文件夹名（设置页、确认页、保存成功页共用） */
export function storeLabel(c: Config): string {
  const name = c.vaultPath.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
  const sub = c.vault.kind === 'obsidian' ? c.vault.subfolder.split(/[\\/]/).filter((p) => p.trim()) : []
  return [name, ...sub.map((p) => p.trim())].join(' / ')
}

/** 笔记和附件实际写入的文件夹 */
export function joinCollectionPath(root: string, ...parts: string[]): string {
  const separator = root.startsWith('/') ? '/' : '\\'
  if (parts.length === 0) return root
  const base = root.endsWith(separator) ? root.slice(0, -1) : root
  return [base, ...parts].join(separator)
}

export function notesRoot(c: Config): string {
  const sub = c.vault.kind === 'obsidian' ? c.vault.subfolder.split(/[\\/]/).filter((p) => p.trim()) : []
  return joinCollectionPath(c.vaultPath, ...sub.map((p) => p.trim()))
}

// 任务开始时固定领域编号的含义，换库后不能用同一个编号猜测存放位置。
export function collectionSnapshot(c: Config) {
  return {
    root: notesRoot(c),
    domains: c.domains.filter((d) => !d.missing && !d.folderIssue).map(({ id, name }) => ({ id, name })),
  }
}

/** 检查 Obsidian 仓库里的子文件夹（可以多层，用 / 或 \ 分开）；没问题时返回 null */
export function checkSubfolder(sub: string): string | null {
  const t = sub.trim()
  if (!t) return null
  const parts = t.split(/[\\/]/)
  if (parts.some((p) => p.trim() === '.' || p.trim() === '..')) return '子文件夹路径不能包含“.”或“..”层级。'
  if (/[:*?"<>|]/.test(t)) return '子文件夹名不能包含：: * ? " < > |'
  if (parts.some((p) => !p.trim())) return '子文件夹路径不能包含空层级。'
  for (const part of parts) {
    const issue = folderProblem(part.trim())
    if (issue) return issue
  }
  return null
}

/** 设置页“新建文件夹”：只建一层，在仓库最外层；existing 是仓库里已有的文件夹（list_subfolders 的结果）。没问题时返回 null */
export function checkNewFolderName(name: string, existing: string[]): string | null {
  const n = name.trim()
  if (!n) return '文件夹名不能为空。'
  if (ILLEGAL.test(n)) return '文件夹名不能包含：\\ / : * ? " < > |'
  if (n === '.' || n === '..') return '文件夹名不能是“.”或“..”。'
  const problem = folderProblem(n)
  if (problem) return problem
  if (existing.some((item) => item.toLowerCase() === n.toLowerCase())) return `“${n}”已存在，请直接选择。`
  return null
}

/** 新增领域（确认页领域下拉里直接新建，US4）：加在“其他”前面。名字不合规时返回原因 */
export function addDomain(c: Config, name: string): { config: Config; domain: Domain } | string {
  const err = checkDomainName(name, c.domains)
  if (err) return err
  const domain = { id: nextDomainId(c.domains), name: name.trim() }
  const others = c.domains.filter((d) => d.id === OTHER_DOMAIN_ID)
  const rest = c.domains.filter((d) => d.id !== OTHER_DOMAIN_ID)
  return { config: { ...c, domains: [...rest, domain, ...others] }, domain }
}

export function nextDomainId(domains: Domain[]): number {
  const ids = domains.map((d) => d.id).filter((id) => id !== OTHER_DOMAIN_ID)
  let id = Math.max(0, ...ids) + 1
  if (id === OTHER_DOMAIN_ID) id++
  return id
}

/** 接入已有收藏库时只补充缺少的领域，原有编号和配置保持不变。 */
export function mergeCollectionDomains(config: Config, names: string[]): Config {
  let merged = config
  for (const name of names) {
    const added = addDomain(merged, name)
    if (typeof added !== 'string') merged = added.config
  }
  return merged
}

/** 不自动加为领域的文件夹：Obsidian 常用来放模板和日记。要用时可在设置里手动添加 */
const SKIPPED_FOLDERS = new Set(['模板', '日记', 'templates', 'daily'])

/**
 * 只有成功读出目录后才能判定它已不存在。目录名称原样保存，方便浏览外部笔记。
 * 用户直接新建的文件夹（空的也算）都加为领域，模板、日记除外；已经在列表里的都保留
 */
export function inspectCollectionDomains(config: Config, folders: string[]): Config {
  const names = folders.filter((name) => !SKIPPED_FOLDERS.has(name.toLowerCase()))
  const merged = mergeCollectionDomains(config, names)
  const existing = new Set(folders)
  const domains = merged.domains.map((domain) => {
    if (domain.id === OTHER_DOMAIN_ID) return domain
    const missing = !existing.has(domain.name)
    if (missing === !!domain.missing) return domain
    const next = { ...domain }
    if (missing) next.missing = true
    else delete next.missing
    return next
  })
  for (const name of names) {
    if (domains.some((domain) => domain.name === name)) continue
    const folderIssue = checkDomainName(name, domains) ?? '文件夹名称需要检查。'
    domains.splice(
      domains.findIndex((domain) => domain.id === OTHER_DOMAIN_ID),
      0,
      {
        id: nextDomainId(domains),
        name,
        folderIssue,
      },
    )
  }
  return domains.length === config.domains.length && domains.every((domain, i) => domain === config.domains[i])
    ? config
    : { ...merged, domains }
}
