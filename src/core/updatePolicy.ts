import { z } from 'zod'

const version = z.string().regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/)
const thresholds = z.strictObject({ requiredBelow: version.nullable(), recommendedBelow: version.nullable() })

function below(current: string, limit: string) {
  const parts = limit.split('.').map(Number)
  for (const [index, value] of current.split('.').map(Number).entries()) {
    if (value !== parts[index]) return value < parts[index]
  }
  return false
}

export const updatePolicy = z
  .strictObject({ version, windows: thresholds, macos: thresholds })
  .refine((policy) =>
    [policy.windows, policy.macos].every(
      ({ requiredBelow, recommendedBelow }) =>
        (!requiredBelow || !below(policy.version, requiredBelow)) &&
        (!recommendedBelow || !below(policy.version, recommendedBelow)) &&
        (!requiredBelow || !recommendedBelow || !below(recommendedBelow, requiredBelow)),
    ),
  )

export type UpdateLevel = 'normal' | 'recommended' | 'required'

export function updateLevel(raw: unknown, current: string, latest: string, platform: 'windows' | 'macos'): UpdateLevel {
  const parsed = updatePolicy.safeParse(raw)
  if (!parsed.success || parsed.data.version !== latest || !version.safeParse(current).success) return 'normal'
  const { requiredBelow, recommendedBelow } = parsed.data[platform]
  if (requiredBelow && below(current, requiredBelow)) return 'required'
  if (recommendedBelow && below(current, recommendedBelow)) return 'recommended'
  return 'normal'
}

export function shouldPrompt(level: UpdateLevel, postponed: number, now: number) {
  return level === 'required' || (level === 'recommended' && (!postponed || now - postponed >= 86400000))
}
