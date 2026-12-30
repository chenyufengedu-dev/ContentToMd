<script setup lang="ts">
import { READING_SIZES, type Config } from '../core/config'
import { appearanceLabels, sizeLabels } from './appearance'
import { vPress } from './pressFeedback'

const appearance = defineModel<Config['appearance']>('appearance', { required: true })
const readingSize = defineModel<Config['readingSize']>('readingSize', { required: true })
</script>

<template>
  <div class="reading-settings" @click.stop>
    <div role="group" aria-labelledby="appearance-label">
      <h3 id="appearance-label">外观模式</h3>
      <div class="modes">
        <button
          v-for="(label, mode) in appearanceLabels"
          :key="mode"
          v-press
          type="button"
          :data-appearance="mode"
          :aria-pressed="appearance === mode"
          @click="appearance = mode"
        >
          <span class="window" aria-hidden="true">
            <svg
              v-for="tone in mode === 'system' ? ['light', 'dark'] : [mode]"
              :key="tone"
              :class="tone"
              viewBox="0 0 112 70"
            >
              <rect width="112" height="70" fill="var(--surface)" />
              <rect x="36" y="5" width="40" height="7" rx="3.5" fill="currentColor" opacity=".13" />
              <rect x="49" y="6" width="14" height="5" rx="2.5" fill="var(--paper)" />
              <rect x="5" y="17" width="63" height="48" rx="5" fill="var(--paper)" />
              <rect x="72" y="17" width="35" height="48" rx="5" fill="var(--paper)" />
              <path d="M13 26h25" stroke="currentColor" stroke-width="4" stroke-linecap="round" opacity=".82" />
              <path
                d="M13 35h46M13 41h46M13 47h31M79 34h20M79 41h16M79 48h20"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
                opacity=".24"
              />
              <rect x="78" y="24" width="13" height="4" rx="2" fill="var(--accent)" />
            </svg>
          </span>
          {{ label }}
        </button>
      </div>
    </div>
    <div role="group" aria-labelledby="reading-size-label">
      <h3 id="reading-size-label">正文字号</h3>
      <div class="sizes">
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
      <p class="sample">傍晚沿河散步，走到桥头时天刚擦黑。微风吹过水面，远处的灯影轻轻摇晃。</p>
    </div>
  </div>
</template>

<style scoped>
.reading-settings {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, calc(9 * var(--h-md))), 1fr));
  gap: var(--sp-7);
  padding: var(--sp-2) var(--sp-2) var(--sp-5);
  margin-bottom: var(--sp-2);
  border-bottom: 1px solid var(--line);
}
h3 {
  margin: 0 0 var(--sp-4);
  font-size: var(--fs-md);
  font-weight: var(--fw-label);
}
.modes,
.sizes {
  display: flex;
}
button {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
}
.modes {
  gap: var(--sp-4);
}
.modes button {
  height: auto;
  background: transparent;
}
.window {
  display: grid;
  overflow: hidden;
  border-radius: var(--radius-sm);
  margin-bottom: var(--sp-2);
  outline: 1px solid var(--line);
}
.window svg {
  grid-area: 1 / 1;
  width: 100%;
}
.light {
  --surface: var(--light-bg);
  --paper: var(--light-card);
  color: var(--dark-card);
}
.dark {
  --surface: var(--dark-bg);
  --paper: var(--dark-card);
  color: var(--light-card);
}
.light + .dark {
  clip-path: inset(0 0 0 50%);
}
.modes button:hover .window {
  outline-color: var(--line-strong);
}
.modes button[aria-pressed='true'] {
  color: var(--accent);
  font-weight: var(--fw-label);
}
.modes button[aria-pressed='true'] .window {
  outline: 2px solid var(--accent);
}
.sizes {
  padding: var(--nav-padding);
  border-radius: var(--radius-pill);
  background: var(--hover);
}
.sizes button {
  height: var(--h-xs);
  border-radius: var(--radius-pill);
}
.sizes button:hover {
  color: var(--fg-strong);
}
.sizes button[aria-pressed='true'] {
  color: var(--fg-strong);
  background: var(--card);
  box-shadow: var(--shadow-card);
  font-weight: var(--fw-label);
}
.sample {
  margin: var(--sp-4) 0 0;
  font-size: var(--fs-reading);
  line-height: var(--reading-line);
  text-wrap: balance;
  user-select: text;
}
</style>
