<script setup lang="ts">
import type { FileKind } from './fileKind'

withDefaults(defineProps<{ kind: FileKind; size?: number }>(), { size: 20 })
const colors: Record<FileKind, string> = {
  video: '#149881',
  image: '#3081e1',
  md: '#687d9d',
  pdf: '#e54d4c',
  docx: '#426bd4',
  txt: '#71839a',
  audio: '#de9127',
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
    fill="none"
  >
    <path
      fill="currentColor"
      d="M3.69 .55H9.02Q9.55 .55 9.96 .96L13.6 4.56Q14 4.96 14 5.54V13.55Q14 15.45 12.11 15.45H3.89Q2 15.45 2 13.55V2.44Q2 .55 3.69 .55Z"
    />
    <path
      fill="white"
      fill-opacity=".56"
      d="M9.37 .59V3.66Q9.37 5.04 10.75 5.04H13.88Q13.82 4.83 13.6 4.56L9.96 .96Q9.65 .65 9.37 .59Z"
    />
    <g stroke="white" stroke-linejoin="round" stroke-linecap="round">
      <path
        v-if="kind === 'video'"
        fill="white"
        stroke="none"
        d="M6.24 6.98Q6.24 6.23 6.93 6.63L11.17 9.14Q11.86 9.56 11.17 9.97L6.93 12.48Q6.24 12.88 6.24 12.13Z"
      />
      <template v-else-if="kind === 'image'">
        <circle cx="6" cy="7.26" r=".96" fill="white" stroke="none" />
        <path d="M4.27 11.6L6.36 9.64L7.66 10.89L10.04 8.42L11.88 10.45" stroke-width="1.21" />
      </template>
      <path v-else-if="kind === 'md'" d="M5.1 12V6.9L8 10.12L10.9 6.9V12" stroke-width="1.48" />
      <path
        v-else-if="kind === 'pdf'"
        transform="translate(1.24 2.94) scale(.83)"
        d="M8.47 4.36C8.47 1.89 6.09 2.35 6.48 4.53C6.85 6.69 9.29 10.74 11.99 10.85C13.74 10.93 13.9 8.65 11.62 8.56C7.98 8.41 2.67 10.1 2.92 12.11C3.14 13.85 5.23 12.64 6.37 10.56C7.55 8.44 8.47 5.87 8.47 4.36Z"
        stroke-width="1.04"
      />
      <path v-else-if="kind === 'docx'" d="M4.38 6.93L5.99 12L8 7.86L10.01 12L11.62 6.93" stroke-width="1.42" />
      <path v-else-if="kind === 'txt'" d="M4.92 7.17H11.08M4.92 9.57H11.08M4.92 11.97H9.16" stroke-width="1.18" />
      <g v-else-if="kind === 'audio'" transform="translate(1.23 2.13) scale(.85)" fill="white" stroke="none">
        <path d="M6.32 10.1V5.58L11.68 4.38V9.1" fill="none" stroke="white" stroke-width="1.26" />
        <path d="M6.4 5.45 11.68 4.31V6.15L6.4 7.3Z" />
        <circle cx="5.25" cy="10.34" r="1.64" />
        <circle cx="10.65" cy="9.3" r="1.64" />
      </g>
    </g>
  </svg>
</template>

<style scoped>
.file-icon {
  flex: none;
  overflow: visible;
}
</style>
