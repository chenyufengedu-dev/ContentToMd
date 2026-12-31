<script setup lang="ts">
import { computed } from 'vue'
import {
  maskKey,
  SERVICE_LABELS,
  PROVIDERS,
  PROVIDER_MODELS,
  type Provider,
  type ServiceConfig,
  type ServiceKind,
} from '../core/config'
import type { useModelServices } from '../pages/useModelServices'
import { Link2, RefreshCw, X } from './icons'
import { vPress } from './pressFeedback'
import SelectBox from './SelectBox.vue'
import ServiceKeyLink from './ServiceKeyLink.vue'

const props = defineProps<{
  k: ServiceKind
  service: ServiceConfig
  onboarding?: boolean
  editor: ReturnType<typeof useModelServices>
}>()
const providers = computed(() =>
  Object.keys(PROVIDER_MODELS[props.k]).map((key) => {
    // 选项来自服务商预设表。
    const value = key as Provider
    return { value, label: PROVIDERS[value].label }
  }),
)
const row = computed(() => props.editor.state[props.k])
const source = computed(() => props.editor.source(props.k))
const name = computed(() => SERVICE_LABELS[props.k])
const tencent = computed(() => row.value.provider === 'tencent')
const custom = computed(() => row.value.provider === 'custom')
const hint = computed(() => props.editor.capability(props.k))
const modelPlaceholder = computed(() =>
  row.value.loading
    ? '正在获取模型…'
    : !tencent.value && !props.editor.hasKey(props.k)
      ? '填入密钥后自动获取'
      : '选择模型',
)
const fields = computed(() => (tencent.value ? (['model', 'secretId', 'key'] as const) : (['key', 'model'] as const)))
const attrs = { autocomplete: 'off', spellcheck: false, autocorrect: 'off', autocapitalize: 'off' }
const valueOf = (event: Event) => (event.target instanceof HTMLInputElement ? event.target.value : '')
</script>
<template>
  <div class="service-fields" :class="{ 'in-guide': onboarding }">
    <div class="fields" :class="{ paired: custom || tencent }">
      <div class="control">
        <span>服务商</span>
        <SelectBox
          :model-value="row.provider"
          :options="providers"
          :accessible-label="name + '服务商'"
          @update:model-value="editor.changeProvider(k, $event)"
        />
      </div>
      <label v-if="custom" class="control">
        <span>接口地址</span>
        <input
          v-bind="attrs"
          data-field="address"
          placeholder="https://api.example.com/v1"
          :value="service.baseUrl"
          @input="editor.editAddress(k, valueOf($event))"
        />
      </label>
      <template v-for="field in fields" :key="field">
        <div v-if="field === 'model'" class="control model" :aria-busy="row.loading">
          <div class="field-heading">
            <span>{{ row.manual ? '模型名' : k === 'asr' ? '转写模型' : '模型' }}</span>
            <button
              v-if="!tencent && editor.hasKey(k) && !row.listFailed"
              v-press
              class="link"
              :disabled="row.loading || row.test === 'testing'"
              :title="row.manual ? undefined : '重新获取模型列表'"
              :aria-label="row.manual ? undefined : '重新获取模型列表'"
              @click="editor.load(k)"
            >
              <template v-if="row.manual">{{ custom ? '获取模型' : '从列表选择' }}</template>
              <RefreshCw v-else :size="14" />
            </button>
          </div>
          <input
            v-if="row.manual"
            v-bind="attrs"
            :aria-label="name + '模型名'"
            data-field="model"
            :value="service.model"
            placeholder="输入模型名"
            @input="editor.chooseModel(k, valueOf($event))"
          />
          <SelectBox
            v-else
            :model-value="row.loading || (!tencent && !editor.hasKey(k)) ? '' : service.model"
            :disabled="row.loading || (!tencent && !editor.hasKey(k))"
            :placeholder="modelPlaceholder"
            :options="editor.modelOptions(k)"
            :accessible-label="name + '模型'"
            @update:model-value="editor.chooseModel(k, $event)"
          />
        </div>
        <div v-else class="control">
          <div class="field-heading">
            <label :for="'service-' + field + '-' + k">{{
              field === 'secretId' ? 'SecretId' : tencent ? 'SecretKey' : '密钥'
            }}</label>
            <button
              v-if="field === 'secretId'"
              v-press
              class="link"
              :aria-expanded="row.guide"
              @click="row.guide = !row.guide"
            >
              获取指引
            </button>
            <button
              v-else-if="!tencent && (service.keySource || source)"
              v-press
              class="link reuse"
              :title="source ? '复用「' + SERVICE_LABELS[source] + '」的密钥' : '改用单独的密钥'"
              @click="editor.share(k)"
            >
              {{ service.keySource ? '单独填写' : '复用密钥' }}
            </button>
            <ServiceKeyLink v-else-if="!custom && !tencent" :base-url="service.baseUrl" compact />
          </div>
          <div v-if="service.keySource && !custom && !tencent" class="shared-key">
            <Link2 :size="14" />与{{ SERVICE_LABELS[service.keySource] }}共用
          </div>
          <div v-else class="secret">
            <input
              :id="'service-' + field + '-' + k"
              v-bind="attrs"
              :data-field="field"
              type="password"
              :value="field === 'secretId' ? row.idInput : row.keyInput"
              :placeholder="
                field === 'secretId'
                  ? maskKey(row.priorId ?? '') || '输入 SecretId'
                  : maskKey(row.priorKey) || (tencent ? '输入 SecretKey' : '输入服务商密钥')
              "
              @input="editor.editKey(k, valueOf($event), field === 'secretId')"
              @blur="editor.finishKey(k)"
            />
            <button
              v-if="field === 'secretId' ? service.secretId : service.apiKey"
              v-press
              class="clear-secret"
              :aria-label="field === 'secretId' ? '清空 SecretId' : '清空' + name + '密钥'"
              @pointerdown.prevent
              @click="editor.editKey(k, '', field === 'secretId', true)"
            >
              <X :size="14" />
            </button>
          </div>
        </div>
      </template>
    </div>
    <div v-if="tencent && row.guide" class="help">
      在腾讯云开通录音文件识别极速版，再到「访问管理」的「API 密钥管理」创建 SecretId 和 SecretKey。
      <ServiceKeyLink :base-url="service.baseUrl" compact />
    </div>
    <p v-if="hint && !(onboarding && tencent)" class="help" role="status">{{ hint }}</p>
    <template v-if="tencent">
      <p v-if="row.gettingId && !onboarding" class="help" role="status">{{ editor.appIdHint() }}</p>
      <div v-else-if="row.idFailed && !row.gettingId" class="help">
        当前密钥无法自动获取 AppID。<button v-press class="link" @click="editor.run(k, true)">重试</button>
        <div class="manual-id">
          <label for="manual-app-id">AppID</label>
          <input
            id="manual-app-id"
            v-bind="attrs"
            data-field="appId"
            inputmode="numeric"
            maxlength="12"
            placeholder="输入数字编号"
            :value="service.appId"
            @input="editor.inputAppId(valueOf($event))"
          />
          <span>请在腾讯云「账号信息」中复制 AppID，勿填账号 ID（UIN）。</span>
        </div>
      </div>
      <p v-else-if="!onboarding" class="help" role="status">{{ editor.appIdHint() }}</p>
    </template>
  </div>
