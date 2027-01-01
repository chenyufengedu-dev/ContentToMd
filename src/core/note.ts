import { sameRange, type MediaRange } from './audio'
import { trimMarkdownEnd } from './markdownEnd'
import { redactLocalPaths } from './modelPrivacy'
import { FRAME_LINKS, type FrameLink } from './frameLinks'
import { MAX_IMAGES, type Rect } from './image'
// 整理指令的拼装、AI 结果的校验、笔记 Markdown 的生成（方案第 9.7、10.3、10.4 节）

import { z } from 'zod'
import { promptDigest, usesDefaultPrompt } from './defaultPrompts'
import { AppError } from './errors'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { Nodes } from 'mdast'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import {
  imageFilePath,
  markdownImageAlt,
  readImageHtml,
  readWikiImage,
  rebaseImageHtml,
  sizedImageHtml,
} from './imageMarkup'
import type { Domain } from './config'
import { OTHER_DOMAIN_ID, checkDomainName, reservedDevice } from './config'
import domainSuggestion from '../prompts/_领域建议.md?raw'
import scopedSummary from '../prompts/_条件摘要.md?raw'
import legacy from '../prompts/legacy.json'

export type Mode = '原文精修' | '要点提炼' | '视觉收藏' | '提取内容'
export const MODES: Mode[] = ['要点提炼', '原文精修', '视觉收藏', '提取内容']
/** 导入笔记只让 AI 补信息，本地收藏完全不使用 AI。两者都没有单独的整理指令。 */
export const NOTE_MODES = [...MODES, '导入笔记', '本地收藏'] as const
export type NoteMode = (typeof NOTE_MODES)[number]
export type SourceType = '文字' | '图片' | '音频' | '视频' | '文档'

/** 自动预选（方案第 9.1 节）：音视频 → 要点提炼；只有图片 → 视觉收藏；其他 → 原文精修 */
export function preselectMode(type: SourceType, hasText = false): Mode {
  if (type === '音频' || type === '视频') return '要点提炼'
  if (type === '图片' && !hasText) return '视觉收藏'
  return '原文精修'
}

/** 提取内容需要图像或语音，视觉收藏还需要画面。 */
export function modeAvailable(mode: Mode, type: SourceType): boolean {
  if (mode === '提取内容') return type === '图片' || type === '视频' || type === '音频'
  return mode !== '视觉收藏' || type === '图片' || type === '视频'
}

/** 指令文件：_通用.md + 每种整理方式一个 */
export type Prompts = Record<'_通用' | Mode, string>

const aiDomain = (domain: Domain) => !domain.missing && !domain.folderIssue

/** 只替换需要压缩条件的默认摘要，不改写落盘指令或草稿的分段复用依据。 */
export function withScopedSummary(system: string) {
  return system.replace(/^- summary：.*$/m, scopedSummary.trim())
}

export function buildSystemPrompt(prompts: Prompts, mode: Mode, domains: Domain[], existingTags: string[]): string {
  const output = mode === '提取内容' && usesDefaultPrompt(prompts, mode) ? 'images' : 'note'
  return commonPrompt(prompts, domains, existingTags, output) + '\n\n' + prompts[mode]
}

/**
 * 只补信息、不写正文的指令（视频音频的提取内容、导入笔记）：正文由程序原样保存，AI 只给标题、领域、标签等。
 * spoken：材料是按句编号的语音转写，另要 AI 给出分段位置
 */
export function buildMetaPrompt(prompts: Prompts, domains: Domain[], existingTags: string[], spoken: boolean): string {
  const lines = [
    '## 这次只补信息',
    '正文由程序原样保存，你不要改写或复述正文：body 返回空字符串，image_captions 返回空数组。',
    '标题中的名称沿用材料里的写法。',
  ]
  if (spoken)
    lines.push(
      '本次要求只用于标题、分类和分段，不删选原句，无需摘要。材料是语音转写，已按句编号（[1]、[2]……）。另返回 paragraphs：按意思分段后每段第一句的编号（升序的数字数组，第一项是 1）；话题转换处分段，一段一般 2～6 句。不要在正文里添加小标题。',
    )
  return commonPrompt(prompts, domains, existingTags, spoken ? 'transcript' : 'meta') + '\n\n' + lines.join('\n')
}

function promptLists(domains: Domain[], existingTags: string[]) {
  const domainList = domains
    .filter(aiDomain)
    .map((d) => `${d.id} ${d.name}`)
    .join('，')
  // 已有标签只附最常用的一部分，避免指令过长
  const tags = existingTags.length ? existingTags.slice(0, 200).join('、') : '（还没有）'
  return { domainList, tags }
}

/** 旧草稿保存的是拼好的指令。兼容迁移去除的首尾空白和已知的内置版本升级。 */
export async function upgradedChunkPrompt(
  saved: string,
  prompts: Prompts,
  mode: Mode,
  domains: Domain[],
  existingTags: string[],
) {
  const previous = saved.replaceAll('\r\n', '\n')
  const active = prompts[mode].replaceAll('\r\n', '\n').trim()
  const currentCommon = commonPrompt(prompts, domains, existingTags, 'note').replaceAll('\r\n', '\n')
  const prefix = currentCommon + '\n\n'
  if (previous.startsWith(prefix) && previous.slice(prefix.length).trim() === active) return true
  const trimmed = previous.trimEnd()
  // 同时升级通用规则时，旧手改文件可能在分隔符之后还带 BOM、缩进或空行。
  const before = trimmed.endsWith(active) ? trimmed.slice(0, -active.length) : ''
  const split = before.slice(before.trimEnd().length).includes('\n\n')
    ? before.lastIndexOf('\n\n')
    : previous.lastIndexOf('\n\n## 整理方式：' + mode)
  if (split < 0) return false
  const known = async (key: keyof Prompts, text: string) => {
    if (!usesDefaultPrompt(prompts, key)) return false
    return legacy[key].includes(await promptDigest(text))
  }
  const oldMode = previous.slice(split + 2)
  if (oldMode.trim() !== active && !(await known(mode, oldMode))) return false
  const common = previous.slice(0, split)
  if (common === currentCommon) return true
  // 只还原当前领域和标签，避免把用户更改分类的情况当成自动升级。
  const { domainList, tags } = promptLists(domains, existingTags)
  const template = common
    .replace('：' + domainList + '\n', '：{{领域列表}}\n')
    .replace('：' + tags + '\n', '：{{已有标签}}\n')
  return (await known('_通用', template)) || known('_通用', template.trimEnd() + '\n')
}

