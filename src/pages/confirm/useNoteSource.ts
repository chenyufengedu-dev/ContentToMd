import { computed, nextTick, ref, type Ref } from 'vue'
import { parseShareText, type ShareInfo } from '../../core/shareText'
import { hasAuthorList } from '../../core/note'
import { resolveAttachment } from '../../core/library'
import { notesRoot } from '../../core/config'
import { openLink, openNote, writeClipboard } from '../../shell/tauri'
import { toast } from '../../components/useToast'
import type { ConfirmProps } from './types'

/** 来源和待保存的附件随编辑会话保留，切换侧栏或撤销整理时共用同一份状态。 */
export function useNoteSource(
  props: Pick<ConfirmProps, 'edit' | 'job' | 'config'>,
  saving: Ref<boolean>,
  onChange: (url: string) => void,
) {
  const attachmentPicker = ref<HTMLInputElement>()
  const savedAttachments = ref([...(props.edit?.attachments ?? [])])
  const pendingAttachments = ref<File[]>([])
  const attachmentToRemove = ref<{ index: number; pending: boolean } | null>(null)

  function pickAttachments(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    pendingAttachments.value.push(...Array.from(input.files ?? []))
    input.value = ''
  }

  function removeNoteAttachment() {
    const target = attachmentToRemove.value
    if (!target || saving.value) return
    const list = target.pending ? pendingAttachments.value : savedAttachments.value
    list.splice(target.index, 1)
    attachmentToRemove.value = null
  }

  async function openNoteAttachment(path: string) {
    if (!props.edit) return
    try {
      const rel = resolveAttachment(props.edit.path, path)
      if (!rel.startsWith('附件/')) throw new Error('附件路径不合法')
      await openNote(notesRoot(props.config), rel, false)
    } catch {
      toast('无法打开附件。', { kind: 'error' })
    }
  }
  const sourceLink = ref(props.edit?.meta.source ?? props.job.source ?? '')
  const originalCredit = { platform: props.edit?.meta.platform ?? '', author: props.edit?.meta.author ?? '' }
  const sourceCredit = ref(originalCredit)
  const pastedShare = ref<ShareInfo>()
  const sourceEdit = ref<string | null>(null)
  const sourceChanged = computed(
    () => sourceEdit.value !== null && (sourceEdit.value.trim() !== sourceLink.value || !!pastedShare.value),
  )
  const sourceInput = ref<HTMLInputElement>()

  function pasteSource(e: ClipboardEvent) {
    if (!props.edit) return
    const raw = e.clipboardData?.getData('text')?.trim()
    const info = raw && parseShareText(raw)
    if (!info || raw === info.url) return
    e.preventDefault()
    pastedShare.value = info
    sourceEdit.value = info.url
  }
  async function editSourceLink() {
    pastedShare.value = undefined
    sourceEdit.value = sourceLink.value
    await nextTick()
    sourceInput.value?.focus({ preventScroll: true })
    sourceInput.value?.setSelectionRange(0, 0)
    if (sourceInput.value) sourceInput.value.scrollLeft = 0
  }

  function applySourceLink() {
    if (sourceEdit.value === null) return
    if (sourceChanged.value) {
      let url = sourceEdit.value.trim()
      if (props.edit) {
        // 系统菜单可能只触发 input，没有 paste 事件。
        const parsed = parseShareText(url)
        const share = pastedShare.value?.url === url ? pastedShare.value : parsed?.url !== url ? parsed : undefined
        if (share) url = share.url
        const prior = sourceCredit.value
        const linked = !!prior.platform && parseShareText(sourceLink.value)?.platform === prior.platform
        const changed = url !== sourceLink.value
        sourceCredit.value = {
          platform: share?.platform || (changed && linked ? '' : prior.platform),
          author: hasAuthorList(props.edit.meta.extra)
            ? prior.author
            : share?.author || (changed && linked ? '' : prior.author),
        }
      }
      sourceLink.value = url
      if (!props.edit) onChange(sourceLink.value)
    }
    sourceEdit.value = null
    pastedShare.value = undefined
  }

  async function copySourceLink() {
    try {
      await writeClipboard(sourceLink.value)
      toast('来源链接已复制。')
    } catch {
      toast('未能复制来源链接。')
    }
  }
  async function openSourceLink() {
    try {
      await openLink(sourceLink.value)
    } catch {
      toast('无法打开来源链接。')
    }
  }

  return {
    savedAttachments,
    pendingAttachments,
    attachmentToRemove,
    removeNoteAttachment,
    sourceLink,
    originalCredit,
    sourceCredit,
    sourceEdit,
    sourceChanged,
    applySourceLink,
    attachmentPicker,
    pickAttachments,
    openNoteAttachment,
    sourceInput,
    pastedShare,
    pasteSource,
    openSourceLink,
    copySourceLink,
    editSourceLink,
  }
}
