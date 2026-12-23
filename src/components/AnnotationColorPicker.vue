<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ color: string; custom: boolean }>()
const emit = defineEmits<{ color: [string]; invalid: [boolean] }>()
const hue = ref(0)
const saturation = ref(0)
const brightness = ref(0)
const hex = ref(props.color)
const invalid = ref(false)

function loadHex(color: string) {
  const rgb = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16) / 255)
  const [r, g, b] = rgb
  const max = Math.max(r, g, b)
  const delta = max - Math.min(r, g, b)
  brightness.value = max
  saturation.value = max ? delta / max : 0
  if (delta) {
    const sector = max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta
    hue.value = (sector * 60 + 360) % 360
  }
}
watch([() => props.color, () => props.custom], ([color]) => {
  if (color === hex.value && !invalid.value) return
  hex.value = color
  loadHex(color)
  setInvalid(false)
})
loadHex(props.color)

function setInvalid(value: boolean) {
  invalid.value = value
  emit('invalid', value)
}

function updateHex(event: Event) {
  hex.value = (event.target as HTMLInputElement).value
  const normalized = '#' + hex.value.trim().replace(/^#/, '').toLowerCase()
  if (!/^#[0-9a-f]{6}$/.test(normalized)) {
    setInvalid(true)
    return
  }
  setInvalid(false)
  loadHex(normalized)
  emit('color', normalized)
}

function publishColor() {
  const rgb = [5, 3, 1].map((offset) => {
    const k = (offset + hue.value / 60) % 6
    const channel = brightness.value * (1 - saturation.value * Math.max(0, Math.min(k, 4 - k, 1)))
    return Math.round(channel * 255)
      .toString(16)
      .padStart(2, '0')
  })
  hex.value = '#' + rgb.join('')
  setInvalid(false)
  emit('color', hex.value)
}

const clamp = (value: number) => Math.min(1, Math.max(0, value))
function moveColor(event: PointerEvent) {
  const surface = event.currentTarget as HTMLElement
  if (event.type === 'pointerdown') {
    if (event.button !== 0) return
    surface.setPointerCapture(event.pointerId)
  } else if (!surface.hasPointerCapture(event.pointerId)) return
  const bounds = surface.getBoundingClientRect()
  saturation.value = clamp((event.clientX - bounds.left) / bounds.width)
  brightness.value = clamp(1 - (event.clientY - bounds.top) / bounds.height)
  publishColor()
}

function adjustColor(event: KeyboardEvent) {
  if (!event.key.startsWith('Arrow')) return
  event.preventDefault()
  const step = event.shiftKey ? 0.1 : 0.02
  if (event.key === 'ArrowLeft') saturation.value = clamp(saturation.value - step)
  if (event.key === 'ArrowRight') saturation.value = clamp(saturation.value + step)
  if (event.key === 'ArrowDown') brightness.value = clamp(brightness.value - step)
  if (event.key === 'ArrowUp') brightness.value = clamp(brightness.value + step)
  publishColor()
}
</script>

<template>
  <div class="color-panel">
    <button
      type="button"
      class="color-field"
      :style="{ '--color-hue': hue }"
      aria-label="颜色深浅，方向键调整"
      @pointerdown="moveColor"
      @pointermove="moveColor"
      @keydown="adjustColor"
    >
      <span
        class="color-indicator"
        :style="{ left: saturation * 100 + '%', top: (1 - brightness) * 100 + '%' }"
        aria-hidden="true"
      />
    </button>
    <input v-model.number="hue" class="hue" type="range" min="0" max="359" aria-label="色相" @input="publishColor" />
    <label class="hex-row">
      <span>颜色代码</span>
      <input
        type="text"
        aria-label="颜色代码"
        :value="hex"
        :aria-invalid="invalid"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        @input="updateHex"
      />
    </label>
    <p v-if="invalid" class="color-error" role="alert">输入六位颜色代码，例如 #5b5bd6。</p>
    <slot />
  </div>
</template>

<style scoped>
.color-panel {
  display: grid;
  gap: var(--sp-2);
  padding: var(--sp-3);
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}
.color-panel .color-field {
  position: relative;
  width: 100%;
  height: calc(var(--h-md) * 3);
  padding: 0;
  overflow: hidden;
  touch-action: none;
  cursor: crosshair;
  border-radius: var(--radius-sm);
  background:
    linear-gradient(to top, black, transparent), linear-gradient(to right, white, hsl(var(--color-hue) 100% 50%));
}
.color-indicator {
  position: absolute;
  width: var(--sp-3);
  height: var(--sp-3);
  transform: translate(-50%, -50%);
  border: 2px solid white;
  border-radius: 50%;
  box-shadow: 0 0 0 1px black;
  pointer-events: none;
}
.color-panel .hue {
  appearance: none;
  height: var(--sp-3);
  margin: 0;
  padding: 0;
  border-radius: var(--radius-sm);
  background: linear-gradient(to right, red, yellow, lime, cyan, blue, magenta, red);
  cursor: pointer;
}
.hue::-webkit-slider-thumb {
  appearance: none;
  width: var(--fs-md);
  height: var(--fs-md);
  border: 2px solid white;
  border-radius: 50%;
  background: var(--fg);
}
.hex-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: var(--sp-2);
}
.hex-row span {
  white-space: nowrap;
}
.hex-row input {
  width: 100%;
  box-sizing: border-box;
  padding: var(--sp-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  font: inherit;
  color: inherit;
  background: var(--card);
}
.color-error {
  color: var(--err);
}
</style>
