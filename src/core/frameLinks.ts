import { z } from 'zod'
import { frameSeconds, MAX_VIDEO_FRAMES } from './videoFrames'

const LINK = z.object({
  frame: z.number().int().positive().max(MAX_VIDEO_FRAMES),
  seconds: z.number().nonnegative(),
  quote: z.string().trim().min(4).max(100),
  evidence: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[^\r\n]+$/),
})
export type FrameLink = z.infer<typeof LINK>

// 可选的辅助信息，单项坏了也不丢正文或重试整次请求。
export const FRAME_LINKS = z
  .array(z.unknown())
  .catch([])
  .transform((values) =>
    values.slice(0, MAX_VIDEO_FRAMES).flatMap((value) => {
      const parsed = LINK.safeParse(value)
      return parsed.success ? [parsed.data] : []
    }),
  )

function sharesDetail({ quote, evidence }: FrameLink) {
  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const detail = normalize(evidence)
  const words = normalize(quote).match(/[\p{L}\p{N}]+/gu) ?? []
  for (const word of words) {
    for (let i = 0; i + 4 <= word.length; i++) {
      if (detail.includes(word.slice(i, i + 4))) return true
    }
  }
  return words.some((word) => word.length >= 3 && /\d/.test(word) && detail.includes(word))
}

/** 编号只指向本次实际发送的截图。时间只做交叉核对，绝不用模型的秒数定位原片。 */
export function verifiedFrameLinks(links: FrameLink[], times: number[]) {
  return links.filter((link) => {
    const time = times[link.frame - 1]
    return (
      Number.isFinite(time) &&
      time >= 0 &&
      frameSeconds(time) === link.seconds &&
      links.filter((x) => x.frame === link.frame).length === 1 &&
      sharesDetail(link)
    )
  })
}
