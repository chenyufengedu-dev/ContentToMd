import { z } from 'zod'
import { NoteDraftSchema, MODES, MEDIA_SOURCE } from './note'

const rect = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  w: z.number().positive(),
  h: z.number().positive(),
})
const recoveryAsset = z.object({ path: z.string(), name: z.string(), type: z.string() })
const recoveryFrame = z.object({
  caption: z.string(),
  sourceTime: z.number().nonnegative().optional(),
  width: z.number().positive(),
  height: z.number().positive(),
  crop: rect.nullish(),
  displayWidth: z.number().positive().optional(),
})
const sourceCredit = z.object({ platform: z.string(), author: z.string() }).optional()
const organizationSchema = z.object({
  mode: z.enum(MODES),
  before: NoteDraftSchema,
  sourceLink: z.string(),
  sourceCredit,
  original: z.string(),
  mediaSource: z.enum(MEDIA_SOURCE).optional(),
  imageOnly: z.boolean().optional(),
  applied: z.boolean(),
  previous: z
    .object({
      attachments: z.array(z.string()),
      removed: z.array(z.number().int().nonnegative()),
      pictures: z.array(
        z.object({
          index: z.number().int().nonnegative(),
          width: z.number().positive().optional(),
          crop: rect.nullable(),
        }),
      ),
      name: z.string().nullable(),
      renamed: z.boolean(),
      pendingCount: z.number().int().nonnegative(),
      frameCount: z.number().int().nonnegative(),
    })
    .optional(),
})
export type Organization = z.infer<typeof organizationSchema>
export const NoteRecoverySchema = z.object({
  version: z.literal(1),
  root: z.string(),
  path: z.string(),
  savedAt: z.number(),
  originalText: z.string(),
  fileId: z.string().nullish(),
  draft: NoteDraftSchema,
  organization: organizationSchema.optional(),
  domainName: z.string().optional(),
  sourceLink: z.string().optional(),
  sourceCredit,
  savedAttachments: z.array(z.string()).optional(),
  removedFrames: z.array(z.number().int().nonnegative()).optional(),
  pendingAttachments: z.array(recoveryAsset).optional(),
  inlineImages: z
    .array(z.object({ src: z.string(), asset: recoveryAsset, frame: z.number().int().positive().optional() }))
    .optional(),
  frames: z.array(recoveryFrame.extend({ asset: recoveryAsset })).optional(),
  images: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      source: z.string().optional(),
      savedCrop: rect.nullable(),
      crop: rect.nullable(),
      width: z.number().positive().optional(),
    }),
  ),
})
export type NoteRecovery = z.infer<typeof NoteRecoverySchema>
export type RecoveryAsset = z.infer<typeof recoveryAsset>
export type RecoveryMedia = {
  attachments: File[]
  inlineImages?: { src: string; file: File; frame?: number }[]
  frames: (z.infer<typeof recoveryFrame> & { file: File })[]
}

export const RECOVERY_CLEAR_ERROR = '无法清除恢复副本，请检查磁盘权限后重试。'
