<script setup lang="ts">
import { READING_SIZES, type Config } from '../core/config'
import { appearanceLabels, sizeLabels } from './appearance'
import { vPress } from './pressFeedback'

const appearance = defineModel<Config['appearance']>('appearance', { required: true })
const readingSize = defineModel<Config['readingSize']>('readingSize', { required: true })
</script>

<template>
  <div class="reading-settings" @click.stop>
    <div class="setting-row" role="group" aria-labelledby="appearance-label">
      <span id="appearance-label">外观模式</span>
      <div class="choices">
        <button
          v-for="(label, mode) in appearanceLabels"
          :key="mode"
          v-press
          type="button"
          :data-appearance="mode"
          :aria-pressed="appearance === mode"
          @click="appearance = mode"
        >
          {{ label }}
        </button>
      </div>
    </div>
    <div class="setting-row" role="group" aria-labelledby="reading-size-label">
      <span id="reading-size-label">正文字号</span>
      <p class="sample">微风吹过水面，远处的灯影轻轻摇晃。</p>
      <div class="choices">
        <button
          v-for="size in READING_SIZES"
          :key="size"
          v-press
          type="button"
          :data-reading-size="size"
          :aria-pressed="size === readingSize"
          @click="readingSize = size"
        >
          {{ sizeLabels[size] }} {{ size }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.reading-settings {
  padding-inline: var(--sp-2);
}
.setting-row {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr) min(50%, calc(10 * var(--h-md)));
  align-items: center;
  column-gap: var(--sp-5);
  min-height: calc(var(--h-md) + var(--sp-2));
}
.choices {
  grid-column: 3;
  display: flex;
  padding: var(--nav-padding);
  border-radius: var(--radius-pill);
  background: var(--hover);
}
.choices button {
  flex: 1;
  min-width: 0;
  height: var(--h-xs);
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--muted);
}
.choices button:hover {
  color: var(--fg-strong);
}
.choices button[aria-pressed='true'] {
  color: var(--fg-strong);
  background: var(--card);
  box-shadow: var(--shadow-card);
  font-weight: var(--fw-label);
}
.sample {
  margin: 0;
  color: var(--muted);
  font-size: var(--fs-reading);
  line-height: var(--reading-line);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: text;
}
</style>
