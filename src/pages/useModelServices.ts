import { computed, onBeforeUnmount, reactive, ref, type ComputedRef } from 'vue'
import {
  checkBaseUrl,
  hasTencentFields,
  isTencent,
  isDefaultAsr,
  providerOf,
  PROVIDER_MODELS,
  SERVICE_KINDS,
  SERVICE_LABELS,
  sameConnection,
  servicePreset,
  TENCENT_ENGINES,
  validAppId,
  type Config,
  type Provider,
  type ServiceConfig,
  type ServiceKind,
} from '../core/config'
import { describeError, isAppError } from '../core/errors'
import { getTencentAppId, listModels, testService } from '../core/services'
import { httpFetch } from '../shell/tauri'

export const DEFAULT_ASR_HINT = '仅生成文字稿，没有时间戳。可拖动进度条回听。'
const TIMING_HINTS = {
  word: '支持逐词时间戳。点击词语回听，播放时逐句跟随。',
  sentence: '支持逐句时间戳。点击句子回听，播放时逐句跟随。',
  text: '本次只返回文字稿，没有时间戳。可拖动进度条回听。',
}
const MANUAL_MODEL = '\0manual'

function initial(k: ServiceKind, s: ServiceConfig) {
  const found = providerOf(s.baseUrl)
  const provider: Provider = Object.hasOwn(PROVIDER_MODELS[k], found) ? found : 'custom'
  return {
    provider,
    manual: provider === 'custom' || !s.model,
    models: [] as string[],
    listFailed: false,
    loading: false,
    info: '',
    keyInput: '',
    idInput: '',
    priorKey: s.apiKey,
    priorId: s.secretId,
    test: 'idle' as 'idle' | 'testing' | 'ok' | 'fail',
    error: '',
    detail: '',
    offline: false,
    ask: false,
    guide: false,
    idFailed: false,
    gettingId: false,
    automatic: false,
    retest: false,
    timing: s.timing,
  }
}

