<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import art from '../assets/about-art.json'
import { TIMELINE } from './aboutWriting'
import { createWriting, LETTER_STROKES, reduceMotion } from './writingStage'
const stage = ref<HTMLElement>()
let render: ((t: number) => void) | null = null

let raf = 0
/** 点击品牌可重播，减少动态效果时直接显示完成态。 */
function play() {
  cancelAnimationFrame(raf)
  if (reduceMotion()) {
    render?.(TIMELINE.total)
    return
  }
  const t0 = performance.now()
  const step = (now: number) => {
    const t = Math.min(TIMELINE.total, now - t0)
    render?.(t)
    if (t < TIMELINE.total) raf = requestAnimationFrame(step)
  }
  raf = requestAnimationFrame(step)
}

onMounted(() => {
  if (!stage.value) return
  render = createWriting(stage.value, 'guide-l')
  render(reduceMotion() ? TIMELINE.total : 0)
  play()
})
onBeforeUnmount(() => cancelAnimationFrame(raf))
</script>
<template>
  <button ref="stage" class="brand-writing" type="button" aria-label="重播品牌书写动画" @click="play">
    <span class="pair">
      <svg class="mark" viewBox="150 100 815 1050" aria-hidden="true">
        <defs>
          <mask id="guide-ink" maskUnits="userSpaceOnUse" x="300" y="830" width="700" height="350">
            <polygon data-about="ink-poly" class="ink ink-m" points="" />
            <circle data-about="ink-cap" class="ink" r="0" />
          </mask>
        </defs>
        <g data-about="m" mask="url(#guide-ink)">
          <path v-for="(p, i) in art.m" :key="i" :d="p.d" :transform="`translate(${p.x},${p.y})`" />
        </g>
        <g data-about="pen">
          <path v-for="(p, i) in art.pen" :key="i" :d="p.d" :transform="`translate(${p.x},${p.y})`" />
        </g>
      </svg>
      <svg class="name" viewBox="0 0 17430 2900" aria-hidden="true">
        <defs>
          <mask
            v-for="(L, i) in art.letters"
            :id="`guide-l${i}`"
            :key="i"
            maskUnits="userSpaceOnUse"
            :x="L.box[0] - 150"
            :y="L.box[1] - 150"
            :width="L.box[2] + 300"
            :height="L.box[3] + 300"
          >
            <g v-for="(_, k) in LETTER_STROKES[i]" :key="k" :data-stroke="`${i}-${k}`">
              <polygon class="ink ink-text" points="" />
              <circle class="ink" r="0" />
            </g>
          </mask>
        </defs>
        <g v-for="(L, i) in art.letters" :key="i" :data-letter="i" :mask="`url(#guide-l${i})`">
          <path :d="L.outline" />
        </g>
      </svg>
    </span>
  </button>
</template>
<style scoped>
.brand-writing {
  height: auto;
  padding: var(--sp-2);
  border: 0;
  color: var(--fg);
  background: transparent;
}
.brand-writing:hover:not(:disabled) {
  background: transparent;
}
.pair {
  display: flex;
  align-items: end;
  justify-content: center;
  gap: var(--sp-4);
}
.mark {
  width: 72px;
  height: 93px;
  overflow: visible;
}
.name {
  width: 252px;
  height: 42px;
  overflow: visible;
}
svg path {
  fill: currentColor;
  stroke: currentColor;
  stroke-width: 9;
  stroke-linejoin: round;
}
.ink {
  fill: white;
  stroke: white;
  stroke-width: 10;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ink-m {
  stroke-width: 40;
}
.ink-text {
  stroke-width: 60;
}
</style>
