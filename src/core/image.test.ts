import { describe, expect, it, vi } from 'vitest'
import {
  autoCrop,
  checkImages,
  regionToRect,
  scaledSize,
  trimUniformEdges,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  readingSlices,
  toAiDataUrls,
} from './image'

it('小截图从选区无损编码；输出过大、需缩小或原图是照片时沿用 JPEG', async () => {
  const crop = { x: 30, y: 50, w: 640, h: 320 }
  const bitmap = vi.fn(async () => ({ width: crop.w, height: crop.h, close: vi.fn() }))
  vi.stubGlobal('createImageBitmap', bitmap)
  let pngSize: number | null = 50 * 1024
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext() {
        return { fillRect() {}, drawImage() {} }
      }
      async convertToBlob({ type }: ImageEncodeOptions) {
        const size = type === 'image/png' ? pngSize : 1024
        if (size === null) throw new Error('无法编码 PNG')
        return new Blob([new Uint8Array(size)], { type })
      }
    },
  )
  vi.stubGlobal(
    'FileReader',
    class {
      result = ''
      onload = () => {}
      readAsDataURL(blob: Blob) {
        this.result = blob.type + ':' + blob.size
        this.onload()
      }
    },
  )
  try {
    const send = (blob: Blob) => toAiDataUrls(blob, crop, 1, new AbortController().signal)
    const screenshot = new Blob(['original'], { type: 'image/png' })
    expect(await send(screenshot)).toEqual(['image/png:51200'])
    expect(bitmap).toHaveBeenCalledWith(screenshot, 30, 50, 640, 320)
    expect(await send(new Blob(['photo'], { type: 'image/jpeg' }))).toEqual(['image/jpeg:1024'])
    const large = new Blob([new Uint8Array(129 * 1024)], { type: 'image/png' })
    expect(await send(large)).toEqual(['image/jpeg:1024'])
    bitmap.mockResolvedValueOnce({ width: 1800, height: 800, close: vi.fn() })
    expect(await send(screenshot)).toEqual(['image/jpeg:1024'])
    pngSize = 129 * 1024
    expect(await send(screenshot)).toEqual(['image/jpeg:1024'])
    pngSize = null
    expect(await send(screenshot)).toEqual(['image/jpeg:1024'])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('只拆压缩后难读的长图，覆盖首尾和交界处，受剩余张数限制', () => {
  const parts = readingSlices(1080, 7200, 2)
  expect(parts).toHaveLength(2)
  expect(parts[0].y).toBe(0)
  expect(parts[0].h).toBeGreaterThan(parts[1].y)
  expect(parts[1].y + parts[1].h).toBe(7200)
  expect(readingSlices(1080, 7200, MAX_IMAGES)).toHaveLength(3)
  expect(readingSlices(1080, 7200, 1)).toEqual([{ x: 0, y: 0, w: 1080, h: 7200 }])
  expect(readingSlices(1080, 1920, MAX_IMAGES)).toHaveLength(1)
  expect(readingSlices(300, 1500, MAX_IMAGES)).toHaveLength(1)
})

/** 造一张 RGBA 图：整张填 bg，再在 rect 里填 fg */
function img(w: number, h: number, bg: number[], fg?: { x: number; y: number; w: number; h: number; c: number[] }) {
  const d = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inFg = fg && x >= fg.x && x < fg.x + fg.w && y >= fg.y && y < fg.y + fg.h
      d.set(inFg ? fg.c : bg, (y * w + x) * 4)
    }
  return { data: d, width: w, height: h }
}
const WHITE = [255, 255, 255, 255]
const RED = [200, 30, 30, 255]