function commonPrompt(
  prompts: Prompts,
  domains: Domain[],
  existingTags: string[],
  output: 'note' | 'images' | 'meta' | 'transcript',
): string {
  const { domainList, tags } = promptLists(domains, existingTags)
  // 逐图文字和元数据由程序拼正文。仅从内置格式中移除不适用的字段，保留自定义通用指令。
  let template = prompts._通用
  if (output !== 'note' && usesDefaultPrompt(prompts, '_通用')) {
    template = template
      .split(/\r?\n/)
      .filter((line) => {
        if (line.startsWith('- body：') || line.startsWith('  - ') || line.startsWith('- image_')) return false
        return output === 'meta' || !line.startsWith('- summary：')
      })
      .join('\n')
  }
  const common = template.includes('suggested_domain') ? template : `${template}\n${domainSuggestion.trim()}`
  return common.replace('{{领域列表}}', domainList).replace('{{已有标签}}', tags)
}

/**
 * 原文放进分隔标记里，防止原文中的文字被当作指令（方案第 9.7 节）。
 * 分享文字（F02，帮 AI 认专有名词）里有别人写的标题，单独放一段标记。
 * 本次要求（F04，优先于默认规则，见 _通用.md）是用户自己写的，放在标记外面。空的不写
 */
export function buildUserMessage(
  sourceDesc: string,
  text: string,
  extra: { shareText?: string; request?: string } = {},
): string {
  const lines = [`来源：${sourceDesc}`]
  const request = withoutThoughtMetadata(extra.request ?? '').trim()
  if (request) lines.push(`本次要求：${request}`)
  const wrap = (content: string) => `<<<材料开始>>>\n${content}\n<<<材料结束>>>`
  const share = withoutThoughtMetadata(extra.shareText ?? '').trim()
  if (share) lines.push(`\n分享文字（只用来核对名称，不写进正文）：\n${wrap(share)}`)
  return `${lines.join('\n')}\n\n${wrap(text)}`
}

/** 去空白、去重、去空项，最多保留 max 个；不是字符串的项丢掉 */
const strList = (max: number) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((v) =>
      [...new Set(v.filter((x) => typeof x === 'string').map((x) => x.trim()))].filter(Boolean).slice(0, max),
    )

/**
 * AI 返回结构的校验（方案第 9.7 节）。title 和 body 必填，其余字段缺失或类型不对时给空值，
 * 不因为次要字段出错就整条重试
 */
const AiResultSchema = z.object({
  title: z.string().trim().min(1),
  domain_id: z.coerce.number().catch(Number.NaN),
  suggested_domain: z.string().trim().min(2).max(6).optional().catch(undefined),
  tags: strList(8),
  keywords: strList(12),
  summary: z.string().trim().catch(''),
  body: z.string().trim().min(1),
  // 图注与图片按位置对应，中间的空项和重复值不能删。
  image_captions: z
    .array(z.unknown())
    .catch([])
    .transform((values) => {
      const captions = values.slice(0, MAX_IMAGES)
      while (captions.length && typeof captions.at(-1) !== 'string') captions.pop()
      return captions.map((value) => (typeof value === 'string' ? value.trim() : ''))
    }),
  /** 提取内容：按图片顺序每张一项，保留这张图里的段落；这张没有文字时是空字符串 */
  image_texts: z
    .array(z.unknown())
    .catch([])
    .transform((v) => v.slice(0, MAX_IMAGES).map((x) => (typeof x === 'string' ? x.trim() : ''))),
  /** 每张图的主体区域 [x, y, 宽, 高]（比例），由裁剪（image.ts）逐个校验，这里只要求是数组 */
  image_regions: z.array(z.unknown()).catch([]),
  frame_links: FRAME_LINKS,
})

const MetaResultSchema = AiResultSchema.extend({
  body: z.string().catch(''),
  paragraphs: z.array(z.coerce.number()).catch([]),
})

/** 只补信息的返回：标题必填；正文一律不用 AI 给的 */
export function parseMetaResult(raw: unknown, domains: Domain[]) {
  const r = MetaResultSchema.safeParse(raw)
  if (!r.success) return null
  const parsed = parseAiResult({ ...r.data, body: '-' }, domains)!
  parsed.draft.body = ''
  parsed.draft.image_captions = []
  return { ...parsed, paragraphs: r.data.paragraphs }
}

