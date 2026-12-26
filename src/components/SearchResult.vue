<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  cardDate,
  highlightExcerpt,
  previewLines,
  searchHit,
  type LibraryNote,
  type SearchArea,
  type SearchTarget,
} from '../core/library'
import {
  ArrowUpRight,
  FileText,
  Globe,
  Mic,
  ImageIcon,
  User,
  Link2,
  CalendarDays,
  Folder,
  Hash,
  TextInput,
} from './icons'
import { NOTE_TAB as tab } from './tabShape'
import { useCover } from './useCover'
import ExcerptText from './ExcerptText.vue'
const props = defineProps<{
  note: LibraryNote
  root: string
  query: string
  index: number
  list: boolean
  original?: string
}>()
const emit = defineEmits<{ open: [target?: SearchTarget] }>()
const item = ref<HTMLElement>()
const { thumbUrl, blurredUrl } = useCover(
  item,
  () => props.note,
  () => props.root,
)
const hit = computed(() => searchHit(props.note, props.query, props.original))
const icons = {
  正文: FileText,
  摘要: FileText,
  原文: Globe,
  转写稿: Mic,
  图片文字: ImageIcon,
  作者: User,
  来源: Link2,
  平台: Globe,
  收藏日期: CalendarDays,
  领域: Folder,
  标签: Hash,
  关键词: Hash,
  收藏时的想法: TextInput,
  标题: TextInput,
} satisfies Record<SearchArea, unknown>
const location = computed(() => {
  const h = hit.value
  if (!h) return ''
  const area = h.area === '摘要' ? '正文' : h.area
  return h.image ? area + ' · 图 ' + h.image : area
})
const excerpt = computed(() => {
  const h = hit.value
  if (!h) return []
  const text =
    h.area === '标签'
      ? props.note.tags.map((t) => '#' + t).join(' ')
      : h.area === '关键词'
        ? props.note.keywords.join(' ')
        : h.text
  return highlightExcerpt(text, props.query, props.list ? 12 : 7)
})
const excerptLabel = computed(() => excerpt.value.map((p) => p.text).join(''))
const lines = computed(() => previewLines(props.note.body, 5))
function locate() {
  if (hit.value) emit('open', { ...hit.value, query: props.query })
}
</script>

<template>
  <article ref="item" class="result" :class="list ? 'list-mode' : 'grid-mode'" @click="emit('open')">
    <div v-if="!list || thumbUrl" class="visual" aria-hidden="true">
      <template v-if="thumbUrl">
        <img :src="blurredUrl" alt="" />
        <img class="sharp" :src="thumbUrl" alt="" />
      </template>
      <span v-else>{{ lines.join(' ') }}</span>
    </div>
    <div class="num" aria-hidden="true">
      <svg
        v-if="!list"
        class="tab"
        :width="tab.width"
        :height="tab.height"
        :viewBox="'0 0 ' + tab.width + ' ' + tab.height"
      >
        <path :d="tab.d" />
      </svg>
      <span>{{ String(index + 1).padStart(2, '0') }}</span>
    </div>
    <div class="result-body">
      <button class="entry" :title="note.title" @click.stop="emit('open')">
        <ExcerptText :parts="highlightExcerpt(note.title, query)" />
      </button>
      <button
        v-if="hit"
        class="jump"
        :title="'定位到' + location"
        :aria-label="'定位到' + location + '，' + excerptLabel"
        @click.stop="locate"
      >
        <span class="origin"
          ><component :is="icons[hit.area]" :size="14" />{{ location }}<ArrowUpRight class="go" :size="14"
        /></span>
        <span class="quote"><ExcerptText :parts="excerpt" /></span>
      </button>
      <div v-else class="summary-muted">{{ lines.join(' ') }}</div>
      <div class="details">
        <div class="who">
          <span>{{ note.domain }}</span
          ><span v-if="note.created">{{ cardDate(note.created) }}</span>
        </div>
        <div v-if="note.tags.length" class="topic">
          <span v-for="t in note.tags.slice(0, 3)" :key="t">#{{ t }}</span>
        </div>
      </div>
    </div>
  </article>
