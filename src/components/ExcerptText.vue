<script setup lang="ts">
// 收藏库卡片和列表的摘录：平时是开头几句，搜索时是匹配到的那一句，搜索词用默认标注色标出
import type { ExcerptPart } from '../core/library'

defineProps<{ parts: ExcerptPart[] }>()
</script>

<template>
  <template v-for="(part, i) in parts" :key="i"
    ><mark v-if="part.hit">{{ part.text }}</mark
    ><template v-else>{{ part.text }}</template></template
  >
</template>

<style scoped>
mark {
  background: var(--highlight-yellow);
  color: var(--fg);
}
</style>