describe('trimUniformEdges', () => {
  it('去掉四周的纯色边，留下主体', () => {
    const im = img(100, 80, WHITE, { x: 10, y: 20, w: 50, h: 30, c: RED })
    expect(trimUniformEdges(im, { x: 0, y: 0, w: 100, h: 80 })).toEqual({ x: 10, y: 20, w: 50, h: 30 })
  })

  it('只在给定的区域里找', () => {
    const im = img(100, 80, WHITE, { x: 10, y: 20, w: 50, h: 30, c: RED })
    expect(trimUniformEdges(im, { x: 30, y: 0, w: 70, h: 80 })).toEqual({ x: 30, y: 20, w: 30, h: 30 })
  })

  it('接近纯色（有轻微噪点）也算纯色边', () => {
    const im = img(40, 40, [250, 250, 250, 255], { x: 5, y: 5, w: 30, h: 30, c: RED })
    im.data.set([244, 252, 247, 255], 0) // 左上角一个略有差异的点
    expect(trimUniformEdges(im, { x: 0, y: 0, w: 40, h: 40 })).toEqual({ x: 5, y: 5, w: 30, h: 30 })
  })

  it('整张都是纯色时不裁', () => {
    const im = img(30, 30, WHITE)
    expect(trimUniformEdges(im, { x: 0, y: 0, w: 30, h: 30 })).toEqual({ x: 0, y: 0, w: 30, h: 30 })
  })
})

describe('regionToRect', () => {
  it('把 AI 给的比例换成像素，并限制在图内', () => {
    expect(regionToRect([0.1, 0.2, 0.5, 0.5], 1000, 2000)).toEqual({ x: 100, y: 400, w: 500, h: 1000 })
    expect(regionToRect([0.5, 0.5, 0.9, 0.9], 100, 100)).toEqual({ x: 50, y: 50, w: 50, h: 50 })
  })

  it('格式不对、太小时不用', () => {
    expect(regionToRect(undefined, 100, 100)).toBeNull()
    expect(regionToRect([0.1, 0.1, 'x', 0.5], 100, 100)).toBeNull()
    expect(regionToRect([0, 0, 0.1, 0.1], 100, 100)).toBeNull() // 不到整张的 5%
  })
})

/** 仿手机截图 540×1200：顶部状态栏和导航栏，五行正文，底部按钮栏。每行字之间都有空隙 */
function phone() {
  const im = img(540, 1200, WHITE)
  const text = (y: number, h: number, x0: number, x1: number) => {
    for (let x = x0; x < x1; x += 12)
      for (let dy = 0; dy < h; dy++)
        for (let dx = 0; dx < 8; dx++) im.data.set([30, 30, 30, 255], ((y + dy) * 540 + x + dx) * 4)
  }
  const divider = (y: number) => {
    for (let x = 0; x < 540; x++) im.data.set([225, 225, 225, 255], (y * 540 + x) * 4)
  }
  text(15, 16, 30, 510) // 状态栏
  text(72, 22, 200, 340) // 导航标题，离正文很近，靠分隔线区分
  divider(100)
  for (const y of [130, 170, 210, 270, 310]) text(y, 22, 40, 500)
  divider(1120)
  text(1145, 24, 60, 480) // 底部按钮
  return im
}
const box = (x: number, y: number, right: number, bottom: number) => [
  x / 540,
  y / 1200,
  (right - x) / 540,
  (bottom - y) / 1200,
]
/** 正文在 x 40～504、y 130～332；四周留 8 像素（短边的 1.5%） */
const BODY = { x: 32, y: 122, w: 480, h: 218 }

