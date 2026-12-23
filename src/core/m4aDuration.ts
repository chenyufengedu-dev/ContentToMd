/** 目录通常不到 1 MB，超过这个大小就当作文件损坏 */
const MAX_MOOV_BYTES = 64 * 1024 ** 2

type Box = { type: string; start: number; end: number }

/** 读一个盒子的头：4 字节长度 + 4 字节类型；长度写 1 时后面另有 8 字节长度，写 0 表示一直到末尾 */
function readBox(v: DataView, at: number, base: number, end: number): Box | undefined {
  if (at + 8 > v.byteLength) return
  let size = v.getUint32(at)
  let header = 8
  if (size === 1) {
    if (at + 16 > v.byteLength) return
    size = Number(v.getBigUint64(at + 8))
    header = 16
  } else if (size === 0) size = end - base
  if (size < header || base + size > end) return
  const type = String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset + at + 4, 4))
  return { type, start: base + header, end: base + size }
}

function children(v: DataView, parent: { start: number; end: number }): Box[] {
  const boxes: Box[] = []
  for (let at = parent.start; at < parent.end;) {
    const box = readBox(v, at, at, parent.end)
    if (!box) break
    boxes.push(box)
    at = box.end
  }
  return boxes
}

/**
 * m4a 里声音轨道自己标的时长（秒），读不出来时返回 undefined。
 * 不用播放器报的时长：文件带有更长的章节或视频轨道时，它报的是最长那条的。
 */
export async function m4aAudioSeconds(file: Blob): Promise<number | undefined> {
  try {
    for (let at = 0; at < file.size;) {
      const head = new DataView(await file.slice(at, at + 16).arrayBuffer())
      // 没传完的录音里，声音数据会超出文件末尾；目录在它前面时仍能读到
      const box = readBox(head, 0, at, file.size)
      if (!box) return
      if (box.type !== 'moov') {
        at = box.end
        continue
      }
      if (box.end - box.start > MAX_MOOV_BYTES) return
      const v = new DataView(await file.slice(box.start, box.end).arrayBuffer())
      return audioTrackSeconds(v)
    }
  } catch {
    // 文件读不了或内容不合规范：当作不知道时长，由后面的解码步骤报错
  }
}

function audioTrackSeconds(v: DataView): number | undefined {
  const moov = children(v, { start: 0, end: v.byteLength })
  const mvhd = moov.find((b) => b.type === 'mvhd')
  if (!mvhd) return
  const timescale = v.getUint32(mvhd.start + (v.getUint8(mvhd.start) === 1 ? 20 : 12))
  for (const trak of moov.filter((b) => b.type === 'trak')) {
    const parts = children(v, trak)
    const mdia = parts.find((b) => b.type === 'mdia')
    const tkhd = parts.find((b) => b.type === 'tkhd')
    const hdlr = mdia && children(v, mdia).find((b) => b.type === 'hdlr')
    if (!tkhd || !hdlr || v.getUint32(hdlr.start + 8) !== 0x736f756e /* soun */) continue
    const units = v.getUint8(tkhd.start) === 1 ? Number(v.getBigUint64(tkhd.start + 28)) : v.getUint32(tkhd.start + 20)
    const seconds = units / timescale
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
  }
}