/** 原句摘录去掉两端空白，语音提取保留句间分隔，按原文切片。 */
export function splitSentences(text: string, purpose: 'excerpt' | 'transcript' = 'excerpt'): string[] {
  const sentences: string[] = []
  let start = 0
  for (const match of text.matchAll(/[。！？!?…]+[”」』）)"']*\s*|\n\s*/g)) {
    const end = match.index + match[0].length
    // 网址参数和编号中间不分段。中文问答常用半角标点，后面没有空格也要分句。
    if (purpose === 'transcript' && /^[!?]+$/.test(match[0])) {
      const next = /^[^\s。！？!?…，]+/.exec(text.slice(end))?.[0] ?? ''
      if (/^[\w.%~+-]+$/.test(next)) continue
      // 路径不能并入网址，否则发送前的脱敏会把整串当成正常链接跳过。
      if (match[0] === '?' && /^[\p{L}\p{N}_.%+-]+[=&]/u.test(next) && redactLocalPaths(next) === next) continue
    }
    sentences.push(text.slice(start, end))
    start = end
  }
  if (start < text.length) sentences.push(text.slice(start))
  return purpose === 'transcript' ? sentences : sentences.map((s) => s.trim()).filter(Boolean)
}

/**
 * 按 AI 给的每段第一句编号（从 1 起）拼成纯段落；没给编号时每 4 句一段。正文句子一个字不改，不加小标题
 */
export function joinParagraphs(sentences: string[], starts: number[]): string {
  const cuts = new Set(starts)
  return sentences
    .map((sentence, i) => {
      const next = i + 2
      const split = starts.length ? cuts.has(next) : (i + 1) % 4 === 0
      return split && next <= sentences.length ? sentence.trimEnd() + '\n\n' : sentence
    })
    .join('')
}

/** 用户编辑内容只校验类型，不套用AI输出的裁剪、去重或去空白，恢复时保留输入。 */
export const NoteDraftSchema = z.object({
  title: z.string(),
  domainId: z.number(),
  suggestedDomain: z.string().optional(),
  tags: z.array(z.string()),
  keywords: z.array(z.string()),
  collectionThought: z.string().optional(),
  summary: z.string(),
  body: z.string(),
  image_captions: z.array(z.string()),
  /** 提取内容时每张图识别到的文字，只用于确认页对照，不写进文件 */
  image_texts: z.array(z.string()).optional(),
})
export type NoteDraft = z.infer<typeof NoteDraftSchema>

function repairGeneratedBold(body: string): string {
  if (!body.includes('**')) return body
  const parts: string[] = []
  let copied = 0
  // CommonMark §6.2：结束星号必须是右侧定界符；前面的标点和后面紧跟的字会改变判定。
  const beforeNextPhrase = /^[\p{L}\p{N}"“”‘’'()（）【】［］《》〈〉「」『』]/u
  const sentenceEnd = /[，。！？；：、…]+$/u
  function record(start: number, end: number, fixed: string) {
    parts.push(body.slice(copied, start), fixed)
    copied = end
  }
  function visit(node: Nodes) {
    if (node.type === 'strong' && node.children.length === 1 && node.children[0].type === 'text') {
      const first = node.position?.start.offset
      const end = node.position?.end.offset
      if (first === undefined || end === undefined || !beforeNextPhrase.test(body.slice(end, end + 2))) return
      const raw = body.slice(first, end)
      const mark = /^\*\*([^*\n]+)\*\*$/.exec(raw)?.[1]
      const punctuation = mark && sentenceEnd.exec(mark)?.[0]
      if (mark && punctuation && mark.length > punctuation.length && !mark.endsWith('\\' + punctuation))
        record(first, end, '**' + mark.slice(0, -punctuation.length) + '**' + punctuation)
      return
    }
    if (node.type === 'text' && node.position) {
      const { start, end } = node.position
      if (start.offset === undefined || end.offset === undefined) return
      const first = start.offset
      const raw = body.slice(first, end.offset)
      const fixed = raw.replace(
        /(?<![\\*])\*\*([^*\n]+?)(?<!\\)\*\*(?!\*)/gu,
        (match, inner: string, offset: number) => {
          const content = inner.trim()
          if (!content) return match
          const leading = inner.slice(0, inner.length - inner.trimStart().length)
          const trailing = inner.slice(inner.trimEnd().length)
          const after = body.slice(first + offset + match.length, first + offset + match.length + 2)
          const punctuation = !trailing && beforeNextPhrase.test(after) ? sentenceEnd.exec(content)?.[0] : ''
          if (!leading && !trailing && !punctuation) return match
          const bold = punctuation ? content.slice(0, -punctuation.length) : content
          return bold ? `${leading}**${bold}**${punctuation ?? ''}${trailing}` : match
        },
      )
      if (fixed !== raw) record(first, end.offset, fixed)
    } else if ('children' in node && node.type !== 'link' && node.type !== 'linkReference') {
      if (
        (node.type === 'paragraph' || node.type === 'heading') &&
        node.children.some((child) => child.type === 'html')
      )
        return
      node.children.forEach(visit)
    }
  }
  visit(fromMarkdown(body))
  return parts.length ? parts.join('') + body.slice(copied) : body
}

/** 改存到不同目录层级时，更新正文中的附件链接，代码和其他 Markdown 内容原样保留。 */
export function rebaseBodyAttachments(body: string, rebase: (path: string) => string, forModel = false): string {
  // 发送副本的链接可能指向任何文件夹，不能只看「附件/」。本地保存仍只改可确认的附件。
  if (!forModel && !body.includes('附件/') && !body.includes('%')) return body
  const edits: { start: number; end: number; text: string }[] = []
  const visit = (node: Nodes) => {
    if ('children' in node) node.children.forEach(visit)
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) return
    const original = body.slice(start, end)
    if (node.type === 'html') {
      if (forModel) {
        // 发给模型时，带额外属性、嵌套在其他标签里的图片和链接也需要隐藏本机地址。
        const inspect = (element: DefaultTreeAdapterTypes.ChildNode) => {
          if (!('attrs' in element)) return
          for (const { name, value } of element.attrs) {
            if (!['src', 'href', 'poster', 'srcset', 'data-src'].includes(name)) continue
            const location = element.sourceCodeLocation?.attrs?.[name]
            if (!location) continue
            const path = imageFilePath(value)
            // srcset 可能混有多个地址，发送副本不需要备选分辨率。
            const updated = name === 'srcset' ? '' : rebase(path)
            if (updated !== path) {
              edits.push({
                start: start + location.startOffset,
                end: start + location.endOffset,
                text: name + '="' + updated + '"',
              })
            }
          }
          element.childNodes.forEach(inspect)
        }
        parseFragment(original, { sourceCodeLocationInfo: true }).childNodes.forEach(inspect)
        return
      }
      const text = rebaseImageHtml(original, rebase)
      if (text !== original) edits.push({ start, end, text })
      return
    }
    if (node.type !== 'image' && node.type !== 'link' && node.type !== 'definition') return
    const path = imageFilePath(node.url)
    const updated = rebase(path)
    if (updated === path) return
    const destination = /(\]\(\s*|\]:\s*)(<[^>]*>|[^\s)]+)/g
    const labelEnd = node.type === 'link' ? (node.children.at(-1)?.position?.end.offset ?? start) : start
    for (const match of original.matchAll(destination)) {
      if (start + match.index < labelEnd) continue
      const raw = match[2]
      const wrapped = raw.startsWith('<')
      if (imageFilePath(wrapped ? raw.slice(1, -1) : raw) !== path) continue
      const value = raw.includes('%') ? updated.split('/').map(encodeURIComponent).join('/') : updated
      const offset = start + match.index + match[1].length
      edits.push({ start: offset, end: offset + raw.length, text: wrapped ? `<${value}>` : value })
      return
    }
    // 仅发送副本兜底。括号、转义或自动链接使原始地址无法精确替换时，不能留下本机路径。
    if (forModel) edits.push({ start, end, text: updated })
  }
  visit(fromMarkdown(body))
  let end = body.length
  let suffix = ''
  for (const edit of edits.sort((a, b) => b.end - a.end)) {
    if (edit.end > end) continue
    suffix = edit.text + body.slice(edit.end, end) + suffix
    end = edit.start
  }
  return body.slice(0, end) + suffix
}

