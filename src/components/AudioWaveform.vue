<script setup lang="ts">
import { useId } from 'vue'
import type { waveformOutline } from '../core/audio'

defineProps<{
  wave: NonNullable<ReturnType<typeof waveformOutline>>
  played?: string
}>()
const gradient = useId()
</script>

<template>
  <svg aria-hidden="true" :viewBox="wave.box" preserveAspectRatio="none">
    <defs v-if="played">
      <linearGradient :id="gradient">
        <stop :offset="played" stop-color="var(--accent)" />
        <stop :offset="played" stop-color="var(--faint)" />
      </linearGradient>
    </defs>
    <g :fill="played ? 'url(#' + gradient + ')' : 'var(--accent)'">
      <rect y="-18" height="36" width="100%" opacity=".43" />
      <polygon :points="wave.peaks" opacity=".63" />
      <polygon :points="wave.energy" opacity=".95" />
    </g>
  </svg>
</template>