export function useModelServices(
  draft: Config,
  saved: ComputedRef<Config['services']>,
  refreshPrice?: (k: ServiceKind) => void,
) {
  const state = reactive({
    text: initial('text', draft.services.text),
    vision: initial('vision', draft.services.vision),
    asr: initial('asr', draft.services.asr),
  })
  const profiles = new Map<string, ServiceConfig>()
  const requests = new Map<ServiceKind, AbortController>()
  const timers = new Map<ServiceKind, number>()
  const batch = ref('')
  const paused = ref(false)
  const connectionChanged = (k: ServiceKind) => !sameConnection(draft.services[k], saved.value[k])
  const changed = (k: ServiceKind) => connectionChanged(k) || draft.services[k].keySource !== saved.value[k].keySource
  const todo = computed(() =>
    SERVICE_KINDS.filter((k) => draft.services[k].apiKey && connectionChanged(k) && state[k].test !== 'ok'),
  )
  const failed = computed(() => todo.value.find((k) => state[k].test === 'fail'))
  const busy = computed(() =>
    SERVICE_KINDS.some((k) => state[k].test === 'testing' || state[k].gettingId || state[k].ask),
  )
  const problem = computed(() => SERVICE_KINDS.find((k) => changed(k) && issue(k)))
  function issue(k: ServiceKind) {
    const s = draft.services[k],
      v = state[k]
    if (v.provider === 'custom' && (s.baseUrl || s.apiKey)) {
      const reason = checkBaseUrl(s.baseUrl)
      if (reason) return reason
      if (isTencent(s)) return '请从服务商中选择腾讯云。'
    }
    if (v.provider === 'tencent') {
      if (!s.secretId && !s.apiKey) return ''
      if (!s.secretId?.trim() || !s.apiKey.trim()) return '请填写 SecretId 和 SecretKey。'
      if (v.idFailed && !validAppId(s.appId))
        return s.appId ? '请填写数字格式的 AppID。' : v.offline ? '' : '请重试或手动填写 AppID。'
    } else if (hasTencentFields(s)) return '请检查服务商和密钥。'
    if (s.apiKey && !s.model.trim()) return '请填写模型名，或从列表中选择。'
    return ''
  }
  function hasKey(k: ServiceKind) {
    const s = draft.services[k]
    return !!s.apiKey && (!isTencent(s) || !!s.secretId)
  }
  function capability(k: ServiceKind) {
    const s = draft.services[k],
      v = state[k]
    if (!hasKey(k) || v.loading) return ''
    if (k === 'vision' && v.manual) return v.test === 'ok' ? '已通过示例图片测试。' : '测试连接可确认模型能否识别图片。'
    if (k !== 'asr') return ''
    if (v.timing) return TIMING_HINTS[v.timing]
    if ((isTencent(s) && s.model === '16k_zh') || (v.provider === 'openai' && s.model === 'whisper-1'))
      return TIMING_HINTS.word
    if (isDefaultAsr(s)) return DEFAULT_ASR_HINT
    return '时间戳支持情况需根据实际转写结果确认。'
  }
  function source(k: ServiceKind) {
    const p = state[k].provider
    if (p === 'custom' || p === 'tencent') return
    return SERVICE_KINDS.find(
      (other) =>
        other !== k &&
        state[other].provider === p &&
        !draft.services[other].keySource &&
        hasKey(other) &&
        !hasTencentFields(draft.services[other]),
    )
  }
  function cancel(k: ServiceKind) {
    requests.get(k)?.abort()
    requests.delete(k)
    window.clearTimeout(timers.get(k))
    timers.delete(k)
    const v = state[k]
    v.loading = v.ask = v.gettingId = false
    if (v.test === 'testing') v.test = 'idle'
  }
  function invalidate(k: ServiceKind) {
    cancel(k)
    paused.value = false
    const v = state[k]
    v.test = 'idle'
    if (k === 'asr') draft.services.asr.timing = connectionChanged(k) ? undefined : saved.value[k].timing
    v.error = v.detail = v.info = ''
    v.retest = v.offline = v.listFailed = false
    v.timing = draft.services[k].timing
  }
  function reset() {
    profiles.clear()
    for (const k of SERVICE_KINDS) {
      cancel(k)
      state[k] = initial(k, draft.services[k])
    }
    paused.value = false
  }
  function peers(k: ServiceKind, detach: boolean) {
    const s = draft.services[k]
    for (const other of SERVICE_KINDS) {
      const linked = draft.services[other]
      if (linked.keySource !== k) continue
      const sameProvider =
        state[k].provider === state[other].provider && state[k].provider !== 'custom' && state[k].provider !== 'tencent'
      if (detach || !s.apiKey || !sameProvider) delete linked.keySource
      if (!detach && sameProvider) linked.apiKey = s.apiKey
      state[other].priorKey = linked.apiKey
      invalidate(other)
      state[other].models = []
      if (!linked.apiKey) state[other].info = '共用的密钥已移除，请重新填写。'
    }
  }
  function changeProvider(k: ServiceKind, p: Provider) {
    const v = state[k]
    if (v.provider === p) return
    peers(k, true)
    invalidate(k)
    // 复用的密钥只从当前来源读取，隐藏配置不能保留清空前的副本。
    const current = draft.services[k]
    profiles.set(k + ':' + v.provider, current.keySource ? { ...current, apiKey: '' } : current)
    const next = profiles.get(k + ':' + p) ?? { ...servicePreset(k, p), apiKey: '' }
    const parent = next.keySource
    if (parent) {
      const shared = draft.services[parent]
      if (state[parent].provider !== p || !shared.apiKey || shared.keySource) delete next.keySource
      else next.apiKey = shared.apiKey
    }
    draft.services[k] = next
    state[k] = { ...initial(k, next), provider: p }
    refreshPrice?.(k)
    if (hasKey(k) && p !== 'custom' && p !== 'tencent') void load(k)
  }
  function editAddress(k: ServiceKind, value: string) {
    const s = draft.services[k],
      v = state[k]
    if (s.baseUrl === value) return
    // 自定义地址可能指向另一个账号，不能把之前的密钥发到新地址。
    s.baseUrl = value
    v.priorKey = v.keyInput = s.apiKey = ''
    delete s.keySource
    delete s.secretId
    delete s.appId
    v.models = []
    v.manual = true
    invalidate(k)
  }
  function editKey(k: ServiceKind, value: string, id = false, remove = false) {
    const v = state[k],
      s = draft.services[k]
    const old = id ? s.secretId : s.apiKey
    if (id) {
      v.idInput = value
      if (remove) v.priorId = undefined
      s.secretId = value.trim() || v.priorId || undefined
    } else {
      v.keyInput = value
      if (remove) v.priorKey = ''
      s.apiKey = value.trim() || v.priorKey
    }
    if (old === (id ? s.secretId : s.apiKey)) return
    delete s.appId
    v.idFailed = v.automatic = false
    v.models = []
    invalidate(k)
    peers(k, false)
    if (hasKey(k) && v.provider !== 'custom' && v.provider !== 'tencent' && connectionChanged(k)) {
      timers.set(
        k,
        window.setTimeout(() => finishKey(k), 650),
      )
    }
  }
  function finishKey(k: ServiceKind) {
    if (!timers.has(k)) return
    window.clearTimeout(timers.get(k))
    timers.delete(k)
    for (const other of SERVICE_KINDS) if (other === k || draft.services[other].keySource === k) void load(other)
  }
  function share(k: ServiceKind) {
    const v = state[k],
      s = draft.services[k]
    const parent = source(k)
    if (!s.keySource && !parent) return
    peers(k, true)
    if (s.keySource) {
      delete s.keySource
      s.apiKey = v.priorKey
    } else if (parent) {
      v.priorKey = s.apiKey
      s.keySource = parent
      s.apiKey = draft.services[parent].apiKey
    }
    v.keyInput = ''
    v.models = []
    invalidate(k)
    if (hasKey(k)) void load(k)
  }
  function modelOptions(k: ServiceKind) {
    const v = state[k],
      s = draft.services[k]
    if (v.provider === 'tencent') return TENCENT_ENGINES
    const models = [...new Set([s.model, ...v.models].filter(Boolean))]
    return [...models.map((value) => ({ value, label: value })), { value: MANUAL_MODEL, label: '手动输入模型名…' }]
  }
  function chooseModel(k: ServiceKind, value: string) {
    const v = state[k]
    if (value === MANUAL_MODEL) {
      v.manual = true
      v.info = ''
      return
    }
    if (value === draft.services[k].model) return
    draft.services[k].model = value
    invalidate(k)
  }
  async function load(k: ServiceKind) {
    const v = state[k],
      s = draft.services[k]
    if (!hasKey(k) || v.provider === 'tencent' || checkBaseUrl(s.baseUrl) || v.test === 'testing' || batch.value) return
    cancel(k)
    const controller = new AbortController()
    requests.set(k, controller)
    v.loading = true
    v.listFailed = false
    v.info = ''
    try {
      const models = await listModels(k, { ...s }, httpFetch, controller.signal)
      if (controller.signal.aborted) return
      v.models = models
      // 刷新不能悄悄替换已保存或手填的模型。新服务优先选预设，没有时用首个可选项。
      if (
        !s.model ||
        (!v.manual &&
          !models.includes(s.model) &&
          s.model === PROVIDER_MODELS[k][v.provider] &&
          (!saved.value[k].apiKey || saved.value[k].baseUrl !== s.baseUrl))
      ) {
        s.model = models[0]
        invalidate(k)
      }
      v.manual = false
      v.info = '已获取 ' + models.length + ' 个模型。'
    } catch {
      if (controller.signal.aborted) return
      v.manual = v.listFailed = true
      v.info = '未能获取模型列表。可手动填写模型名。'
    } finally {
      if (requests.get(k) === controller) {
        v.loading = false
        requests.delete(k)
      }
    }
  }
  function appIdHint(onboarding = false) {
    const row = state.asr
    if (row.gettingId) return '正在获取 AppID…'
    if (row.idFailed) return ''
    if (!draft.services.asr.appId) return onboarding ? '测试连接时自动获取 AppID。' : '测试连接或保存时自动获取 AppID。'
    return row.automatic ? '已自动获取 AppID。' : '已配置 AppID。'
  }
  function inputAppId(value: string) {
    draft.services.asr.appId = value.trim()
    invalidate('asr')
  }
  async function run(k: ServiceKind, onlyId = false) {
    const v = state[k],
      s = draft.services[k]
    if (v.test === 'testing' || v.gettingId || !hasKey(k) || (!onlyId && issue(k))) return false
    cancel(k)
    const ctrl = new AbortController()
    requests.set(k, ctrl)
    v.test = onlyId ? 'idle' : 'testing'
    v.info = v.detail = v.error = ''
    v.retest = v.offline = v.listFailed = false
    try {
      if (isTencent(s) && (!s.appId || onlyId)) {
        v.gettingId = true
        const appId = await getTencentAppId({ ...s }, httpFetch, ctrl.signal)
        if (ctrl.signal.aborted) return false
        s.appId = appId
        v.gettingId = v.idFailed = false
        v.automatic = true
        if (onlyId) return true
      }
      let timing: ServiceConfig['timing']
      await testService(k, { ...s }, httpFetch, ctrl.signal, (t) => {
        timing = t
      })
      if (ctrl.signal.aborted) return false
      if (timing) v.timing = timing
      v.test = 'ok'
      return true
    } catch (e) {
      if (ctrl.signal.aborted) return false
      v.test = 'fail'
      v.info = ''
      v.offline = isAppError(e, 'network') || isAppError(e, 'timeout') || isAppError(e, 'unavailable')
      if (v.gettingId) {
        v.idFailed = true
        return false
      }
      const failure = describeError(e)
      v.error = failure.message
      v.detail = failure.detail ?? ''
      return false
    } finally {
      if (requests.get(k) === ctrl) {
        v.gettingId = false
        requests.delete(k)
      }
    }
  }
  function manualTest(k: ServiceKind) {
    if (k === 'asr' && !state[k].ask) state[k].ask = true
    else void run(k)
  }
  function cancelBatch() {
    if (!batch.value) return
    batch.value = ''
    paused.value = true
    for (const k of SERVICE_KINDS) cancel(k)
  }
  async function verify(queue: ServiceKind[]) {
    paused.value = false
    for (const [i, k] of queue.entries()) {
      batch.value = '正在验证' + SERVICE_LABELS[k] + '（' + (i + 1) + '/' + queue.length + '）'
      const ok = await run(k)
      if (!ok || !batch.value) {
        batch.value = ''
        return k
      }
    }
    batch.value = ''
  }
  function prepared() {
    // 与草稿的字段次序一致，避免 AppID 和时间能力先后返回时误判仍有修改。
    const asr = { ...draft.services.asr }
    if (connectionChanged('asr')) asr.timing = state.asr.timing
    return JSON.parse(JSON.stringify({ ...draft.services, asr })) as Config['services']
  }
  function commit(services: Config['services']) {
    for (const k of SERVICE_KINDS) {
      const s = draft.services[k],
        v = state[k]
      if (!sameConnection(s, services[k])) continue
      v.priorId = s.secretId
      v.priorKey = s.apiKey
      v.keyInput = v.idInput = ''
      s.timing = services[k].timing
    }
    profiles.clear()
  }
  onBeforeUnmount(() => {
    cancelBatch()
    for (const k of SERVICE_KINDS) cancel(k)
  })
  return {
    state,
    hasKey,
    changed,
    source,
    capability,
    issue,
    problem,
    changeProvider,
    editAddress,
    editKey,
    finishKey,
    share,
    modelOptions,
    chooseModel,
    load,
    appIdHint,
    inputAppId,
    manualTest,
    run,
    batch,
    cancel,
    cancelBatch,
    paused,
    todo,
    failed,
    busy,
    verify,
    reset,
    prepared,
    commit,
  }
}