/** 校验 AI 返回的 JSON；必填字段缺失时返回 null，由调用方重试。domain_id 不在列表里时改为“其他” */
export function parseAiResult(
  raw: unknown,
  domains: Domain[],
): { draft: NoteDraft; domainFallback: boolean; imageRegions: unknown[]; frameLinks: FrameLink[] } | null {
  const r = AiResultSchema.safeParse(raw)
  if (!r.success) return null
  const { domain_id, image_regions, frame_links, suggested_domain, ...rest } = r.data
  const known = domains.some((d) => d.id === domain_id && aiDomain(d))
  const domainId = known ? domain_id : OTHER_DOMAIN_ID
  const suggestion =
    domainId === OTHER_DOMAIN_ID && suggested_domain && !checkDomainName(suggested_domain, domains)
      ? suggested_domain
      : undefined
  return {
    draft: {
      ...rest,
      body: repairGeneratedBold(rest.body),
      domainId,
      ...(suggestion ? { suggestedDomain: suggestion } : {}),
    },
    domainFallback: !known,
    imageRegions: image_regions,
    frameLinks: frame_links,
  }
}

export interface OriginalNoteFields {
  title: string
  domain: string
  tags: string[]
  keywords: string[]
  collectionThought?: string
  source: string
  platform?: string
  author?: string
  cover: string
  mode?: NoteMode
  video: string
  audio?: string
  transcript: string
  timingPath?: string
  mediaRange?: MediaRange
}

export const MEDIA_SOURCE = {
  speech: '语音转写',
  speechExtra: '语音转写与补充文字',
  speechFrames: '语音与画面',
  speechFramesExtra: '语音、画面与补充文字',
  frames: '视频画面',
  framesExtra: '视频画面与补充文字',
  missed: '仅语音（未选到画面）',
  missedExtra: '语音与补充文字（未选到画面）',
  manual: '手动收藏',
  manualExtra: '手动收藏（含补充文字）',
} as const
export type MediaSource = (typeof MEDIA_SOURCE)[keyof typeof MEDIA_SOURCE]

const OLD_SPEECH_NOTE = '> [!note] 内容来自语音转写，没有分析画面。'
// 只识别软件生成的完整标记，避免把用户自己写的说明框当成属性。
const mediaBlock = (source: MediaSource, hidden: boolean) =>
  hidden ? `<!-- contenttomd-media ${source} -->` : `> [!note] 分析依据：${source}。 <!-- contenttomd-media -->`
const mediaBlocks = new Map<string, MediaSource>()
for (const source of Object.values(MEDIA_SOURCE)) {
  mediaBlocks.set(mediaBlock(source, false), source)
  mediaBlocks.set(mediaBlock(source, true), source)
}

export interface NoteMeta {
  domain: string
  type: SourceType
  mode: NoteMode
  /** 打开已有笔记时原文件里的 type / mode 原文，不认识的值写回时原样保留 */
  rawType?: string
  rawMode?: string
  source: string
  platform: string
  author: string
  created: string // YYYY-MM-DD
  collectedAt?: string
  video?: string
  audio?: string
  mediaRange?: MediaRange
  transcript?: string
  timingPath?: string
  mediaSource?: MediaSource
  imageOnly?: boolean
  legacySpeechNote?: boolean
  cover: string
  /** 打开已有笔记再保存时，原来属性里别的程序加的行（比如 Obsidian 的 aliases），原样带回去 */
  extra?: string
  preservedLabels?: ('tags' | 'keywords')[]
  /**
   * 打开已有笔记时，原文件属性区里有的键。给了这个值，保存时只写原来就有的键和有值的键，
   * 不给别的程序写的笔记补上软件猜的类型、整理方式和空字段（文件说了算）。新笔记不给，照常全写
   */
  presentKeys?: string[]
  /** 打开已有笔记时原文件全文与初始属性，用于只原地更新改动过的属性行 */
  originalText?: string
  originalDraft?: OriginalNoteFields
}

