import { buildMarkdown, cutText, safeFileTitle, type NoteImage } from '../core/note'
import { cropForSave, type Rect } from '../core/image'
import type { PartialNote, JobImage } from '../core/pipeline'
import { writeAttachment, removeAttachment, saveNote } from './tauri'

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

export async function writeImage(
  created: string,
  title: string,
  root: string,
  picture: { file: File; crop: Rect | null },
  index: number,
) {
  const blob = await cropForSave(picture.file, picture.crop)
  const ext = EXT[blob.type] ?? picture.file.name.split('.').pop() ?? 'png'
  const name = `${created}-${cutText(safeFileTitle(title), 20)}-${index + 1}.${ext}`
  return writeAttachment(root, created.slice(0, 7), name, blob)
}

/** 图片按裁剪框写进 附件/年-月/（方案第 10.4 节）。写不进去的跳过并记下，笔记照样保存 */
export async function writeImages(
  created: string,
  title: string,
  root: string,
  pictures: {
    index: number
    file: File
    crop: Rect | null
    width?: number
    caption: string
    retainOriginal?: boolean
  }[],
) {
  const slots: PartialNote['slots'] = []
  const images: NoteImage[] = []
  const written: string[] = []
  const failed: string[] = []
  for (const [i, p] of pictures.entries()) {
    const start = written.length
    try {
      const rel = await writeImage(created, title, root, p, i)
      written.push(rel)
      let original: string | undefined
      if (p.retainOriginal && p.crop) {
        const source = await writeImage(created, title, root, { file: p.file, crop: null }, i)
        written.push(source)
        original = `../${source}`
      }
      images.push({
        ...(original && p.crop ? { original, crop: p.crop } : {}),
        path: `../${rel}`,
        caption: p.caption,
        width: p.width,
      })
      slots.push(images[images.length - 1])
    } catch {
      slots.push({ index: p.index, crop: p.crop, width: p.width, caption: p.caption, retainOriginal: p.retainOriginal })
      await Promise.allSettled(written.splice(start).map((path) => removeAttachment(root, path)))
      failed.push(`第 ${i + 1} 张`)
    }
  }
  return { images, written, failed, slots }
}

/** 只补缺图，全部就绪后按首次写入的全文做并发检查。 */
export async function retryImages(note: PartialNote, originals: JobImage[]) {
  const { draft, meta, root, path, expected, slots } = note
  const parts = path.split('/')
  const stem = parts.pop()!.replace(/\.md$/i, '')
  const domain = parts.join('/')
  const missing = slots.flatMap((slot) => ('index' in slot ? [{ ...slot, file: originals[slot.index].file }] : []))
  const { images, written, failed } = await writeImages(meta.created, draft.title, root, missing)
  try {
    if (failed.length) throw new Error('图片仍未保存，请检查磁盘空间和写入权限。')
    if (!domain)
      for (const image of images) {
        image.path = image.path.replace(/^\.\.\//, '')
        if (image.original) image.original = image.original.replace(/^\.\.\//, '')
      }
    let i = 0
    const ordered = slots.map((slot) => ('index' in slot ? images[i++] : slot))
    const md = buildMarkdown(draft, { ...meta, cover: ordered[0].path }, ordered)
    await saveNote(root, path, domain, stem, md, expected)
  } catch (error) {
    await Promise.allSettled(written.map((file) => removeAttachment(root, file)))
    throw error
  }
}
