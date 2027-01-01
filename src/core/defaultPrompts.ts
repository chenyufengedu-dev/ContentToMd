// 四种整理方式的系统默认始终取内置版本。早期可直接改写的文件独立保留。
import common from '../prompts/_通用.md?raw'
import domainSuggestion from '../prompts/_领域建议.md?raw'
import wording from '../prompts/_表述规则.md?raw'
import faithful from '../prompts/原文精修.md?raw'
import points from '../prompts/要点提炼.md?raw'
import visual from '../prompts/视觉收藏.md?raw'
import extract from '../prompts/提取内容.md?raw'
import type { Mode, Prompts } from './note'
import type { Config } from './config'

export const DEFAULT_PROMPTS: Prompts = {
  _通用: common.replace('{{领域建议}}', domainSuggestion.trim()).replace('{{表述规则}}', wording.trim()),
  原文精修: faithful,
  要点提炼: points,
  视觉收藏: visual,
  提取内容: extract,
}

export function usesDefaultPrompt(prompts: Prompts, key: keyof Prompts): boolean {
  return prompts[key].replaceAll('\r\n', '\n').trim() === DEFAULT_PROMPTS[key].replaceAll('\r\n', '\n').trim()
}

const commonSections = DEFAULT_PROMPTS._通用.replace(/\r\n/g, '\n').trim().split('\n\n')
const commonFormat = [commonSections[1], ...commonSections.slice(-2)].join('\n\n')
const extractFormat = extract
  .replace(/\r\n/g, '\n')
  .split('\n')
  .filter((line) => line.startsWith('- 图片：') || line.startsWith('- summary'))

export function requiredPromptText(key: keyof Prompts): string {
  if (key === '_通用') return commonFormat
  return key === '提取内容' ? extractFormat.join('\n') : ''
}

export function editablePromptText(key: keyof Prompts, text: string): string {
  text = text.replace(/\r\n/g, '\n')
  const required = requiredPromptText(key)
  if (!required) return text.trim()
  if (key === '_通用')
    return [commonSections[1], ...commonSections.slice(-2)]
      .reduce((value, part) => value.replace(part, ''), text)
      .replace(/^只返回[^\n]*JSON[^\n]*\n(?:(?:[ \t]*[-*][ \t]+[^\n]*|[ \t]*\{\{领域建议\}\})\n?)+/m, '')
      .trim()
  return text
    .split('\n')
    .filter((line) => !extractFormat.includes(line))
    .join('\n')
    .trim()
}

export function selectedPrompt(config: Config, mode: Mode) {
  const id = config.promptFileSelections?.[mode]
  const file = config.promptFiles?.find((entry) => !entry.missing && entry.mode === mode && entry.id === id)
  if (file?.text.trim() && !file.text.includes('\0')) return file
}

export async function promptDigest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** 旧文件原地保留。只记录已接收的版本，避免重启后恢复用户已删除或改写的内容。 */
export async function initializePrompts(config: Config, disk: Prompts): Promise<Prompts> {
  for (const mode of Object.keys(DEFAULT_PROMPTS) as (keyof Prompts)[]) {
    if (mode === '_通用' || !disk[mode] || usesDefaultPrompt(disk, mode)) continue
    const text = editablePromptText(mode, disk[mode])
    if (!text || text.includes('\0') || text === editablePromptText(mode, DEFAULT_PROMPTS[mode])) continue
    const digest = await promptDigest(text)
    const previous = config.legacyPromptHashes?.[mode]
    if (previous === digest) continue
    const files = config.promptFiles?.filter((file) => file.mode === mode) ?? []
    let file = files.find((entry) => !entry.missing && entry.text === text)
    if (!file) {
      const label = '旧版自定义指令'
      let name = label
      for (let n = 2; files.some((entry) => entry.name === name); n++) name = label + ' ' + n
      file = { id: crypto.randomUUID(), mode, name, text }
      config.promptFiles = [...(config.promptFiles ?? []), file]
    }
    // 已选的指令（包括暂时丢失的文件）和后来主动切回的系统默认都优先。
    if (!previous && !config.promptFileSelections?.[mode]) {
      config.promptFileSelections = { ...config.promptFileSelections, [mode]: file.id }
    }
    config.legacyPromptHashes = { ...config.legacyPromptHashes, [mode]: digest }
  }
  return { ...DEFAULT_PROMPTS, _通用: disk._通用 ?? DEFAULT_PROMPTS._通用 }
}

// 旧版同时保存了选项和正文。以选项为准，不一致的手写正文保留为可切回的独立指令。
export function migratePromptChoices(config: Config, base: Prompts = DEFAULT_PROMPTS) {
  const previous = config.promptOverrides
  if (!previous) return
  for (const mode of Object.keys(previous) as (keyof Prompts)[]) {
    if (mode === '_通用') continue
    const text = previous[mode]
    if (text === undefined) continue
    let file = config.promptFiles?.find((entry) => entry.mode === mode && entry.text === text)
    if (!file) {
      // 旧版本切回默认时曾把默认正文写成覆盖项。
      if (text === editablePromptText(mode, base[mode]) || text === editablePromptText(mode, DEFAULT_PROMPTS[mode]))
        continue
      file = { id: crypto.randomUUID(), mode, name: '自定义指令', text }
      config.promptFiles = [...(config.promptFiles ?? []), file]
    }
    if (!selectedPrompt(config, mode)) config.promptFileSelections = { ...config.promptFileSelections, [mode]: file.id }
  }
  if (previous._通用 !== undefined) config.promptOverrides = { _通用: previous._通用 }
  else delete config.promptOverrides
}

export function resolvePrompts(base: Prompts, config: Config): Prompts {
  const result = { ...base }
  for (const key of Object.keys(base) as (keyof Prompts)[]) {
    if (key === '_通用') continue
    const text = selectedPrompt(config, key)?.text
    if (text === undefined) continue
    const editable = editablePromptText(key, text)
    // 原样复制时保留内置返回格式在正文里的位置，尤其是逐图提取。
    result[key] =
      editable === editablePromptText(key, DEFAULT_PROMPTS[key])
        ? DEFAULT_PROMPTS[key]
        : [editable, requiredPromptText(key)].filter(Boolean).join('\n\n')
  }
  return result
}
