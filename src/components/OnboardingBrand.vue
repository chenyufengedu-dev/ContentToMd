<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import art from '../assets/about-art.json'
import BrandMark from './BrandMark.vue'
import { GUIDE_TIMELINE } from './aboutWriting'
import { writingPlayer, LETTER_STROKES } from './writingStage'
const stage = ref<HTMLElement>()
let player: ReturnType<typeof writingPlayer> | undefined
onMounted(() => {
  if (!stage.value) return
  player = writingPlayer(stage.value, 'guide-l', GUIDE_TIMELINE)
  player.play()
})
onBeforeUnmount(() => player?.stop())
</script>
<template>
  <button ref="stage" class="brand-writing" type="button" aria-label="重播品牌书写动画" @click="player?.play(true)">
    <span class="pair">
      <BrandMark class="mark" />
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
              <polygon class="ink" points="" />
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
  width: auto;
  height: 93px;
  overflow: visible;
}
.name {
  width: 252px;
  height: 42px;
  overflow: visible;
}
.name path {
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
</style>
