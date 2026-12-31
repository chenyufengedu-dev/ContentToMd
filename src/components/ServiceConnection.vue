<script setup lang="ts">
import { computed } from 'vue'
import { SERVICE_LABELS, type ServiceKind } from '../core/config'
import type { useModelServices } from '../pages/useModelServices'
import CopyErrorButton from './CopyErrorButton.vue'
import { Check, LoaderCircle } from './icons'
import { vPress } from './pressFeedback'

const props = defineProps<{
  k: ServiceKind
  editor: ReturnType<typeof useModelServices>
  saving: boolean
  /** 引导页把测试失败的原因固定在滚动区外。 */
  pinned?: boolean
}>()
const row = computed(() => props.editor.state[props.k])
const testLabels = { idle: '测试连接', ok: '连接成功', testing: '测试中…', fail: '重新测试' }
</script>
<template>
  <p v-if="editor.issue(k)" class="err">{{ editor.issue(k) }}</p>
  <div v-show="!pinned || !row.ask" class="row">
    <button
      v-press
      class="soft small connection"
      :class="'is-' + row.test"
      :disabled="saving || row.test === 'testing' || row.gettingId || row.ask || !!editor.issue(k) || !editor.hasKey(k)"
      :aria-label="SERVICE_LABELS[k] + '，' + (row.test === 'ok' ? '连接成功，可重新测试' : testLabels[row.test])"
      @mouseenter="row.retest = row.test === 'ok'"
      @mouseleave="row.retest = false"
      @focus="row.retest = row.test === 'ok'"
      @blur="row.retest = false"
      @click="editor.manualTest(k)"
    >
      <LoaderCircle v-if="row.test === 'testing'" :size="14" class="test-spinner" aria-hidden="true" />
      <Check v-else-if="row.test === 'ok' && !row.retest" :size="14" aria-hidden="true" />
      {{ row.test === 'ok' && row.retest ? '重新测试' : testLabels[row.test] }}
    </button>
    <slot />
    <span v-if="!pinned && row.error" class="err" role="alert">{{ row.error }}</span>
    <CopyErrorButton v-if="!pinned && row.detail" :detail="row.detail" />
    <span v-if="row.info" class="service-info" role="status">{{ row.info }}</span>
    <button v-if="row.listFailed" v-press class="link" @click="editor.load(k)">重试</button>
    <slot name="spend" />
  </div>
  <div v-if="row.ask" class="row test-notice" :class="{ pinned }" @keydown.esc="row.ask = false">
    <span>将发送一段示例语音测试转写和回听，可能产生费用。</span>
    <button v-press class="link" @click="row.ask = false">取消</button>
    <button v-press class="soft small" @click="editor.manualTest(k)">继续测试</button>
  </div>
</template>
<style scoped>
.soft.small {
  border: 0;
  background: var(--hover);
  height: var(--h-xs);
  padding: 0 var(--px-sm);
  font-size: var(--fs-sm);
}
.soft.small:hover:not(:disabled) {
  background: var(--line);
}
.connection {
  min-width: calc(var(--h-md) * 3);
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: var(--sp-1);
}
.connection.is-ok {
  color: var(--ok);
}
.connection.is-fail {
  color: var(--err);
}
.service-info,
.test-notice {
  font-size: var(--fs-sm);
  color: var(--muted);
}
.test-notice:not(.pinned) {
  margin-top: var(--sp-3);
}
@media (prefers-reduced-motion: no-preference) {
  .test-spinner {
    animation: service-spin 1s linear infinite;
  }
}
@keyframes service-spin {
  to {
    transform: rotate(1turn);
  }
}
.row {
  display: flex;
  gap: var(--sp-2);
  align-items: center;
  flex-wrap: wrap;
}
.err {
  color: var(--err);
  font-size: var(--fs-sm);
}
</style>