/** 简单不含 YAML 特殊字符的值不加引号，避免改写 type: book 这类原有写法 */
const PLAIN_YAML_SCALAR = /^[^\s:#"'[\]{},&*?|>!%@`-][^\r\n:#"'[\]{},]*$/
const YAML_RESERVED = /^(?:true|false|yes|no|on|off|null|~)$/i
function yamlScalar(s: string): string {
  return s && PLAIN_YAML_SCALAR.test(s) && !YAML_RESERVED.test(s) && s.trim() === s ? s : q(s)
}

function sameStringList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

/**
 * 拆出属性区，判断方法和外壳的 split_frontmatter（note_read.rs）一致。从第二行起，第一行去掉行尾空白后是 --- 的就是结尾。
 * 空属性区、结尾带空格都要认得，否则会把正文里的分隔线当成结尾，把正文重复写进文件
 */
function splitFrontmatter(text: string): { open: string; lines: string[]; close: string } | null {
  const open = /^\uFEFF*---\r?\n/.exec(text)?.[0]
  if (!open) return null
  const lines = text.slice(open.length).split('\n')
  const end = lines.findIndex((line) => line.trimEnd() === '---')
  if (end < 0) return null
  return {
    open: open.trimEnd(),
    lines: lines.slice(0, end).map((line) => line.replace(/\r$/, '')),
    close: lines[end].replace(/\r$/, ''),
  }
}

/** 重新整理整篇 Markdown 时，含个人想法的属性区只留在本机。 */
export function withoutThoughtMetadata(text: string) {
  if (!text.includes('collection_thought')) return text
  const source = text.trimStart()
  const fm = splitFrontmatter(source)
  if (!fm?.lines.some((line) => /["']?collection_thought["']?\s*:/.test(line))) return text
  return source
    .split('\n')
    .slice(fm.lines.length + 2)
    .join('\n')
}

/** YAML 一行里的备注（# 前面是空白，且不在引号里），没有返回空串 */
function yamlComment(line: string): string {
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      // 双引号里用反斜杠转义，单引号里连写两个表示一个
      if ((c === '\\' && quote === '"') || (c === "'" && quote === c && line[i + 1] === c)) i++
      else if (c === quote) quote = ''
    } else if (/["']/.test(c) && /(?:^\s*(?:-\s+)*|[:[,{])\s*$/.test(line.slice(0, i))) quote = c
    else if (c === '#' && /^\s*$|\s$/.test(line.slice(0, i))) return line.slice(i).trimEnd()
  }
  return ''
}

/** 换掉一个属性的值，夹在里面的备注都留下：行尾的仍在行尾，其余各占一行 */
function replaceProperty(line: string, old: string[], isList: boolean): string[] {
  const comment = yamlComment(old[0])
  const kept = old.slice(1).flatMap((l) => {
    if (l.startsWith('#')) return [l]
    // 其他属性可能是多行文字，缩进行里的 # 是内容
    const inner = isList ? yamlComment(l) : ''
    return inner ? [`  ${inner}`] : []
  })
  const first = [line, comment].filter(Boolean).join(' ')
  return first ? [first, ...kept] : kept
}

/** 在原有 YAML 属性区里只替换真正改动过的键，保留原有键顺序、引号、注释和未知字段 */
function patchFrontmatter(d: NoteDraft, m: NoteMeta): string | null {
  if (!m.originalText || !m.originalDraft) return null
  const fm = splitFrontmatter(m.originalText)
  if (!fm) return null
  const rawLines = fm.lines
  if (rawLines.join('\n').trimStart().startsWith('{')) return null

  const isContinuation = (line: string) => /^[ \t]+\S/.test(line) || /^(?:-(?:\s|$)|[\]}])/.test(line)
  // 列表中间可以夹空行和顶格备注，后面还有列表内容时，它们属于同一个属性
  const isGap = (line: string) => /^(?:\s*$|#)/.test(line)
  const blocks: { key?: string; lines: string[] }[] = []
  let i = 0
  while (i < rawLines.length) {
    const line = rawLines[i]
    const keyMatch = /^["']?([^\s:"'#-][^:"']*)["']?\s*:/.exec(line)
    if (!keyMatch) {
      blocks.push({ lines: [line] })
      i++
      continue
    }
    const lines = [line]
    i++
    while (i < rawLines.length) {
      if (isContinuation(rawLines[i])) {
        lines.push(rawLines[i])
        i++
      } else if (isGap(rawLines[i])) {
        let peek = i + 1
        while (peek < rawLines.length && isGap(rawLines[peek])) peek++
        if (peek < rawLines.length && isContinuation(rawLines[peek])) {
          while (i < peek) lines.push(rawLines[i++])
        } else break
      } else break
    }
    blocks.push({ key: keyMatch[1].trim(), lines })
  }

  const orig = m.originalDraft
  const updates: { key: string; line: string; addIfMissing: boolean }[] = []
  if (orig.mode && m.mode !== orig.mode)
    updates.push({ key: 'mode', line: `mode: ${yamlScalar(m.mode)}`, addIfMissing: true })
  if (m.audio && m.audio !== orig.audio)
    updates.push({ key: 'contenttomd_audio', line: `contenttomd_audio: ${q(m.audio)}`, addIfMissing: true })
  if (d.title !== orig.title) updates.push({ key: 'title', line: `title: ${q(d.title)}`, addIfMissing: !!d.title })
  if (m.domain !== orig.domain)
    updates.push({ key: 'domain', line: `domain: ${q(m.domain)}`, addIfMissing: !!m.domain })
  if (!m.preservedLabels?.includes('tags') && !sameStringList(d.tags, orig.tags))
    updates.push({ key: 'tags', line: `tags: ${list(d.tags)}`, addIfMissing: d.tags.length > 0 })
  if (!m.preservedLabels?.includes('keywords') && !sameStringList(d.keywords, orig.keywords))
    updates.push({ key: 'keywords', line: `keywords: ${list(d.keywords)}`, addIfMissing: d.keywords.length > 0 })
  // 老草稿没有这个字段。只有明确清空时才移除属性，保留行尾注释。
  if (d.collectionThought !== undefined && d.collectionThought !== (orig.collectionThought ?? '')) {
    const value = d.collectionThought
    updates.push({
      key: 'collection_thought',
      line: value.trim() ? `collection_thought: ${q(value)}` : '',
      addIfMissing: !!value.trim(),
    })
  }
  if (m.source !== orig.source)
    updates.push({ key: 'source', line: `source: ${q(m.source)}`, addIfMissing: !!m.source })
  for (const key of ['platform', 'author'] as const) {
    if (orig[key] !== undefined && m[key] !== orig[key] && !(key === 'author' && hasAuthorList(m.extra)))
      updates.push({ key, line: key + ': ' + q(m[key]), addIfMissing: !!m[key] })
  }
  if (m.cover !== orig.cover) updates.push({ key: 'cover', line: `cover: ${q(m.cover)}`, addIfMissing: !!m.cover })
  if ((m.video ?? '') !== orig.video)
    updates.push({ key: 'video', line: `video: ${q(m.video ?? '')}`, addIfMissing: !!m.video })
  if (!sameRange(m.mediaRange, orig.mediaRange))
    updates.push({
      key: 'contenttomd_range',
      line: m.mediaRange ? rangeProperty(m.mediaRange) : '',
      addIfMissing: !!m.mediaRange,
    })
  if ((m.transcript ?? '') !== orig.transcript)
    updates.push({ key: 'transcript', line: `transcript: ${q(m.transcript ?? '')}`, addIfMissing: !!m.transcript })
  if ((m.timingPath ?? '') !== (orig.timingPath ?? ''))
    updates.push({
      key: 'contenttomd_timing',
      line: m.timingPath ? `contenttomd_timing: ${q(m.timingPath)}` : '',
      addIfMissing: !!m.timingPath,
    })

  const next = blocks.filter((b) => b.key !== 'extract_texts')
  for (const { key, line, addIfMissing } of updates) {
    const existing = next.find((b) => b.key === key)
    if (existing) existing.lines = replaceProperty(line, existing.lines, key === 'tags' || key === 'keywords')
    else if (addIfMissing) next.push({ key, lines: [line] })
  }
  return [fm.open, ...next.flatMap((b) => b.lines), fm.close].join('\n')
}

/** 属性区（YAML）里出现的顶层键；没有属性区返回 []，属性区是 JSON 等读不出键的写法时返回 undefined */
export function frontmatterKeys(text: string): string[] | undefined {
  const fm = splitFrontmatter(text)?.lines.join('\n')
  if (!fm) return []
  if (fm.trimStart().startsWith('{')) return undefined
  return [...fm.matchAll(/^["']?([^\s:"'#-][^:"']*)["']?\s*:/gm)].map((m) => m[1].trim())
}

/**
 * 处理中的预览框用：从生成到一半的 JSON 里取出标题、摘要、正文的文字（最后一段可能还没写完），
 * 去掉 JSON 和 Markdown 的符号，只留一行行普通文字。不用于保存，保存用 parseAiResult
 */
export function previewText(raw: string): string {
  const out: string[] = []
  for (const m of raw.matchAll(/"(title|summary|body)"\s*:\s*"((?:[^"\\]|\\.)*)/g)) {
    const text = m[2]
      .replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? ' ' : c))
      .split('\n')
      .map((l) =>
        l
          .replace(/^[\s>#*-]+/, '')
          .replace(/\[![\w-]+\]-?\s*/g, '')
          .replace(/\*\*/g, '')
          .trim(),
      )
      .filter(Boolean)
    out.push(...text)
  }
  return out.join('\n')
}

/**
 * 提取内容的图片正文：按导入顺序拼每张图识别出的文字，保留每张图原有的段落。
 * 多图按导入序号标注；没有文字的图片不占正文段落。
 */
export function buildImageExtractionBody(texts: string[]): string {
  return texts
    .map((text, index) => {
      const body = text.trim()
      return body && texts.length > 1 ? `### 第 ${index + 1} 张\n\n${body}` : body
    })
    .filter(Boolean)
    .join('\n\n')
}

// 只在图片提取时容许省略重复正文。逐图数量不符时不能推断漏了哪一张。
export function extractionResult(raw: unknown, count: number, fileName: string) {
  const result = z
    .object({
      title: z.string().catch(''),
      body: z.string().catch(''),
      image_texts: z.array(z.unknown()).catch([]),
    })
    .passthrough()
    .safeParse(raw)
  if (!result.success) return raw
  const { title, body, image_texts: items } = result.data
  const texts = items.filter((item) => typeof item === 'string').map((item) => item.trim())
  const aligned = items.length === count && texts.length === count
  // 单张长图按段返回时，所有可用文字都来自同一张原图。
  const perImage = texts.filter(Boolean).join('\n\n')
  const combined = aligned ? perImage : body.trim() || (count === 1 ? perImage : '')
  if (!combined && !aligned) {
    if (count === 1) return raw
    throw new AppError('bad_response', '部分图片的识别结果缺失，请重试。')
  }
  if (!combined) throw new AppError('no_text', '这些图片里没有识别到文字，请换更清晰的截图。')
  return {
    ...result.data,
    title: title.trim() || titleFromText(combined, fileName),
    body: combined,
    image_texts: aligned ? texts : count === 1 ? [combined] : [],
  }
}

/** 从正文取一个标题：第一行文字，去掉 Markdown 标记，按标题上限截短；没有就用文件名 */
export function titleFromText(text: string, fileName: string): string {
  const first = text
    .split('\n')
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\d+[.、]\s*/, '')
        .replace(/^>\s*/, '')
        .trim(),
    )
    .find(Boolean)
  return cutText(first || fileName.replace(/\.[^.]+$/, '') || '未命名', 30)
}

