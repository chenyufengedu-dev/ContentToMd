<script setup lang="ts">
import { computed } from 'vue'
import { keyApplicationUrl } from '../core/config'
import { openLink } from '../shell/tauri'
import { toast } from './useToast'
import { vPress } from './pressFeedback'
import { ChevronRight } from './icons'

const props = defineProps<{ baseUrl: string; compact?: boolean }>()
const url = computed(() => keyApplicationUrl(props.baseUrl))

async function applyLink(url: string) {
  try {
    await openLink(url)
  } catch (error) {
    toast(String(error), { kind: 'error' })
  }
}
</script>

<template>
  <a
    v-if="url"
    v-press
    class="key-link"
    :class="{ compact }"
    :href="url"
    target="_blank"
    rel="noopener noreferrer"
    referrerpolicy="no-referrer"
    @click.prevent="applyLink(url)"
    >去申请<ChevronRight :size="12"
  /></a>
</template>

<style scoped>
.key-link {
  color: var(--accent);
  text-decoration: none;
  border-radius: var(--radius-sm);
  padding: var(--sp-1) var(--sp-2);
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-sm);
}
.key-link:hover {
  background: var(--hover-soft);
}
.key-link.compact {
  font-size: inherit;
  padding: 0 var(--sp-1);
  gap: 0;
}
</style>
