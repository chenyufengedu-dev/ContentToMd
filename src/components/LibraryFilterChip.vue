<script setup lang="ts">
import type { Component } from 'vue'
import { vPress } from './pressFeedback'
import { X } from './icons'

defineProps<{ item: { kind: string; icon: Component; label: string; description: string } }>()
defineEmits<{ remove: [] }>()
</script>

<template>
  <span class="chip" :class="'chip-' + item.kind">
    <component :is="item.icon" :size="13" aria-hidden="true" />
    <span class="label" :title="item.label">{{ item.label }}</span>
    <button
      v-press
      type="button"
      :aria-label="'取消' + item.description + '筛选：' + item.label"
      @click="$emit('remove')"
    >
      <X :size="12" aria-hidden="true" />
    </button>
  </span>
</template>

<style scoped>
/* 筛选条件：领域是雾靛蓝，标签是青绿，和左边栏选中的颜色一一对应 */
.chip {
  display: inline-flex;
  box-sizing: border-box;
  max-width: 100%;
  flex: none;
  background: var(--hover);
  color: var(--fg);
  align-items: center;
  gap: var(--sp-1);
  height: var(--sp-6);
  padding: 0 var(--sp-1) 0 var(--sp-3);
  border-radius: var(--radius-pill);
  font-size: var(--fs-sm);
  white-space: nowrap;
}
.label {
  overflow: hidden;
  text-overflow: ellipsis;
}
.chip-domain {
  background: var(--accent-soft);
  color: var(--accent);
}
.chip-tag {
  background: color-mix(in srgb, var(--tag) 14%, transparent);
  color: var(--tag);
}
.chip button {
  display: grid;
  flex: none;
  place-items: center;
  width: var(--fs-xl);
  height: var(--fs-xl);
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: inherit;
  opacity: 0.8;
}
.chip button:hover:not(:disabled) {
  opacity: 1;
  background: color-mix(in srgb, currentColor 10%, transparent);
}

.chip button:focus-visible {
  outline-offset: 0;
}
</style>
