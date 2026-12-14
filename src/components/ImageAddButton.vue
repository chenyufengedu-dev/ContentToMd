<script setup lang="ts">
import { Plus } from './icons'
import { vPress } from './pressFeedback'

defineProps<{ dragging: boolean }>()
</script>

<template>
  <button
    v-press="'ripple'"
    class="pick"
    :class="{ dragging }"
    type="button"
    aria-label="继续添加图片"
    title="继续添加图片"
  >
    <Plus :size="20" aria-hidden="true" />
  </button>
</template>

<style scoped>
.pick {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  color: var(--muted);
}
.pick:hover:enabled,
.pick.dragging {
  color: var(--fg);
  background: var(--hover);
}
</style>
