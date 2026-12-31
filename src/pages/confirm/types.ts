import type { Config } from '../../core/config'
import type { NoteMeta, NoteImage, Prompts } from '../../core/note'
import type { Job, PartialNote } from '../../core/pipeline'
import type { NoteRecovery, RecoveryMedia } from '../../core/noteRecovery'
import type { SearchTarget } from '../../core/library'
import type { AttachmentsHome } from '../../shell/tauri'
/** 打开已有笔记修改（F22）：和确认页是同一个界面，保存时改原来的文件，不是新建 */
export interface EditInfo {
  mediaSize?: number | null
  appNote?: boolean
  attachments?: string[]
  /** 打开时的完整文件，保存前用于检查外部修改 */
  originalText: string
  fileId?: string | null
  assetsRevision?: string | null
  /** 笔记相对存放文件夹的路径 */
  path: string
  /** 文件名（不含 .md） */
  stem: string
  /** 原来的属性：类型、整理方式、来源、收藏日期这些界面上不改的，保存时原样写回 */
  meta: NoteMeta
  /** 正文前面的图片，保存时原样写回 */
  images: NoteImage[]
  /** 读不到的图片数，在图片的位置提示“图片文件不存在” */
  missing: number
  /** 笔记引用了附件，但收藏库最外层的附件文件夹不在 */
  attachmentsHome?: AttachmentsHome
}

export interface ConfirmProps {
  config: Config
  prompts?: Prompts
  job: Job
  videoFile?: File
  audioFile?: File
  existingTags: string[]
  edit?: EditInfo
  searchTarget?: SearchTarget
  active?: boolean
  recovery?: NoteRecovery
  recoveryMedia?: RecoveryMedia
  fileBlocked?: boolean
  recoveryPaused?: boolean
}

/** 保存成功页要用的：笔记相对收藏库的路径、没写进去的图片（比如“第 2 张”），以及左边预览框的文字 */
export interface SavedNote {
  path: string
  failedImages: string[]
  partial?: PartialNote
  title: string
  summary: string
  text: string
}