</template>
<style scoped>
.result {
  box-sizing: border-box;
  display: flex;
  min-width: 0;
  position: relative;
  cursor: pointer;
  isolation: isolate;
}
.visual {
  position: relative;
  overflow: hidden;
  background: var(--card-muted);
}
.visual span {
  display: block;
  filter: blur(var(--sp-1));
  padding: var(--sp-4);
  color: var(--faint);
  font-size: var(--fs-sm);
}
.visual img {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition:
    transform var(--ease),
    opacity var(--ease);
}
.sharp {
  opacity: 0;
}
.result:hover .sharp {
  opacity: 1;
  transform: scale(1.045);
}
.num {
  box-sizing: border-box;
  position: relative;
  color: var(--fg-strong);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  font-family: 'Segoe UI', 'PingFang SC', sans-serif;
}
.num span {
  position: relative;
  z-index: 1;
}
.result-body {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.entry,
.jump {
  background: none;
  border: 0;
  text-align: left;
  border-radius: var(--radius-sm);
  padding: 0;
  height: auto;
}
.entry {
  display: block;
  color: var(--fg-strong);
  font-weight: var(--fw-title);
  font-size: var(--fs-md);
  line-height: 1.55;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: fit-content;
  max-width: 100%;
}
.entry:hover:not(:disabled) {
  color: var(--accent);
  background: none;
}
.jump {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-1);
  font-size: var(--fs-sm);
  color: var(--muted);
  line-height: 1.55;
  position: relative;
}
.jump:hover:not(:disabled),
.jump:focus-visible {
  background: var(--accent-soft);
  color: var(--fg);
}
.jump:hover .origin,
.jump:focus-visible .origin {
  color: var(--accent);
}
.origin {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  color: var(--muted);
  font-size: var(--fs-xs);
  font-weight: var(--fw-label);
  white-space: nowrap;
}
.go {
  opacity: 0;
  transition: opacity var(--ease);
}
.result:hover .go,
.jump:focus-visible .go {
  opacity: 1;
}
.quote,
.summary-muted {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.summary-muted {
  color: var(--muted);
  font-size: var(--fs-sm);
  line-height: 1.65;
}
.details,
.topic,
.who {
  display: flex;
  gap: var(--sp-2);
  white-space: nowrap;
  font-size: var(--fs-xs);
  line-height: 1.5;
  color: var(--faint);
  overflow: hidden;
}
.who {
  flex: none;
  max-width: 100%;
}
.who span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
}
.who span:last-child {
  flex: none;
}
.entry:focus-visible,
.jump:focus-visible {
  outline: calc(var(--sp-1) / 2) solid var(--accent);
  outline-offset: calc(var(--sp-1) / 2);
}
.grid-mode {
  flex-direction: column;
  width: 100%;
  aspect-ratio: 3/4;
  min-height: calc(var(--h-md) * 7);
  border: calc(var(--sp-4) / 4) solid var(--line);
  border-radius: calc(var(--panel-radius) + var(--sp-4) / 4);
  overflow: hidden;
  background: var(--card);
  box-shadow: var(--shadow-card);
  transition: border-color var(--ease);
}
.grid-mode:hover {
  border-color: color-mix(in srgb, var(--accent) 24%, var(--line));
}
.grid-mode .visual {
  position: absolute;
  inset: 0 0 auto;
  height: calc(29% + var(--panel-radius));
}

.grid-mode .num {
  height: 29%;
  flex: none;
  display: flex;
  align-items: flex-end;
  font-size: var(--fs-deco);
  padding: var(--sp-1) var(--sp-4) 0;
  line-height: var(--h-md);
}

.tab {
  position: absolute;
  left: 0;
  bottom: calc(-1 * var(--sp-4));
  fill: var(--card);
}
.grid-mode .result-body {
  min-height: 0;
  border-top-right-radius: var(--panel-radius);
  padding: var(--sp-2) var(--sp-4) var(--sp-4);
  background: var(--card);
}
.grid-mode .jump {
  flex-direction: column;
  padding: var(--sp-1) var(--sp-2);
  margin: var(--sp-2) calc(-1 * var(--sp-2)) var(--sp-2);
}
.grid-mode .origin {
  width: 100%;
}
.grid-mode .go {
  margin-left: auto;
}
.grid-mode .summary-muted {
  margin-top: var(--sp-2);
  -webkit-line-clamp: 3;
}
.grid-mode .details {
  margin-top: auto;
  flex-direction: column;
  gap: var(--sp-1);
}
.list-mode {
  align-items: center;
  gap: var(--sp-4);
  padding: var(--sp-4) var(--sp-5);
  min-height: calc(var(--h-md) * 2 + var(--sp-6));
}
.list-mode .visual {
  width: calc(var(--h-sm) * 2);
  height: calc(var(--h-sm) * 2);
  border-radius: var(--radius-md);
  flex: none;
  order: 3;
}

.list-mode .num {
  font-size: var(--fs-xl);
  width: 1.8em;
  flex: none;
}
.list-mode::before {
  content: '';
  position: absolute;
  inset: calc(var(--sp-1) / 2) 0;
  z-index: -1;
  border-radius: var(--radius-md);
  transition: background var(--ease);
}
.list-mode:hover::before {
  background: var(--hover-soft);
}
.list-mode .result-body {
  gap: var(--sp-1);
}
.list-mode .jump {
  gap: var(--sp-2);
  align-self: flex-start;
  align-items: center;
  padding: var(--sp-1) var(--h-sm) var(--sp-1) var(--sp-2);
  margin: calc(-0.5 * var(--sp-1)) calc(-1 * var(--sp-2));
  max-width: calc(100% + var(--sp-2) * 2);
}
.list-mode .origin {
  border-right: 1px solid var(--line-strong);
  padding-right: var(--sp-2);
}
.list-mode .go {
  position: absolute;
  right: var(--sp-2);
  opacity: 0;
}
.list-mode .jump:hover .go,
.list-mode .jump:focus-visible .go {
  opacity: 1;
}
.list-mode .quote {
  flex: 1;
  min-width: 0;
}
.list-mode .details,
.list-mode .who {
  align-items: center;
  gap: var(--sp-4);
}
.list-mode .who span:first-child {
  background: var(--chip-bg);
  border-radius: var(--radius-pill);
  padding: 0 var(--sp-2);
  line-height: 1.7;
  color: var(--muted);
}
</style>