/** YAML 里统一用 JSON 风格的双引号字符串，避免冒号、井号等特殊字符出错 */
const q = (s: string) => JSON.stringify(s)
const rangeProperty = (range: MediaRange) => `contenttomd_range: [${range.start}, ${range.end}]`
const list = (xs: string[]) => `[${xs.map(q).join(', ')}]`

/** 笔记里的一张图：path 是相对于笔记文件的位置，比如 ../附件/2026-10/xxx-1.png */
export interface NoteImage {
  path: string
  caption: string
  /** 正文中的显示宽度；不改变附件或封面。 */
  width?: number
  zoom?: number
  /** 保存外部编辑器的合法图片写法。应用调整尺寸后改用自身的宽度格式。 */
  markup?: string
  wiki?: boolean
  original?: string
  crop?: Rect
}

const DEFAULT_WIDTH_MARKER = ' <!-- contenttomd-default-width -->'
const imageLine = (i: NoteImage) => {
  if (i.markup) return i.markup
  if (i.wiki) return '![[' + i.path + (i.width ? '|' + i.width : '') + ']]'
  const caption = i.caption.replace(/\s+/g, ' ').trim()
  if (i.width) return sizedImageHtml(i.path, caption, Math.round(i.width))
  const alt = caption.replace(/[[\]]/g, '')
  return `![${alt}](${/[\s()]/.test(i.path) ? `<${i.path}>` : i.path})`
}

