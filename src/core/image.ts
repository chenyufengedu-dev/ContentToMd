// 截图和照片：检查张数大小、自动裁剪（F29）、压缩后发给看图服务（方案第 9.4、11、12 节）
// 纯计算的部分（裁剪框）不依赖浏览器，可以单独测试；读图、压缩要用 WebView 的画布

import { AppError } from './errors'

export const MAX_IMAGES = 12
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** 发给看图服务前压缩到长边不超过这个值（方案第 13 节隐私说明） */
export const AI_LONG_EDGE = 1568
/** 小截图走无损编码。按最多 12 张计，PNG 转为 Base64 后合计不超过约 2 MiB。 */
const MAX_AI_PNG_BYTES = 128 * 1024

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}
export interface Pixels {
  data: Uint8ClampedArray // RGBA
  width: number
  height: number
}

/** 和参考颜色相差不超过这个值（各通道之和）算同一种颜色，容忍压缩噪点 */
const TOLERANCE = 30

const near = ({ data }: Pixels, p: number, ref: number) =>
  Math.abs(data[p] - data[ref]) + Math.abs(data[p + 1] - data[ref + 1]) + Math.abs(data[p + 2] - data[ref + 2]) <=
  TOLERANCE

/**
 * 在 rect 里从四边往里收，去掉纯色（或接近纯色）的边。
 * 边的颜色取 rect 的角：上边和左边看左上角，下边和右边看右下角
 */
