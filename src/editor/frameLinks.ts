import type { Node } from '@tiptap/pm/model'
import type { TranscriptRow } from '../core/transcript'
import type { FrameLink } from '../core/frameLinks'
import { splitSentences } from '../core/sourceMatch'

type Target = { pos: number; number?: number }
export type LocatedFrame = FrameLink & {
  time: number
  from: number
  to: number
  after: number
  text: string
  target: Target
}
export type FrameGroup = Target & { items: LocatedFrame[] }

// 只用明确对应的逐句时间排除明显冲突。没有逐句时间、仅看画面的任务仍能核对原图。
export function compatibleTime(link: FrameLink, rows: TranscriptRow[]) {
  if (link.quote.length < 6) return true
  const spoken = rows.filter((row) => row.cue && row.text.includes(link.quote))
  const cue = spoken.length === 1 ? spoken[0].cue : undefined
  return !cue || (link.seconds >= cue.start - 5 && link.seconds <= cue.end + 5)
}

/** 使用编辑器文档坐标，不从含有序号、按钮、图片工具的页面文字反推位置。 */
export function locateFrames(doc: Node, links: FrameLink[], times: number[]) {
  const matches = new Map<number, LocatedFrame | null>()
  let heading: Target | undefined
  let number = 0
  doc.descendants((node, pos, parent) => {
    if (node.type.name === 'heading') {
      if (parent === doc)
        heading = node.attrs.level === 3 ? { pos: pos + node.nodeSize - 1, number: ++number } : undefined
      return false
    }
    if (node.type.name !== 'paragraph') return !node.isTextblock && !node.type.spec.tableRole
    // 叶节点占一个坐标，不让图片两侧的文字被拼成一个短语。加粗和高亮不占坐标。
    const text = node.textBetween(0, node.content.size, '', '\uFFFC')
    for (const link of links) {
      const index = text.indexOf(link.quote)
      if (index < 0) continue
      const seconds = [...text.matchAll(/截图\s*(?:时间\s*)?[：:]?\s*(\d+(?:\.\d+)?)\s*秒/g)]
      const sentence =
        seconds.length > 1 ? splitSentences(text).find((s) => s.start <= index && s.end > index) : undefined
      const local = sentence ? seconds.filter((m) => m.index >= sentence.start && m.index < sentence.end) : seconds
      if (
        matches.has(link.frame) ||
        index !== text.lastIndexOf(link.quote) ||
        (seconds.length > 0 && !local.some((m) => Math.abs(Number(m[1]) - link.seconds) <= 0.5))
      ) {
        matches.set(link.frame, null)
        continue
      }
      const from = pos + 1 + index
      const after = pos + node.nodeSize
      matches.set(link.frame, {
        ...link,
        time: times[link.frame - 1],
        text,
        from,
        to: from + link.quote.length,
        after,
        target: heading ?? { pos: after - 1 },
      })
    }
    return false
  })
  const result: LocatedFrame[] = []
  for (const item of matches.values()) if (item) result.push(item)
  return result.sort((a, b) => a.from - b.from || a.time - b.time)
}

/** 编辑后保留仍可唯一核对的原段落。删除或改写时不把入口转交给相似内容。 */
export function groupFrames(items: LocatedFrame[], original: LocatedFrame[]) {
  const groups = new Map<number, FrameGroup>()
  for (const item of items) {
    if (!original.some((old) => old.frame === item.frame && old.text === item.text)) continue
    const group: FrameGroup = groups.get(item.target.pos) ?? { ...item.target, items: [] }
    group.items.push(item)
    groups.set(group.pos, group)
  }
  return [...groups.values()]
}
