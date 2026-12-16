<script lang="ts">
export type Page = 'home' | 'library' | 'settings'
</script>

<script setup lang="ts">
// 自绘标题栏：软件名、正中间的页面切换（胶囊形分段）、窗口按钮。空白处可以拖动窗口、双击最大化
import { useUpdate } from './useUpdate'
import { vPress } from './pressFeedback'
import { Minus, Square, X } from './icons'
import { minimizeWindow, toggleMaximizeWindow, closeWindow } from '../shell/tauri'
import { toast } from './useToast'
import { isMac } from '../shell/platform'
import art from '../assets/about-art.json'
import BrandMark from './BrandMark.vue'

/** onlySettings：第一次使用、还没配置完时只能停在设置页 */
const props = defineProps<{ page: Page; onlySettings: boolean; hideNavigation?: boolean }>()
const emit = defineEmits<{ navigate: [Page] }>()
const updates = useUpdate()
async function controlWindow(run: () => Promise<void>) {
  try {
    await run()
  } catch {
    toast('窗口操作失败，请重试。', { kind: 'error' })
  }
}
const PAGES: { id: Page; label: string }[] = [
  { id: 'home', label: '新增' },
  { id: 'library', label: '收藏库' },
  { id: 'settings', label: '设置' },
]
</script>

<template>
  <header class="titlebar" :class="{ 'mac-titlebar': isMac }" data-tauri-drag-region>
    <div class="brand" :data-tauri-drag-region="!updates?.update.value ? true : undefined">
      <button
        v-if="updates?.update.value"
        class="update-entry brand-update"
        type="button"
        aria-label="查看新版本"
        @click="updates.open()"
      >
        <BrandMark class="logo" />
        <svg class="brand-name-svg" viewBox="130 34 17280 2780" aria-label="ContentToMd" role="img">
          <path v-for="(letter, i) in art.letters" :key="i" :d="letter.outline" fill="currentColor" />
        </svg>
      </button>
      <template v-else>
        <BrandMark class="logo" />
        <svg
          class="brand-name-svg"
          viewBox="130 34 17280 2780"
          aria-label="ContentToMd"
          role="img"
          data-tauri-drag-region
        >
          <path v-for="(letter, i) in art.letters" :key="i" :d="letter.outline" fill="currentColor" />
        </svg>
      </template>
    </div>
    <nav v-if="!hideNavigation" class="nav" aria-label="页面">
      <!-- 当前页下面的选中底块，切换时滑过去 -->
      <span class="nav-thumb" :style="{ '--i': PAGES.findIndex((x) => x.id === props.page) }" aria-hidden="true" />
      <button
        v-for="x in PAGES"
        :key="x.id"
        v-press
        class="nav-item"
        :class="{ 'has-update': x.id === 'settings' && updates?.update.value }"
        :aria-current="page === x.id ? 'page' : undefined"
        :disabled="onlySettings && x.id !== 'settings'"
        @click="emit('navigate', x.id)"
      >
        {{ x.label }}
      </button>
    </nav>
    <div v-if="!isMac" class="window-controls">
      <button v-press class="win" aria-label="最小化" @click="controlWindow(minimizeWindow)">
        <Minus :size="16" />
      </button>
      <button v-press class="win" aria-label="最大化" @click="controlWindow(toggleMaximizeWindow)">
        <Square :size="13" />
      </button>
      <button v-press class="win close" aria-label="关闭" @click="controlWindow(closeWindow)">
        <X :size="16" data-ai-no-spin />
      </button>
    </div>
  </header>
</template>

<style scoped>
.titlebar {
  position: relative;
  height: var(--titlebar-h);
  display: flex;
  align-items: center;
  padding-left: var(--sp-4);
  user-select: none;
}
.brand {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-md);
  color: var(--fg-strong);
}
.logo {
  height: var(--brand-logo-size);
  pointer-events: none;
  width: auto;
}
.brand-update {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
}
.brand-update > * {
  pointer-events: none;
}
.brand-update.update-entry::after {
  inset: 1px 0 auto auto;
  transform: translateX(100%);
}
.titlebar.mac-titlebar {
  justify-content: flex-end;
  padding-left: 76px;
  padding-right: var(--sp-6);
}
.brand-name-svg {
  height: 16px;
  stroke: currentColor;
  stroke-width: 38;
  stroke-linejoin: round;
  width: auto;
  display: block;
  transform: translateY(1px);
}
.nav {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 2px;
  padding: var(--nav-padding);
  border-radius: var(--radius-pill);
  /* 浅色的悬停底与窗口底色太接近，整条胶囊需要独立可见。 */
  background: var(--line);
}
@media (prefers-color-scheme: dark) {
  .nav {
    background: var(--hover);
  }
}
.nav-thumb {
  position: absolute;
  top: var(--nav-padding);
  left: var(--nav-padding);
  width: 80px;
  height: var(--nav-item-height);
  border-radius: var(--radius-pill);
  background: var(--card);
  box-shadow: var(--shadow-card);
  transform: translateX(calc(var(--i) * (80px + 2px)));
  transition: transform 260ms cubic-bezier(0.2, 0, 0, 1);
}

.nav-item {
  position: relative; /* 文字在选中底块上面 */
  height: var(--nav-item-height);
  width: 80px;
  padding: 0 var(--px-sm);
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--muted);
  font-size: var(--fs-action);
}
.nav-item.has-update::after {
  content: '';
  position: absolute;
  top: var(--sp-1);
  right: var(--sp-2);
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--err);
}
.nav-item:hover:not(:disabled) {
  background: none;
  color: var(--fg-strong);
}
.nav-item[aria-current='page'] {
  color: var(--fg-strong);
  font-weight: var(--fw-label);
}
.window-controls {
  margin-left: auto;
  align-self: flex-start;
  display: flex;
  gap: var(--sp-1);
  padding: var(--sp-1);
}
.win {
  --press-state-color: color-mix(in srgb, var(--fg-strong) 16%, transparent);
  width: var(--window-control-width);
  height: calc(var(--h-md) - var(--sp-1));
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  outline: none;
  background: none;
  color: var(--muted);
  display: grid;
  place-items: center;
  transition: background var(--press-surface-release);
}
.win:hover:not(:disabled) {
  background: var(--line);
}
.win:active:not(:disabled) {
  background: var(--line-strong);
  transition: none;
}
.win:focus-visible {
  outline: calc(var(--sp-1) / 2) solid currentColor;
  outline-offset: calc(-1 * var(--sp-1));
}
.win.close:hover:not(:disabled) {
  background: var(--err);
  color: var(--on-primary);
}
.win.close:active:not(:disabled) {
  background: var(--err-hover);
  color: var(--on-primary);
}
</style>
