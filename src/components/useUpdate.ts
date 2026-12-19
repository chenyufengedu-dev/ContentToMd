import { inject, onBeforeUnmount, ref, shallowRef, type InjectionKey, type Ref } from 'vue'
import { appVersion, checkAppUpdate, verifyUpdatePolicy, type DownloadEvent } from '../shell/tauri'
import { isMac, isWindows } from '../shell/platform'
import { below, updateLevel, type UpdateLevel } from '../core/updatePolicy'

interface Update {
  current: string
  version: string
  notes: string
  level: UpdateLevel
  cached?: boolean
  close?: () => Promise<void>
  download?: (onEvent: (event: DownloadEvent) => void, signal: AbortSignal) => Promise<void>
  install?: () => Promise<void>
}

type CheckResult = 'available' | 'latest' | 'failed'
export const updateKey: InjectionKey<{
  update: Ref<Update | null>
  open: () => void
  check: (automatic?: boolean) => Promise<CheckResult>
}> = Symbol('update')
export const useUpdate = () => inject(updateKey, null)

const CACHE_KEY = 'known-update'
const DAY = 24 * 60 * 60 * 1000
const RETRY = [15000, 60000]

async function levelFor(current: string, version: string, payload: unknown, signature: unknown): Promise<UpdateLevel> {
  if ((isMac || isWindows) && typeof payload === 'string' && typeof signature === 'string') {
    try {
      if (await verifyUpdatePolicy(payload, signature))
        return updateLevel(JSON.parse(payload), current, version, isMac ? 'macos' : 'windows')
    } catch {
      // 无效策略仅保留普通更新入口。
    }
  }
  return 'normal'
}

function remember(value: object | null) {
  try {
    if (value) localStorage.setItem(CACHE_KEY, JSON.stringify(value))
    else localStorage.removeItem(CACHE_KEY)
  } catch {
    // 本地记录不可用时仍可在线检查。
  }
}

export function createUpdateCheck(downloading: () => boolean) {
  const update = shallowRef<Update | null>(null)
  const visible = ref(false)
  const open = () => {
    if (update.value) visible.value = true
  }
  let disposed = false
  let restored = false
  let lastSuccess = 0
  let timer: number | undefined
  let expiry: number | undefined
  let pending: Promise<CheckResult> | undefined

  function expire() {
    if (disposed || update.value?.level !== 'required') return
    if (downloading()) {
      expiry = window.setTimeout(expire, 5000)
      return
    }
    visible.value = false
    update.value = { ...update.value, level: 'normal' }
  }

  // 只保存提示信息和签名策略。安装包必须由本次联网检查重新取得。
  async function restore(current: string) {
    try {
      const data = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null')
      if (!data) return
      const { version, notes, policyPayload, policySignature, checkedAt } = data
      if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) || !below(current, version)) {
        remember(null)
        return
      }
      const age = Date.now() - checkedAt
      let level = await levelFor(current, version, policyPayload, policySignature)
      if (disposed) return
      if (level === 'required') {
        if (!Number.isFinite(checkedAt) || age < 0 || age >= DAY) level = 'normal'
        else expiry = window.setTimeout(expire, DAY - age)
      }
      update.value = { current, version, notes: typeof notes === 'string' ? notes : '', level, cached: true }
    } catch {
      remember(null)
    }
  }

  async function run(attempt: number): Promise<CheckResult> {
    try {
      const current = await appVersion()
      if (import.meta.env.DEV && import.meta.env.VITE_UPDATE_PREVIEW === '1') {
        update.value = { current, version: '0.2.1', notes: '这是体验用的更新说明。', level: 'normal' }
        return 'available'
      }
      if (!restored) {
        restored = true
        await restore(current)
      }
      if (disposed) return 'failed'
      const release = await checkAppUpdate({ timeout: 20000 })
      const previous = update.value
      const level = release
        ? await levelFor(current, release.version, release.rawJson.policyPayload, release.rawJson.policySignature)
        : 'normal'
      if (disposed || downloading()) {
        await release?.close()
        return 'failed'
      }
      window.clearTimeout(expiry)
      lastSuccess = Date.now()
      if (!release) {
        remember(null)
        visible.value = false
        update.value = null
        await previous?.close?.()
        return 'latest'
      }
      const { policyPayload, policySignature } = release.rawJson
      remember({
        version: release.version,
        notes: release.body,
        policyPayload,
        policySignature,
        checkedAt: lastSuccess,
      })
      if (level === 'required') expiry = window.setTimeout(expire, DAY)
      // 保留弹窗正在操作的同版安装包，避免断线恢复时丢掉已下载的内容。
      if (
        visible.value &&
        previous &&
        !previous.cached &&
        previous.version === release.version &&
        previous.level === level
      ) {
        await release.close()
        return 'available'
      }
      if (visible.value && previous?.level === 'required' && level !== 'required') visible.value = false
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
      return 'available'
    } catch {
      if (!disposed && attempt < RETRY.length)
        timer = window.setTimeout(() => void check(false, attempt + 1), RETRY[attempt])
      return 'failed'
    }
  }

  function check(automatic = false, attempt = 0): Promise<CheckResult> {
    if (pending) return pending
    if (disposed || downloading()) return Promise.resolve('failed')
    if (automatic && lastSuccess && Date.now() - lastSuccess < 60000)
      return Promise.resolve(update.value ? 'available' : 'latest')
    window.clearTimeout(timer)
    pending = run(attempt).finally(() => {
      pending = undefined
    })
    return pending
  }
  const online = () => {
    void check()
  }
  window.addEventListener('online', online)
  onBeforeUnmount(() => {
    disposed = true
    window.removeEventListener('online', online)
    window.clearTimeout(timer)
    window.clearTimeout(expiry)
    void update.value?.close?.()
  })
  return { update, visible, open, check }
}
