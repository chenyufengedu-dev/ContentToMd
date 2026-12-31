<script setup lang="ts">
import { formatDuration, type waveformOutline } from '../core/audio'
import { mediaSize } from '../core/organize'
import { Video, Mic } from './icons'
import AudioWaveform from './AudioWaveform.vue'
defineProps<{
  name?: string
  size?: number | null
  video: boolean
  wave?: ReturnType<typeof waveformOutline>
  seconds?: number
  poster?: string
}>()
</script>
<template>
  <figure class="media-summary">
    <img v-if="poster" :src="poster" alt="视频预览" />
    <AudioWaveform v-else-if="wave" :wave="wave" />
    <slot />
    <figcaption>
      <component :is="video ? Video : Mic" :size="16" />
      <span :title="name">{{ name }}</span>
      <small v-if="seconds && !$slots.default">{{ formatDuration(seconds) }}</small>
      <small v-if="size">{{ mediaSize(size) }}</small>
    </figcaption>
  </figure>
</template>
<style scoped>
.media-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--sp-3);
  padding: var(--sp-3);
  margin: var(--sp-3) 0;
  background: var(--card-muted);
  border-radius: var(--radius-md);
}
.media-summary img {
  width: 100%;
  max-height: calc(4 * var(--h-dialog));
  object-fit: cover;
  border-radius: var(--radius-sm);
}
.media-summary > svg {
  width: 100%;
  aspect-ratio: 6;
  max-height: calc(2.5 * var(--h-dialog));
}
figcaption {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  color: var(--muted);
}
figcaption span {
  flex: 1;
  color: var(--fg);
  font-weight: var(--fw-label);
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
}
small {
  font-size: var(--fs-sm);
}
</style>