/** 外部剪藏工具的作者列表属于原文件，不用分享文字推断的单个作者替换。 */
export function hasAuthorList(extra?: string) {
  return !!extra && /^["']?author["']?\s*:/m.test(extra)
}

/** 拼成笔记（方案第 10.3 节）。图片放在正文前面，第一张也是封面（由调用方填 meta.cover） */
export function buildMarkdown(d: NoteDraft, m: NoteMeta, images: NoteImage[] = [], attachments: string[] = []): string {
  const patched = patchFrontmatter(d, m)
  let head: string
  if (patched !== null) {
    head = patched
  } else {
    // 旧笔记可能带着上一版写进属性的识别初稿；保存时去掉，只留用户确认过的正文
    const extra = m.extra
      ?.split('\n')
      .filter((line) => !/^extract_texts\s*:/.test(line))
      .join('\n')
      .trimEnd()
    const inExtra = (key: string) => !!extra && new RegExp(`^["']?${key}["']?\\s*:`, 'm').test(extra)
    // 新笔记全写；已有笔记只写原来有的键和这次有值的键
    const had = (key: string, hasValue = false) => !m.presentKeys || m.presentKeys.includes(key) || hasValue
    const fm = [
      '---',
      `title: ${q(d.title)}`,
      `domain: ${q(m.domain)}`,
      ...(had('type') && !inExtra('type') ? [`type: ${yamlScalar(m.rawType || m.type)}`] : []),
      ...(had('mode') && !inExtra('mode') ? [`mode: ${yamlScalar(m.rawMode || m.mode)}`] : []),
      ...(m.preservedLabels?.includes('tags') || !had('tags', d.tags.length > 0) ? [] : [`tags: ${list(d.tags)}`]),
      ...(m.preservedLabels?.includes('keywords') || !had('keywords', d.keywords.length > 0)
        ? []
        : [`keywords: ${list(d.keywords)}`]),
      ...(d.collectionThought?.trim() ? [`collection_thought: ${q(d.collectionThought)}`] : []),
      ...(had('source', !!m.source) ? [`source: ${q(m.source)}`] : []),
      ...(had('platform', !!m.platform) ? [`platform: ${q(m.platform)}`] : []),
      ...(had('author', !!m.author) && !hasAuthorList(extra) ? [`author: ${q(m.author)}`] : []),
      ...(m.created ? [`created: ${/^\d{4}-\d{2}-\d{2}$/.test(m.created) ? m.created : q(m.created)}`] : []),
      ...(m.collectedAt && !inExtra('collected_at') ? [`collected_at: ${q(m.collectedAt)}`] : []),
      ...(had('cover', !!m.cover) ? [`cover: ${q(m.cover)}`] : []),
      ...(m.transcript ? [`transcript: ${q(m.transcript)}`] : []),
      ...(m.timingPath ? [`contenttomd_timing: ${q(m.timingPath)}`] : []),
      ...(m.audio ? [`contenttomd_audio: ${q(m.audio)}`] : []),
      ...(m.mediaRange ? [rangeProperty(m.mediaRange)] : []),
      ...(m.video ? [`video: ${q(m.video)}`] : []),
      ...(had('schema') ? ['schema: 1'] : []),
      ...(extra ? [extra] : []),
      '---',
    ]
    head = fm.join('\n')
  }
  const parts = [head]
  if (d.summary) parts.push(`> [!summary] 这条讲什么\n> ${d.summary.replace(/\n+/g, ' ')}`)
  // 提取内容只留原文，视觉收藏沿用已有的正文说明。旧笔记缺少依据时不推断。
  if (m.mediaSource && (m.type === '视频' || m.type === '音频')) {
    parts.push(mediaBlock(m.mediaSource, m.mode === '提取内容' || m.mode === '视觉收藏'))
  } else if (m.mode !== '提取内容' && m.mode !== '导入笔记' && m.mode !== '本地收藏') {
    if (m.legacySpeechNote) parts.push(OLD_SPEECH_NOTE)
    if (m.type === '图片' && (m.imageOnly ?? !m.transcript)) parts.push('> [!note] 仅根据图片整理。')
  }
  for (const i of images) {
    const original =
      i.original && i.crop
        ? ` <!-- contenttomd-crop ${[i.crop.x, i.crop.y, i.crop.w, i.crop.h].join(',')} [原图](<${i.original}>) -->`
        : ''
    parts.push(imageLine(i) + original)
  }
  parts.push(d.body)
  if (attachments.length) {
    const links = attachments.map((path) => {
      const name = path.split('/').pop() ?? path
      return `- [${name.replace(/[[\]]/g, '\\$&')}](<${path}>)`
    })
    parts.push(['<!-- contenttomd-attachments -->', '## 附件', ...links].join('\n'))
  }
  const md = parts.join('\n\n') + '\n'
  // 原文件全用 Windows 换行时照旧，不把一篇笔记写成两种换行混用
  const original = m.originalText ?? ''
  return /\r\n/.test(original) && !/(?:^|[^\r])\n/.test(original) ? md.replace(/\r?\n/g, '\r\n') : md
}

export const SOURCE_TYPES: SourceType[] = ['文字', '图片', '音频', '视频', '文档']

const NoteFileSchema = z.object({
  originalText: z.string(),
  fileId: z.string().nullish(),
  assetsRevision: z.string().nullish(),
  modifiedAt: z.number().nullish(),
  title: z.string(),
  domain: z.string(),
  stem: z.string(),
  kind: z.string().catch(''),
  mode: z.string().catch(''),
  tags: z.array(z.string()).catch([]),
  keywords: z.array(z.string()).catch([]),
  collectionThought: z.string().optional(),
  source: z.string().catch(''),
  platform: z.string().catch(''),
  author: z.string().catch(''),
  created: z.string().catch(''),
  collectedAt: z.string().optional(),
  video: z.string().catch(''),
  audio: z.string().catch(''),
  mediaSize: z.number().nullish(),
  mediaRange: z
    .tuple([z.number(), z.number()])
    .nullish()
    .transform((r) => (r ? { start: r[0], end: r[1] } : undefined))
    .catch({ start: -1, end: -1 }),
  transcript: z.string().catch(''),
  timingPath: z.string().catch(''),
  cover: z.string().catch(''),
  extra: z.string().catch(''),
  propertyIssues: z.array(z.string()).catch([]),
  content: z.string().catch(''),
})

/**
 * 本软件写的笔记，标题跟着文件名走（收藏库列表和笔记页共用）。两种差异不算改名：
 * 文件名清理过标点，以及旧版重名时加的“-日期”“-日期-2”
 */
export function noteTitle(title: string, stem: string): string {
  const original = safeFileTitle(title)
  const [, base, number = ''] = /^(.*)-\d{4}-\d{2}-\d{2}(-\d+)?$/.exec(stem) ?? []
  return !stem || [stem, base, base && base + number].includes(original) ? title : stem
}

/** 外壳遇到重名会给文件名和标题一起加“-2”（note_save.rs 的 with_numbered_title），这里推算出写入的标题和全文 */
export function numberedNote(md: string, title: string, stem: string, path: string) {
  const file = path.split('/').at(-1)!.replace(/\.md$/i, '')
  const suffix = file.startsWith(stem) ? file.slice(stem.length) : ''
  if (!/^-\d+$/.test(suffix)) return null
  return { title: title + suffix, md: md.replace(/^title: ".*(?="$)/m, (line) => line + suffix) }
}