</template>
<style scoped src="./settingsInput.css"></style>
<style scoped>
.service-fields {
  container-type: inline-size;
}
.service-fields:not(.in-guide) {
  margin-bottom: var(--sp-3);
}
.fields {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.05fr) minmax(0, 1.14fr);
  gap: var(--sp-3) var(--px-md);
}
.fields.paired {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.control {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  font-size: var(--fs-sm);
  color: var(--muted);
}
.field-heading,
.control > span {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: var(--sp-5);
}
.link {
  font-size: inherit;
}
.fields input {
  width: 100%;
  font-size: var(--fs-md);
}
.secret {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}
.secret input {
  --input-end: var(--h-md);
}
.clear-secret {
  position: absolute;
  right: var(--sp-1);
  top: 50%;
  transform: translateY(-50%);
  border: 0;
  width: var(--h-xs);
  height: var(--h-xs);
  padding: 0;
  background: transparent;
  color: var(--muted);
}
.clear-secret:hover:not(:disabled) {
  background: var(--hover);
  color: var(--fg);
}
.shared-key,
.manual-id {
  display: flex;
  gap: var(--sp-2);
  align-items: center;
}
.shared-key {
  background: var(--card-muted);
  color: var(--fg);
  padding-inline: var(--px-md);
  height: var(--h-md);
  border-radius: var(--radius-md);
  font-size: var(--fs-md);
}
.help {
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-sm);
  color: var(--muted);
  line-height: 1.6;
}
.manual-id {
  margin-top: var(--sp-2);
  flex-wrap: wrap;
}
.manual-id input {
  max-width: 100%;
  width: calc(4 * var(--h-md));
}
@container (max-width: 32rem) {
  .fields:not(.paired) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .fields:not(.paired) .model {
    grid-column: 1/-1;
  }
}
@container (max-width: 23rem) {
  .fields,
  .fields.paired,
  .fields:not(.paired) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
