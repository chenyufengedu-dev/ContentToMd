<script setup lang="ts">
import type { FileKind } from './fileKind'

withDefaults(defineProps<{ kind: FileKind; size?: number }>(), { size: 20 })
const colors: Record<FileKind, string> = {
  video: '#16aa8f',
  image: '#2884fc',
  md: '#74849f',
  pdf: '#ee514f',
  docx: '#416ed2',
  txt: '#6c7e94',
  audio: '#e48c26',
}
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 16 16"
    class="file-icon"
    :style="{ color: colors[kind] }"
    aria-hidden="true"
  >
    <rect x=".6" y=".6" width="14.8" height="14.8" rx="4" fill="currentColor" opacity=".16" />
    <g
      stroke="currentColor"
      stroke-linejoin="round"
      stroke-linecap="round"
      stroke-width="1.55"
      :fill="kind === 'image' || kind === 'video' ? 'currentColor' : 'none'"
    >
      <path v-if="kind === 'video'" d="M6 4.3L12 8L6 11.7Z" />
      <template v-else-if="kind === 'image'">
        <circle cx="5.8" cy="5.6" r="1.3" />
        <path d="M2.8 11.5L6.5 8L8.6 10L11.2 7.1L13.6 11.5Z" />
      </template>
      <path v-else-if="kind === 'md'" d="M3.7 11V5L8 9.5L12.3 5V11" />
      <path
        v-else-if="kind === 'pdf'"
        d="M4 12C8 8 8.8 3.7 7.5 3.7C6.2 3.7 7.5 8.7 11.8 10C13.6 10.6 12.8 7.3 4 11Z"
        stroke-width="1.15"
      />
      <path v-else-if="kind === 'docx'" d="M3.4 4.8L5.2 11.3L8 5.8L10.8 11.3L12.6 4.8" />
      <path v-else-if="kind === 'txt'" d="M4 5H12M4 8H12M4 11H9" />
      <template v-else-if="kind === 'audio'">
        <path d="M5 10V5L11 4V9" />
        <circle cx="4.25" cy="10.5" r="1.05" />
        <circle cx="10.25" cy="9.5" r="1.05" />
      </template>
    </g>
  </svg>
</template>

<style scoped>
.file-icon {
  flex: none;
  overflow: visible;
}
</style>