/** 外壳 read_note 的结果。类型、整理方式不认识（别的程序写的笔记）时按文字、要点提炼算 */
export function parseNoteFile(raw: unknown) {
  const f = NoteFileSchema.parse(raw)
  const appNote = !!splitFrontmatter(f.originalText)?.lines.some((line) => /^schema:\s*1\s*$/.test(line))
  return {
    ...f,
    appNote,
    title: appNote ? noteTitle(f.title, f.stem) : f.title,
    kind: SOURCE_TYPES.find((t) => t === f.kind) ?? ('文字' as SourceType),
    mode: NOTE_MODES.find((m) => m === f.mode) ?? ('要点提炼' as NoteMode),
    rawKind: f.kind,
    rawMode: f.mode,
  }
}
export type NoteFile = ReturnType<typeof parseNoteFile>

const IMAGE_LINE = /^!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)\)$/
const ATTACHMENT_FOOTER =
  /(?:^|\n)<!-- contenttomd-attachments -->\r?\n## 附件\r?\n((?:- \[.*\]\(<(?:\.\.\/)*附件\/[^>\n]+>\)(?:\r?\n|$))+)\s*$/

/** 只过滤软件生成的末尾标记，保留可搜索的文件名和正文中的代码示例。 */
export function libraryBody(content: string) {
  if (!content.includes('<!-- contenttomd-attachments -->')) return content
  const footer = ATTACHMENT_FOOTER.exec(content)
  return footer ? content.slice(0, footer.index) + '\n## 附件\n' + footer[1] : content
}
export const INLINE_IMAGE_FILE_PREFIX = '正文图片-'

/**
 * 打开已有笔记：把 buildMarkdown 写出的正文拆回摘要、分析依据、开头的图片和正文。
 * 只认正文最前面连着的这几块，别处的图片留在正文里
 */
export function parseNoteBody(
  content: string,
  type?: SourceType,
  mode?: NoteMode,
): {
  summary: string
  mediaSource?: MediaSource
  imageOnly?: boolean
  legacySpeechNote?: boolean
  images: NoteImage[]
  body: string
  attachments: string[]
} {
  const footer = ATTACHMENT_FOOTER.exec(content)
  const attachments = footer
    ? [...footer[1].matchAll(/\(<((?:\.\.\/)*附件\/[^>\n]+)>\)\r?$/gm)].map((match) => match[1])
    : []
  if (footer) content = content.slice(0, footer.index)
  // 分隔符也留下，正文部分直接拼回，避免压缩代码块内的空行。
  const blocks = trimMarkdownEnd(content.replace(/^\s*\n/, '')).split(/(\n\s*\n)/)
  let summary = ''
  const media = type === '视频' || type === '音频'
  let mediaSource: MediaSource | undefined
  let imageOnly = type === '图片' ? false : undefined
  let legacySpeechNote: true | undefined
  const images: NoteImage[] = []
  let i = 0
  for (; i < blocks.length; i += 2) {
    const b = blocks[i].trim()
    // 保留行首缩进，避免误认代码示例。只取一条由软件生成的说明。
    const marker = media && !mediaSource && !legacySpeechNote ? blocks[i].trimEnd() : ''
    const crop = / <!-- contenttomd-crop (\d+),(\d+),(\d+),(\d+) \[原图\]\(<((?:\.\.\/)?附件\/[^>]+)>\) -->$/.exec(b)
    const imageWithSize = crop ? b.slice(0, crop.index) : b
    const defaultWidth = imageWithSize.endsWith(DEFAULT_WIDTH_MARKER)
    const image = defaultWidth ? imageWithSize.slice(0, -DEFAULT_WIDTH_MARKER.length) : imageWithSize
    const html = readImageHtml(image)
    const wiki = readWikiImage(image)
    const inline = IMAGE_LINE.exec(image)
    const localHtml = html && !html.title && /^(?:\.\.\/|\.\/)?附件\//.test(imageFilePath(html.src)) ? html : null
    const lines = b.split(/\r?\n/)
    if (!summary && lines.length === 2 && lines[0].trim() === '> [!summary] 这条讲什么' && /^>\s*\S/.test(lines[1])) {
      summary = lines[1].replace(/^>\s?/, '').trim()
    } else if (mediaBlocks.has(marker)) {
      mediaSource = mediaBlocks.get(marker)
    } else if (marker === OLD_SPEECH_NOTE) {
      legacySpeechNote = true
    } else if (mode !== '本地收藏' && b === '> [!note] 仅根据图片整理。') {
      imageOnly = true
    } else if (wiki?.markup === image) {
      images.push({
        path: wiki.path,
        caption: '',
        markup: wiki.markup,
        wiki: true,
        ...(wiki.width ? { width: wiki.width } : {}),
      })
    } else if (lines.length === 1 && (localHtml || inline)) {
      const props = localHtml ?? markdownImageAlt(inline?.[1] ?? '')
      const path = localHtml ? imageFilePath(localHtml.src) : (inline?.[2] ?? '').replace(/^<|>$/g, '')
      if (imageFilePath(path).split('/').at(-1)?.startsWith(INLINE_IMAGE_FILE_PREFIX)) break
      images.push({
        caption: props.alt,
        path,
        ...(crop && +crop[3] > 0 && +crop[4] > 0
          ? { original: crop[5], crop: { x: +crop[1], y: +crop[2], w: +crop[3], h: +crop[4] } }
          : {}),
        ...(props.width ? { width: props.width } : {}),
        ...(localHtml?.zoom ? { zoom: localHtml.zoom, markup: image } : {}),
      })
    } else break
  }
  return {
    summary,
    mediaSource,
    imageOnly,
    legacySpeechNote,
    images,
    body: trimMarkdownEnd(blocks.slice(i).join('')),
    attachments,
  }
}

/** 截短文字，不把一个表情符号切成半个：半个表情不是合法文字，拿去当文件名会报错 */
export const cutText = (text: string, max: number) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')

/** 文件名：非法字符换成“-”，截短到 60 字以内（方案第 8 节） */
export function safeFileTitle(title: string): string {
  const t = [...title]
    .map((c) => (c.charCodeAt(0) < 32 ? '-' : c))
    .join('')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '-')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const stem = cutText(t, 60).replace(/[.\s]+$/g, '') || '未命名'
  return reservedDevice(stem) ? cutText('_' + stem, 60).replace(/[.\s]+$/g, '') : stem
}

export function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
