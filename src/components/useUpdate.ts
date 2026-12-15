import { inject, ref, shallowRef, type InjectionKey, type Ref } from 'vue'
import { appVersion, checkAppUpdate, verifyUpdatePolicy, type DownloadEvent } from '../shell/tauri'
import { isMac, isWindows } from '../shell/platform'
import { updateLevel, type UpdateLevel } from '../core/updatePolicy'

interface Update {
  current: string
  version: string
  notes: string
  level: UpdateLevel
  close?: () => Promise<void>
  download?: (onEvent: (event: DownloadEvent) => void, signal: AbortSignal) => Promise<void>
  install?: () => Promise<void>
}

export const updateKey: InjectionKey<{ update: Ref<Update | null>; open: () => void }> = Symbol('update')
export const useUpdate = () => inject(updateKey, null)

export function createUpdateCheck(downloading: () => boolean) {
  const update = shallowRef<Update | null>(null)
  const visible = ref(false)
  const open = () => {
    if (update.value) visible.value = true
  }

  let checking = false
  async function check() {
    if (checking) return
    checking = true
    try {
      const current = await appVersion()
      if (import.meta.env.DEV && import.meta.env.VITE_UPDATE_PREVIEW === '1') {
        update.value = { current, version: '0.2.1', notes: '这是体验用的更新说明。', level: 'normal' }
        return
      }
      const release = await checkAppUpdate({ timeout: 8000 })
      if (downloading()) {
        await release?.close()
        return
      }
      const previous = update.value
      if (!release) {
        if (!visible.value || previous?.level === 'required') {
          visible.value = false
          update.value = null
          await previous?.close?.()
        }
        return
      }
      let level: UpdateLevel = 'normal'
      const { policyPayload, policySignature } = release.rawJson
      if ((isMac || isWindows) && typeof policyPayload === 'string' && typeof policySignature === 'string') {
        try {
          if (await verifyUpdatePolicy(policyPayload, policySignature)) {
            level = updateLevel(JSON.parse(policyPayload), current, release.version, isMac ? 'macos' : 'windows')
          }
        } catch {
          // 无效策略仅保留普通更新入口。
        }
      }
      if (downloading() || (visible.value && previous?.level !== 'required')) {
        await release.close()
        return
      }
      if (visible.value && level !== 'required') visible.value = false
      update.value = {
        current,
        version: release.version,
        notes: release.body ?? '',
        level,
        close: () => release.close(),
        download: (onEvent, signal) => release.download(onEvent, { signal }),
        install: () => release.install(),
      }
      await previous?.close?.()
    } catch {
      // 更新检查失败不影响启动。
    } finally {
      checking = false
    }
  }
  return { update, visible, open, check }
}
