import { computed, reactive, ref, nextTick } from 'vue'
import { OTHER_DOMAIN_ID, addDomain, checkDomainName, collectionSnapshot, notesRoot } from '../../core/config'
import type { NoteDraft } from '../../core/note'
import { topFolder } from '../../core/library'
import { ensureSubfolder, saveConfig } from '../../shell/tauri'
import { toast } from '../../components/useToast'
import type { ConfirmProps } from './types'

export const domainOf = (path: string) => topFolder(path) || '其他'

export function useNoteDomain(
  props: Pick<ConfirmProps, 'job' | 'edit' | 'config'>,
  form: Pick<NoteDraft, 'domainId'>,
  d: NoteDraft,
  rememberEdits: () => void,
  onChange: (config: ConfirmProps['config']) => void,
) {
  // ---- 新增领域（US4）：存进设置，再选上它 ----
  const newDomain = reactive({ open: false, name: '', error: '' })
  const newDomainInput = ref<HTMLInputElement>()
  const suggestedDomain = computed(() => {
    const name = d.suggestedDomain
    return !props.edit &&
      form.domainId === OTHER_DOMAIN_ID &&
      name &&
      name.length >= 2 &&
      name.length <= 6 &&
      !checkDomainName(name, props.config.domains)
      ? name
      : undefined
  })
  async function startNewDomain(name = '') {
    Object.assign(newDomain, { open: true, name, error: '' })
    await nextTick()
    newDomainInput.value?.focus()
  }
  async function confirmNewDomain() {
    const r = addDomain(props.config, newDomain.name)
    if (typeof r === 'string') return (newDomain.error = r)
    try {
      await ensureSubfolder(notesRoot(props.config), r.domain.name)
      await saveConfig(r.config)
    } catch (e) {
      return (newDomain.error = `领域保存失败：${String(e)}`)
    }
    onChange(r.config)
    chooseDomain(r.domain.id, r.config)
    newDomain.open = false
    toast(`已新增领域「${r.domain.name}」。`)
  }

  const collection = ref(props.job.collection ?? collectionSnapshot(props.config))
  const availableDomains = computed(() =>
    props.edit
      ? props.config.domains
      : props.config.domains.filter((d) => !d.folderIssue && !d.missing && !checkDomainName(d.name, [])),
  )
  const selectedDomain = computed(() => availableDomains.value.find((x) => x.id === form.domainId))
  const needsDomain = computed(() => {
    if (props.edit) return false
    const domain = selectedDomain.value
    return (
      !domain ||
      collection.value.root !== notesRoot(props.config) ||
      !collection.value.domains.some((d) => d.id === domain.id && d.name === domain.name)
    )
  })
  function chooseDomain(id: number, config = props.config) {
    form.domainId = id
    collection.value = collectionSnapshot(config)
    rememberEdits()
  }
  const domainName = computed(() => (needsDomain.value ? '请重新选择领域' : (selectedDomain.value?.name ?? '其他')))
  // 改领域后、保存前，定位的仍是磁盘上的原文件。
  const currentFolder = computed(() => props.edit?.path.split('/').slice(0, -1).join(' / ') ?? '')
  // 没换领域就留在原处，包括领域里的子文件夹。
  const saveFolder = computed(() =>
    props.edit && domainName.value === domainOf(props.edit.path) ? currentFolder.value : domainName.value,
  )

  return {
    collection,
    availableDomains,
    needsDomain,
    newDomain,
    newDomainInput,
    confirmNewDomain,
    startNewDomain,
    suggestedDomain,
    chooseDomain,
    domainName,
    saveFolder,
    currentFolder,
  }
}