export function trimUniformEdges(im: Pixels, rect: Rect): Rect {
  const at = (x: number, y: number) => (y * im.width + x) * 4
  const rowIs = (y: number, x0: number, x1: number, ref: number) => {
    for (let x = x0; x < x1; x++) if (!near(im, at(x, y), ref)) return false
    return true
  }
  const colIs = (x: number, y0: number, y1: number, ref: number) => {
    for (let y = y0; y < y1; y++) if (!near(im, at(x, y), ref)) return false
    return true
  }
  const tl = at(rect.x, rect.y)
  const br = at(rect.x + rect.w - 1, rect.y + rect.h - 1)
  let top = rect.y
  let bottom = rect.y + rect.h // 不含
  let left = rect.x
  let right = rect.x + rect.w // 不含
  while (top < bottom && rowIs(top, left, right, tl)) top++
  if (top === bottom) return rect // 整块都是纯色，不裁
  while (bottom > top && rowIs(bottom - 1, left, right, br)) bottom--
  while (left < right && colIs(left, top, bottom, tl)) left++
  while (right > left && colIs(right - 1, top, bottom, br)) right--
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/** AI 给的主体区域 [x, y, 宽, 高]（占整张图的比例）换成像素；格式不对或小于整张 5% 时返回 null */
export function regionToRect(region: unknown, width: number, height: number): Rect | null {
  if (!Array.isArray(region) || region.length !== 4 || !region.every((n) => typeof n === 'number' && isFinite(n)))
    return null
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  const [x0, y0] = [clamp(region[0]), clamp(region[1])]
  const x1 = clamp(region[0] + region[2])
  const y1 = clamp(region[1] + region[3])
  if ((x1 - x0) * (y1 - y0) < 0.05) return null
  const x = Math.round(x0 * width)
  const y = Math.round(y0 * height)
  return { x, y, w: Math.round(x1 * width) - x, h: Math.round(y1 * height) - y }
}

/** 一行（或一列）在 [from, to) 之间是纯色时，返回它第一个像素的位置；有内容时返回 null */
type Blank = (line: number) => number | null
const blankRows =
  (im: Pixels, from: number, to: number): Blank =>
  (y) => {
    const ref = (y * im.width + from) * 4
    for (let p = ref + 4; p < (y * im.width + to) * 4; p += 4) if (!near(im, p, ref)) return null
    return ref
  }
const blankColumns =
  (im: Pixels, from: number, to: number): Blank =>
  (x) => {
    const ref = (from * im.width + x) * 4
    for (let y = from + 1; y < to; y++) if (!near(im, (y * im.width + x) * 4, ref)) return null
    return ref
  }

/** 漏掉的内容最远找到框外多少（占这个方向总长的比例），再远就当作 AI 有意不要的 */
const REACH = 0.08
/** 空隙不超过短边的这个比例，才算紧挨着（手机截图里约等于段落间距） */
const MAX_GAP = 0.08
/** 裁剪后四周留的空白，占短边的比例 */
const MARGIN = 0.015

/**
 * AI 估的框常偏小几行，照着裁会丢正文。把 [start, end) 的两头向外扩到空白处：
 * 切在内容中间的，扩到这块内容结束；外面紧挨着还有内容的，一起包进来。
 * 空隙太大，或隔着分隔线、换了底色，就是另一块界面，不包进来。
 * 分不清时宁可多留一点导航栏，也不丢正文
 */
function growToBlank(im: Pixels, blank: Blank, start: number, end: number, size: number): [number, number] {
  const maxGap = MAX_GAP * Math.min(im.width, im.height)
  /** inner 是框里最靠边的一条，limit 是图片外的第一条 */
  const grow = (inner: number, step: 1 | -1, limit: number) => {
    let edge = inner + step
    if (blank(inner) === null) while (edge !== limit && blank(edge) === null) edge += step
    let last = edge - step
    while (last !== inner - (end - start) * step && blank(last) !== null) last -= step
    for (;;) {
      let next = last + step
      const background = next === limit ? null : blank(next)
      if (background === null) return edge
      while (next !== limit) {
        const ref = blank(next)
        if (ref === null) break
        if (!near(im, ref, background)) return edge
        next += step
      }
      if (next === limit || Math.abs(next - last) - 1 > maxGap) return edge
      while (next !== limit && blank(next) === null) next += step
      if (Math.abs(next - inner) > REACH * size) return edge
      edge = next
      last = next - step
    }
  }
  return [grow(start, -1, -1) + 1, grow(end - 1, 1, size)]
}

/** 向外留一点空白；碰到内容、分隔线或别的底色就停 */
function addMargin(im: Pixels, blank: Blank, start: number, end: number, size: number): [number, number] {
  const margin = Math.round(MARGIN * Math.min(im.width, im.height))
  const pad = (edge: number, step: 1 | -1, limit: number) => {
    const background = edge === limit ? null : blank(edge)
    if (background === null) return edge
    for (let i = 0; i < margin && edge !== limit; i++, edge += step) {
      const ref = blank(edge)
      if (ref === null || !near(im, ref, background)) break
    }
    return edge
  }
  return [pad(start - 1, -1, -1) + 1, pad(end, 1, size)]
}

type FitSides = (im: Pixels, blank: Blank, start: number, end: number, size: number) => [number, number]
function fitRect(im: Pixels, r: Rect, fit: FitSides): Rect {
  const [top, bottom] = fit(im, blankRows(im, r.x, r.x + r.w), r.y, r.y + r.h, im.height)
  const [left, right] = fit(im, blankColumns(im, top, bottom), r.x, r.x + r.w, im.width)
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/**
 * 自动裁剪：先用 AI 给出的主体区域（去掉状态栏、App 界面），补上被它漏掉的内容，
 * 再去掉区域里的纯色边，四周留一点空白。裁掉的不到 2% 时返回 null，表示不用裁
 */
export function autoCrop(im: Pixels, aiRegion: unknown): Rect | null {
  const full = { x: 0, y: 0, w: im.width, h: im.height }
  const region = regionToRect(aiRegion, im.width, im.height)
  const body = trimUniformEdges(im, region ? fitRect(im, region, growToBlank) : full)
  const r = fitRect(im, body, addMargin)
  return r.w * r.h >= full.w * full.h * 0.98 ? null : r
}

/** 放入图片时的检查：不是图片、超过 20MB、超过张数上限的不加入，并说明原因（方案第 7 节 US2） */
export function checkImages<T extends { name: string; size: number; type: string }>(
  existing: number,
  files: T[],
): { accepted: T[]; rejected: { name: string; reason: string }[] } {
  const accepted: T[] = []
  const rejected: { name: string; reason: string }[] = []
  for (const f of files) {
    if (!f.type.startsWith('image/')) rejected.push({ name: f.name, reason: '无法识别为图片，请选择其他文件。' })
    else if (f.size > MAX_IMAGE_BYTES) rejected.push({ name: f.name, reason: '图片超过 20MB，请压缩后重试。' })
    else if (existing + accepted.length >= MAX_IMAGES)
      rejected.push({ name: f.name, reason: `最多可添加 ${MAX_IMAGES} 张图片。` })
    else accepted.push(f)
  }
  return { accepted, rejected }
}

// ---------------- 以下要用 WebView 的画布 ----------------

/** 读出图片的像素 */
export async function readPixels(blob: Blob, crop?: Rect | null): Promise<Pixels> {
  const bmp = crop ? await createImageBitmap(blob, crop.x, crop.y, crop.w, crop.h) : await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bmp.width, bmp.height)
  const g = canvas.getContext('2d')!
  g.drawImage(bmp, 0, 0)
  bmp.close()
  const { data } = g.getImageData(0, 0, canvas.width, canvas.height)
  return { data, width: canvas.width, height: canvas.height }
}

/** 过长截图整张缩小后宽度不足长边的三分之一，分段保留小字。最多三段，交界处重叠约两行。 */
export function readingSlices(width: number, height: number, limit: number): Rect[] {
  const count = Math.min(limit, 3, Math.ceil(height / Math.max(AI_LONG_EDGE, width * 3)))
  const margin = Math.ceil(width * 0.05)
  return Array.from({ length: count }, (_, index) => {
    const y = Math.max(0, Math.floor((height * index) / count) - margin)
    const end = Math.min(height, Math.ceil((height * (index + 1)) / count) + margin)
    return { x: 0, y, w: width, h: end - y }
  })
}

/** 先取识别范围，再从同一张位图依次编码，不改变原图与附件数量。 */
export async function toAiDataUrls(
  blob: Blob,
  crop: Rect | null,
  limit: number,
  cancel: AbortSignal,
): Promise<string[]> {
  if (cancel.aborted) throw new AppError('cancelled', '已取消')
  const bmp = crop ? await createImageBitmap(blob, crop.x, crop.y, crop.w, crop.h) : await createImageBitmap(blob)
  try {
    const parts = readingSlices(bmp.width, bmp.height, limit)
    if (cancel.aborted) throw new AppError('cancelled', '已取消')
    if (parts.length === 1) {
      // 只从画布导出，避免把原文件的元数据和选区外的内容一起发送。
      const preferPng =
        blob.type === 'image/png' && blob.size <= MAX_AI_PNG_BYTES && Math.max(bmp.width, bmp.height) <= AI_LONG_EDGE
      return encodeAiImage(bmp, bmp.width, bmp.height, AI_LONG_EDGE, { preferPng }).then((url) => [url])
    }
    const urls: string[] = []
    for (const part of parts) {
      if (cancel.aborted) throw new AppError('cancelled', '已取消')
      urls.push(await encodeAiImage(bmp, part.w, part.h, AI_LONG_EDGE, { sourceY: part.y }))
    }
    return urls
  } finally {
    bmp.close()
  }
}

// 在首次 await 前完成绘制，调用者可以立即释放原图。
export async function encodeAiImage(
  source: ImageBitmap | HTMLVideoElement,
  width: number,
  height: number,
  edge = AI_LONG_EDGE,
  { sourceY, preferPng }: { sourceY?: number; preferPng?: boolean } = {},
): Promise<string> {
  const scale = Math.min(1, edge / Math.max(width, height))
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
  let out: Blob
  try {
    const g = canvas.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, canvas.width, canvas.height)
    if (sourceY === undefined) g.drawImage(source, 0, 0, canvas.width, canvas.height)
    else g.drawImage(source, 0, sourceY, width, height, 0, 0, canvas.width, canvas.height)
    // 浏览器重编码后可能比原文件大，超过预算或编码失败时仍可用原来的 JPEG。
    const png = preferPng ? await canvas.convertToBlob({ type: 'image/png' }).catch(() => null) : null
    out = png && png.size <= MAX_AI_PNG_BYTES ? png : await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
  } finally {
    canvas.width = canvas.height = 0
  }
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(out)
  })
}

