<script setup lang="ts">
import art from '../assets/about-art.json'
import { fullHand } from './brandMark'
</script>

<template>
  <svg viewBox="0 0 24 28" aria-hidden="true" fill="currentColor">
    <path data-about="m" :d="fullHand" />
    <path data-about="pen" :d="art.pen" fill-rule="evenodd" />
  </svg>
</template>