describe('autoCrop', () => {
  it('先用 AI 给的主体区域，再去掉区域里的纯色边', () => {
    // 顶部 10 行是“状态栏”（红色），下面白底上有一块主体
    const im = img(100, 100, WHITE, { x: 0, y: 0, w: 100, h: 10, c: RED })
    for (let y = 40; y < 70; y++) for (let x = 20; x < 80; x++) im.data.set([20, 20, 20, 255], (y * 100 + x) * 4)
    expect(autoCrop(im, [0, 0.15, 1, 0.85])).toEqual({ x: 18, y: 38, w: 64, h: 34 })
  })

  it('没有 AI 区域时只去纯色边，四周同样留白', () => {
    const im = img(200, 200, WHITE, { x: 50, y: 50, w: 100, h: 60, c: RED })
    expect(autoCrop(im, undefined)).toEqual({ x: 47, y: 47, w: 106, h: 66 })
  })

  it('裁完几乎没变时返回 null，表示不用裁', () => {
    const im = img(50, 50, RED)
    expect(autoCrop(im, undefined)).toBeNull()
  })

  it('框正好时去掉状态栏、导航栏和底部按钮', () => {
    expect(autoCrop(phone(), box(0, 110, 540, 1100))).toEqual(BODY)
  })

  it.each([
    ['少框了最后一行', box(0, 110, 540, 300)],
    ['少框了最后一段', box(0, 110, 540, 250)],
    ['从最后一行中间切过', box(0, 110, 540, 320)],
    ['少框了第一行', box(0, 160, 540, 1100)],
    ['左右两边切掉了字', box(60, 110, 480, 1100)],
  ])('%s时向外扩到完整的正文，不带上按钮栏', (_, region) => {
    expect(autoCrop(phone(), region)).toEqual(BODY)
  })

  it('最多往外补图片高度的 8%，再远的行不补', () => {
    // 框停在第三行上方：第四行在 8% 以内，第五行超出
    expect(autoCrop(phone(), box(0, 110, 540, 205))).toEqual({ ...BODY, h: 178 })
  })

  it('框正好停在另一块内容的边上时，不把那一块带进来', () => {
    const im = phone()
    // 正文下面隔着大片空白，有一张推荐图片
    for (let y = 700; y < 780; y++)
      for (let x = 40; x < 500; x++) if ((x + y) % 2) im.data.set([20, 20, 90, 255], (y * 540 + x) * 4)
    expect(autoCrop(im, box(0, 110, 540, 700))).toEqual(BODY)
  })

  it('框从照片中间切过、外面又没有空白时，这一边不裁', () => {
    // 白色导航栏下面是一张铺到底的照片
    const im = img(200, 400, WHITE, { x: 0, y: 40, w: 200, h: 360, c: RED })
    for (let y = 40; y < 400; y++)
      for (let x = y % 2; x < 200; x += 2) im.data.set([20, 20, 90, 255], (y * 200 + x) * 4)
    expect(autoCrop(im, [0, 0.1, 1, 0.6])).toEqual({ x: 0, y: 37, w: 200, h: 363 })
  })
})

describe('checkImages', () => {
  const f = (name: string, size: number, type = 'image/png') => ({ name, size, type })

  it('超过张数和大小的部分不加入，并说明原因', () => {
    const existing = Array.from({ length: MAX_IMAGES - 1 }, (_, i) => f(`a${i}.png`, 10))
    const r = checkImages(existing.length, [f('big.png', MAX_IMAGE_BYTES + 1), f('ok.png', 10), f('more.png', 10)])
    expect(r.accepted.map((x) => x.name)).toEqual(['ok.png'])
    expect(r.rejected).toEqual([
      { name: 'big.png', reason: '图片超过 20MB，请压缩后重试。' },
      { name: 'more.png', reason: '最多可添加 12 张图片。' },
    ])
  })

  it('不是图片的文件不收', () => {
    const r = checkImages(0, [f('a.txt', 10, 'text/plain')])
    expect(r.accepted).toEqual([])
    expect(r.rejected[0].reason).toBe('无法识别为图片，请选择其他文件。')
  })
})

describe('scaledSize', () => {
  it('按宽度等比缩小，原图本来就小时不放大', () => {
    expect(scaledSize(1568, 980, 400)).toEqual({ w: 400, h: 250 })
    expect(scaledSize(300, 200, 400)).toEqual({ w: 300, h: 200 })
    expect(scaledSize(4000, 3, 24)).toEqual({ w: 24, h: 1 }) // 再扁也至少 1 像素高
  })
})