/** 按裁剪框导出要保存的图片；没有裁剪时原样返回，不重新编码（方案第 10.4 节：不压缩） */
export async function cropForSave(blob: Blob, crop: Rect | null, format?: 'image/png'): Promise<Blob> {
  if (!crop && !format) return blob
  const bmp = crop ? await createImageBitmap(blob, crop.x, crop.y, crop.w, crop.h) : await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bmp.width, bmp.height)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0)
  bmp.close()
  // 照片保持 JPEG（高质量），其他一律 PNG，不丢细节
  return !format && blob.type === 'image/jpeg'
    ? canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 })
    : canvas.convertToBlob({ type: 'image/png' })
}

/** 按宽度等比缩小到 maxW 以内；原图本来就小时不放大 */
export function scaledSize(width: number, height: number, maxW: number): { w: number; h: number } {
  const w = Math.min(width, maxW)
  return { w, h: Math.max(1, Math.round((height * w) / width)) }
}

/** 收藏库卡片用的缩略图宽度：卡片约 190 宽，400 够高清屏用 */
export const THUMB_W = 400
/** 模糊图：200 宽、模糊半径 4（和卡片差不多大，显示时基本不拉伸，不会出马赛克） */
export const BLUR_W = 200
const BLUR_RADIUS = 4

/**
 * 收藏库卡片的封面（F21）：一张缩略图、一张已经模糊好的图。只在内存里用，不写进收藏库。
 * 列表里不放原图（原图长边上千像素，每次显示都要缩小重画）；模糊在这里画一次，显示时不再用模糊滤镜
 */
export async function coverThumbs(blob: Blob): Promise<{ thumb: Blob; blurred: Blob }> {
  const bmp = await createImageBitmap(blob)
  const make = (maxW: number, blur = 0) => {
    const { w, h } = scaledSize(bmp.width, bmp.height, maxW)
    const canvas = new OffscreenCanvas(w, h)
    const g = canvas.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    if (blur) g.filter = `blur(${blur}px)`
    // 模糊会让四边变透明：画得比画布大一圈盖住
    const m = blur * 2
    g.drawImage(bmp, -m, -m, w + 2 * m, h + 2 * m)
    return canvas.convertToBlob({ type: 'image/webp', quality: 0.85 })
  }
  try {
    return { thumb: await make(THUMB_W), blurred: await make(BLUR_W, BLUR_RADIUS) }
  } finally {
    bmp.close()
  }
}
