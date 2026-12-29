<script setup lang="ts">
import { cardDate, type LibraryNote } from '../core/library'
import { Unorganized } from './icons'
defineProps<{ note: LibraryNote }>()
const HINT = '这篇笔记尚未经过 AI 整理'
</script>
<template>
  <span class="note-date">
    {{ cardDate(note.created) }}
    <span v-if="note.mode === '本地收藏'" class="pending" role="img" :title="HINT" :aria-label="HINT">
      <Unorganized :size="14" aria-hidden="true" />
    </span>
  </span>
</template>
<style scoped>
.note-date {
  display: inline-flex;
  align-items: center;
  gap: calc(1.5 * var(--sp-1));
  flex: none;
}
.pending {
  display: inline-flex;
  align-items: center;
  position: relative;
  cursor: help;
  color: color-mix(in srgb, var(--accent) 72%, var(--faint));
}
.pending::after {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--sp-1));
}
.pending:hover {
  color: var(--accent);
}
</style>
