<script setup lang="ts">
// 收藏库页（F21，设计稿：设计稿/收藏库页/基准.webp）：左边按领域、标签筛选，顶部搜索，右边方块卡片。
// 只显示设置里选中的存放文件夹里、各领域文件夹下的笔记。方块和列表两种显示，记住上次选的
import { vPress } from '../components/pressFeedback'
import { provide, computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { CircleAlert, Folder, Hash, Inbox, LayoutGrid, List, Search, X } from '../components/icons'
import { type Config, notesRoot } from '../core/config'
import {
  domainCounts,
  filterNotes,
  tagCounts,
  originalPath,
  type SearchTarget,
  type LibraryNote,
  type LibraryPreview,
} from '../core/library'
import SearchResult from '../components/SearchResult.vue'
import { hasPrimaryModifier } from '../shell/platform'
import { listNotes, readCover, originalVersions } from '../shell/tauri'
import { libraryHidden } from '../components/useCover'
import NoteCard from '../components/NoteCard.vue'
import NoteRow from '../components/NoteRow.vue'

const props = defineProps<{ config: Config; preview?: LibraryPreview; hiddenForNote?: boolean }>()
provide(
  libraryHidden,
  computed(() => !!props.hiddenForNote),
)
const emit = defineEmits<{
  preview: [value: LibraryPreview | undefined]
  goHome: []
  goSettings: []
  open: [path: string, tags: string[], target?: SearchTarget]
}>()

const root = computed(() => notesRoot(props.config))
const notes = shallowRef<LibraryNote[]>([])
const failed = ref<string[]>([])
const loading = ref(true)
const loadError = ref('')
const refreshFailed = ref(false)
const preview = computed(() => (loading.value && props.preview?.root === root.value ? props.preview : undefined))
const hasCounts = computed(() => !loadError.value && (!loading.value || !!preview.value))
let loadRequest = 0
const results = ref<HTMLElement>()

// 列表和笔记共用外层滚动区。记住屏幕上的笔记及其偏移，目录增删后也能回到原处。
function rememberPosition(index?: number) {
  const list = results.value
  const scroller = list?.closest<HTMLElement>('.app-body')
  if (!list || !scroller || (index === undefined && !scroller.scrollTop) || !list.getClientRects().length) return
  const top = scroller.scrollTop
  const edge = scroller.getBoundingClientRect().top
  const entries = list.children
  let first = 0,
    limit = entries.length
  if (index === undefined) {
    while (first < limit) {
      const mid = (first + limit) >> 1
      if (entries[mid].getBoundingClientRect().bottom <= edge) first = mid + 1
      else limit = mid
    }
  }
  const row = entries[index ?? first]
  const offset = row?.getBoundingClientRect().top
  return () => {
    if (!list.isConnected || !list.getClientRects().length) return
    if (row?.isConnected && offset !== undefined) scroller.scrollTop += row.getBoundingClientRect().top - offset
    else scroller.scrollTop = top
  }
}
let restoreOnReturn: ReturnType<typeof rememberPosition>

async function load(quiet = false) {
  const request = ++loadRequest
  const location = root.value
  if (restoreOnReturn) {
    await nextTick()
    if (request !== loadRequest) return
    restoreOnReturn()
    restoreOnReturn = undefined
  }
  quiet = quiet && !loading.value && !loadError.value
  if (!quiet) loading.value = true
  loadError.value = ''
  try {
    const r = await listNotes(location)
    if (request !== loadRequest || location !== root.value) return
    const restore = quiet || preview.value ? rememberPosition() : undefined
    loading.value = false
    notes.value = r.notes
    failed.value = r.failed
    refreshFailed.value = false
    const available = new Set(tagList.value.map((tag) => tag.name))
    const retained = tags.value.filter((tag) => available.has(tag))
    if (retained.length !== tags.value.length) tags.value = retained
    else if (restore) {
      await nextTick()
      if (request === loadRequest) restore()
    }
  } catch {
    if (request === loadRequest) {
      refreshFailed.value = quiet
      if (!quiet) loadError.value = `暂时无法读取收藏库：${location}。`
    }
  } finally {
    if (request === loadRequest) loading.value = false
  }
}
onMounted(load)
watch(root, () => {
  restoreOnReturn = undefined
  notes.value = []
  failed.value = []
  clearFilters()
  query.value = ''
  limit.value = PAGE
  void load()
})

// ---- 筛选 ----
const domain = ref<string | null>(null)
const tags = ref<string[]>([])
const query = ref('')
const searching = computed(() => !!query.value.trim())
const searchInput = ref<HTMLInputElement>()
function focusSearch(e: KeyboardEvent) {
  if (
    props.hiddenForNote ||
    e.defaultPrevented ||
    e.isComposing ||
    !hasPrimaryModifier(e) ||
    e.key.toLowerCase() !== 'f' ||
    !searchInput.value?.getClientRects().length
  )
    return
  e.preventDefault()
  searchInput.value.focus()
  searchInput.value.select()
}
onMounted(() => window.addEventListener('keydown', focusSearch))
onBeforeUnmount(() => window.removeEventListener('keydown', focusSearch))

// 原文只在搜索期间留在内存。按附件路径共享读取，不把原文带入首屏预览。
interface Original {
  text: string
  version: string | null
}
const files = shallowRef(new Map<string, Original>())
const originals = computed(() => {
  const result = new Map<string, string>()
  if (files.value.size)
    for (const n of notes.value) {
      const file = files.value.get(originalPath(n))
      if (file) result.set(n.path, file.text)
    }
  return result
})
const reading = ref(false)
watch([notes, searching, root], async ([entries, enabled, location], previous, cleanup) => {
  const paths = enabled ? [...new Set(entries.map(originalPath).filter(Boolean))] : []
  if (!paths.length || previous[2] !== location) files.value = new Map()
  reading.value = !!paths.length
  if (!reading.value) return
  const request = new AbortController()
  cleanup(() => request.abort())
  const versions = await originalVersions(location, paths).catch(() => [])
  if (request.signal.aborted) return
  const next = new Map<string, Original>()
  const missing: string[] = []
  const byPath = new Map(paths.map((path, i) => [path, versions[i] ?? null]))
  for (const [path, version] of byPath) {
    const file = files.value.get(path)
    if (version && file?.version === version) next.set(path, file)
    else missing.push(path)
  }
  // 已换掉的附件不能再显示旧摘录，未改动的文件无需再次传输和解码。
  if (!missing.length) {
    if (next.size !== files.value.size) files.value = next
    reading.value = false
    return
  }
  if (next.size !== files.value.size) files.value = new Map(next)
  const pending = missing.values()
  async function read() {
    for (const path of pending) {
      if (request.signal.aborted) return
      try {
        const blob = await readCover(location, path)
        if (request.signal.aborted) return
        next.set(path, { text: await blob.text(), version: byPath.get(path) ?? null })
      } catch {
        if (!request.signal.aborted) console.warn('有一份原文附件无法用于搜索。')
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, missing.length) }, read))
  if (request.signal.aborted) return
  const restore = rememberPosition()
  files.value = next
  reading.value = false
  await nextTick()
  if (!request.signal.aborted) restore?.()
})
const domains = computed(
  () =>
    preview.value?.domains ??
    domainCounts(
      notes.value,
      props.config.domains.map((d) => d.name),
    ),
)
/** 标签只列当前领域里出现过的 */
const allTags = computed(() => preview.value?.tags ?? tagCounts(notes.value))
const tagList = computed(() =>
  domain.value === null ? allTags.value : tagCounts(notes.value.filter((n) => n.domain === domain.value)),
)
// 预览只有首批卡片。用户已经开始筛选时，等完整结果，避免误报没有匹配。
const filtered = computed(() => domain.value !== null || tags.value.length > 0 || !!query.value)
const waiting = computed(
  () => (loading.value && (!preview.value || filtered.value)) || (reading.value && !shown.value.length),
)
const showLoading = ref(false)
watch(
  waiting,
  (pending, _, cleanup) => {
    showLoading.value = false
    if (!pending) return
    const timer = window.setTimeout(() => (showLoading.value = true), 150)
    cleanup(() => window.clearTimeout(timer))
  },
  { immediate: true },
)
const allNotes = computed(() => filterNotes(notes.value, { domain: null, tags: [], query: '' }))
const shown = computed(() => {
  if (preview.value) return preview.value.notes
  return filtered.value
    ? filterNotes(notes.value, { domain: domain.value, tags: tags.value, query: query.value }, originals.value)
    : allNotes.value
})

function chooseDomain(d: string | null) {
  domain.value = d
  // 换了领域，那边没有的标签不再算在筛选里
  const left = new Set(tagList.value.map((t) => t.name))
  tags.value = tags.value.filter((t) => left.has(t))
}
/** 搜索框里空着时按退格：先去掉最后一个标签条件，没有标签了再去掉领域 */
function onBackspace() {
  if (query.value) return
  if (tags.value.length) tags.value = tags.value.slice(0, -1)
  else if (domain.value !== null) chooseDomain(null)
}
function clearFilters() {
  domain.value = null
  tags.value = []
}
function toggleTag(t: string) {
  tags.value = tags.value.includes(t) ? tags.value.filter((x) => x !== t) : [...tags.value, t]
}

// ---- 按需加载：一次放 60 张，滚到底再放（方案：超过 200 条时按需加载） ----
const PAGE = 60
const limit = ref(PAGE)
watch([domain, tags, query], () => (limit.value = PAGE))
const sentinel = ref<HTMLElement>()
let observer: IntersectionObserver | undefined
onMounted(() => {
  observer = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) limit.value += PAGE
  })
  watch(sentinel, (el, old) => {
    if (old) observer?.unobserve(old)
    if (el) observer?.observe(el)
  })
})
onBeforeUnmount(() => {
  observer?.disconnect()
  loadRequest++
  if (loading.value) return
  if (!notes.value.length || loadError.value) {
    emit('preview', undefined)
    return
  }
  // 只在离开时留一页，不保留图片、全文或上一次的筛选条件。
  emit('preview', {
    root: root.value,
    notes: allNotes.value.slice(0, PAGE).map((note) => ({
      ...note,
      keywords: [],
      // 复制短摘录，避免截取的字符串继续引用整篇原文。
      body: note.body.length > 2048 ? structuredClone(note.body.slice(0, 2048)) : note.body,
    })),
    total: notes.value.length,
    domains: domains.value,
    tags: allTags.value,
  })
})

// ---- 显示方式：方块 / 列表，记在本机（只是个人习惯，读写不了就用方块） ----
type View = 'grid' | 'list'
const VIEW_KEY = 'library-view'
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}
const view = ref<View>(savedView())
function setView(v: View) {
  view.value = v
  try {
    localStorage.setItem(VIEW_KEY, v)
  } catch {
    // 存不下就只在这次有效
  }
}

/** 点一条笔记：进软件里的笔记页（F22） */
function open(n: LibraryNote, index: number, target?: SearchTarget) {
  const restore = rememberPosition(index)
  const active = document.activeElement
  restoreOnReturn = () => {
    restore?.()
    if (active instanceof HTMLButtonElement && results.value?.contains(active)) active.focus({ preventScroll: true })
  }
  emit(
    'open',
    n.path,
    allTags.value.map((t) => t.name),
    target,
  )
}
defineExpose({ load })
</script>

<template>
  <div class="library">
    <aside class="filters">
      <p class="group-label">领域</p>
      <ul class="domains">
        <li>
          <button v-press class="domain" :aria-pressed="domain === null" @click="chooseDomain(null)">
            <span>全部</span><span v-if="hasCounts" class="count">{{ preview?.total ?? notes.length }}</span>
          </button>
        </li>
        <li v-for="d in domains" :key="d.name">
          <button v-press class="domain" :aria-pressed="domain === d.name" @click="chooseDomain(d.name)">
            <span :title="config.domains.find((item) => item.name === d.name)?.folderIssue">{{ d.name }}</span
            ><span v-if="hasCounts" class="count">{{ d.count }}</span>
          </button>
        </li>
      </ul>
      <template v-if="tagList.length">
        <hr />
        <p class="group-label">标签</p>
        <div class="tags">
          <button
            v-for="t in tagList"
            :key="t.name"
            v-press
            class="tag"
            :title="t.name"
            :aria-pressed="tags.includes(t.name)"
            @click="toggleTag(t.name)"
          >
            {{ t.name }}
          </button>
        </div>
      </template>
    </aside>

    <main class="main">
      <div class="toolbar">
        <label class="search">
          <Search :size="16" aria-hidden="true" />
          <!-- 正在用的筛选条件：领域和标签颜色不同，点 × 取消这个条件 -->
          <span v-if="domain !== null || tags.length" class="filter-chips" aria-label="已选筛选条件">
            <span v-if="domain !== null" class="chip chip-domain">
              <Folder :size="13" aria-hidden="true" />{{ domain }}
              <button v-press type="button" :aria-label="`取消领域筛选：${domain}`" @click.prevent="chooseDomain(null)">
                <X :size="12" aria-hidden="true" />
              </button>
            </span>
            <span v-for="t in tags" :key="t" class="chip chip-tag">
              <Hash :size="12" aria-hidden="true" />{{ t }}
              <button v-press type="button" :aria-label="`取消标签筛选：${t}`" @click.prevent="toggleTag(t)">
                <X :size="12" aria-hidden="true" />
              </button>
            </span>
          </span>
          <input
            ref="searchInput"
            v-model="query"
            :placeholder="domain !== null || tags.length ? '' : '搜索笔记、原文、转写稿等'"
            aria-label="搜索收藏"
            spellcheck="false"
            @keydown.esc="!$event.isComposing && (query = '')"
            @keydown.delete="onBackspace"
          />
          <button
            v-if="(domain !== null ? 1 : 0) + tags.length >= 2"
            v-press
            type="button"
            class="clear-all"
            @click.prevent="clearFilters"
          >
            清除条件
          </button>
          <button v-if="query" v-press class="clear" aria-label="清除搜索" @click="query = ''">
            <X :size="14" aria-hidden="true" />
          </button>
        </label>
        <div class="views" role="radiogroup" aria-label="显示方式">
          <button
            v-press
            class="view"
            role="radio"
            :aria-checked="view === 'list'"
            aria-label="列表显示"
            title="列表显示"
            @click="setView('list')"
          >
            <List :size="16" aria-hidden="true" />
          </button>
          <button
            v-press
            class="view"
            role="radio"
            :aria-checked="view === 'grid'"
            aria-label="卡片显示"
            title="卡片显示"
            @click="setView('grid')"
          >
            <LayoutGrid :size="16" aria-hidden="true" />
          </button>
        </div>
        <span v-if="hasCounts && !waiting" class="total">共 {{ preview?.total ?? shown.length }} 条</span>
      </div>

      <p v-if="refreshFailed && !loading" class="hint" role="status">
        收藏库暂未刷新，当前显示上次的结果。
        <button v-press class="link-quiet" @click="load(true)">重新检查</button>
      </p>
      <template v-if="waiting"><p v-if="showLoading" class="hint">正在加载笔记…</p></template>
      <div v-else-if="loadError" class="empty">
        <CircleAlert :size="40" aria-hidden="true" />
        <p>{{ loadError }}</p>
        <button v-press="'tactile'" class="primary" @click="emit('goSettings')">重新选择收藏库</button>
      </div>
      <div v-else-if="!notes.length && !preview" class="empty">
        <Inbox :size="40" aria-hidden="true" />
        <p>收藏库暂无笔记</p>
        <button v-press="'tactile'" class="primary" @click="emit('goHome')">导入内容</button>
      </div>
      <div v-else-if="!shown.length" class="empty">
        <p v-if="query">没有找到匹配“{{ query }}”的笔记</p>
        <p v-else>当前筛选下没有笔记</p>
        <button v-if="query" v-press class="link-quiet" @click="query = ''">清除搜索</button>
        <button v-if="domain !== null || tags.length" v-press class="link-quiet" @click="clearFilters">清除筛选</button>
      </div>
      <template v-else>
        <div ref="results" :class="view">
          <template v-for="(n, i) in shown.slice(0, limit)" :key="n.path">
            <SearchResult
              v-if="searching"
              :list="view === 'list'"
              :note="n"
              :index="i"
              :root="root"
              :query="query"
              :original="originals.get(n.path)"
              @open="open(n, i, $event)"
            />
            <component
              :is="view === 'list' ? NoteRow : NoteCard"
              v-else
              :note="n"
              :index="i"
              :root="root"
              @open="open(n, i)"
            />
          </template>
        </div>
        <div v-if="limit < shown.length" ref="sentinel" class="sentinel" />
      </template>

      <p v-if="failed.length" class="foot" :title="failed.join('\n')">
        <CircleAlert :size="14" aria-hidden="true" />{{ failed.length }} 个文件读取失败，已跳过。
      </p>
    </main>
  </div>
</template>

<style scoped>
.library {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  gap: var(--sp-7);
  padding: var(--sp-6) var(--sp-6) var(--sp-7);
}

/* ---- 左边筛选：直接放在浅灰底上，不套白卡片 ---- */
.filters {
  position: sticky;
  top: var(--sp-6);
  align-self: start;
  max-height: calc(100vh - var(--titlebar-h) - var(--sp-6) - var(--sp-7));
  overflow-y: auto;
  overscroll-behavior-y: contain;
}
.group-label {
  margin: 0 0 var(--sp-4);
  padding-left: var(--px-sm);
  font-size: var(--fs-lg);
  font-weight: var(--fw-heading);
  color: var(--fg);
}
.domains {
  margin: 0;
  padding: 0;
  list-style: none;
}
.domain {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  padding: 0 var(--px-sm);
  border: 0;
  background: none;
  color: var(--fg);
  text-align: left;
}
.domain:hover:not(:disabled) {
  background: var(--hover);
}
.domain[aria-pressed='true'],
.domain[aria-pressed='true']:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}
.count {
  font-size: var(--fs-sm);
  color: var(--faint);
  font-variant-numeric: tabular-nums;
}
.domain[aria-pressed='true'] .count {
  color: var(--accent);
}
hr {
  margin: var(--sp-5) var(--px-sm);
  border: 0;
  border-top: 1px solid var(--line);
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-2);
  padding-left: var(--px-sm);
}
.tag {
  height: var(--h-sm);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 var(--sp-3);
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--card); /* 浅灰页面上用白底才看得出是一个个胶囊 */
  font-size: var(--fs-sm);
  color: var(--muted);
}
.tag:hover:not(:disabled) {
  background: var(--card);
  color: var(--fg);
}
.tag[aria-pressed='true'],
.tag[aria-pressed='true']:hover:not(:disabled) {
  background: color-mix(in srgb, var(--tag) 14%, transparent);
  color: var(--tag);
}

/* ---- 右边 ---- */
.toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 6ch;
  align-items: center;
  gap: var(--sp-4);
  margin-bottom: var(--sp-5);
}
.search {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  height: var(--h-md);
  padding: var(--sp-1) var(--px-sm);
  border-radius: var(--radius-md);
  background: var(--card);
  color: var(--faint);
  box-shadow: var(--shadow-card);
}
.search:focus-within {
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 4px var(--accent-soft);
}
.filter-chips {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  max-width: 50%;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.filter-chips::-webkit-scrollbar {
  display: none;
}
.filter-chips .chip {
  flex: none;
}
.search input {
  flex: 1;
  min-width: 4em;
  height: 24px;
  border: 0;
  outline: none;
  background: none;
  font: inherit;
  color: var(--fg);
}
.search input::placeholder {
  color: var(--faint);
}
/* 筛选条件：领域是雾靛蓝，标签是青绿，和左边栏选中的颜色一一对应 */
.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 4px 0 var(--sp-3);
  border-radius: var(--radius-pill);
  font-size: var(--fs-sm);
  white-space: nowrap;
}
.chip-domain {
  background: var(--accent-soft);
  color: var(--accent);
}
.chip-tag {
  background: color-mix(in srgb, var(--tag) 14%, transparent);
  color: var(--tag);
}
.chip button {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: inherit;
  opacity: 0.7;
}
.chip button:hover {
  opacity: 1;
  background: color-mix(in srgb, currentColor 14%, transparent);
}
.clear-all {
  flex: none;
  height: 24px;
  padding: 0 var(--sp-3);
  border: 0;
  background: none;
  font-size: var(--fs-sm);
  color: var(--muted);
}
.clear-all:hover {
  color: var(--fg);
}
.clear {
  flex: none;
  display: grid;
  place-items: center;
  width: var(--h-xs);
  height: var(--h-xs);
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: var(--faint);
}
.views {
  display: flex;
  gap: 2px;
}
.view {
  display: grid;
  place-items: center;
  width: var(--h-md);
  padding: 0;
  border: 0;
  background: none;
  color: var(--faint);
}
.view[aria-checked='true'],
.view[aria-checked='true']:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}
.total {
  font-size: var(--fs-sm);
  color: var(--faint);
  white-space: nowrap;
}
.grid {
  display: grid;
  --four-column-width: calc((100% - 3 * var(--sp-5)) / 4);
  grid-template-columns: repeat(auto-fill, minmax(min(170px, var(--four-column-width)), 1fr));
  gap: var(--sp-5);
}
/* 列表：一张白色大卡片，行之间一条很淡的分隔线 */
.list {
  display: flex;
  flex-direction: column;
  padding: var(--sp-2);
  background: var(--card);
  border-radius: var(--panel-radius);
  box-shadow: var(--shadow-card);
}
.list > * + * {
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--line) 60%, transparent);
}
.sentinel {
  height: 1px;
}
.hint {
  color: var(--faint);
  font-size: var(--fs-sm);
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-7) 0;
  color: var(--faint);
}
.empty p {
  margin: 0;
  color: var(--muted);
}
.empty .primary {
  padding: 0 var(--px-md);
}
.link-quiet {
  height: auto;
  padding: 0;
  border: 0;
  background: none;
  font-size: var(--fs-sm);
  color: var(--faint);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.link-quiet:hover:not(:disabled) {
  background: none;
  color: var(--fg);
}
.foot {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  margin: var(--sp-6) 0 0;
  font-size: var(--fs-sm);
  color: var(--faint);
}
.foot svg {
  color: var(--attention);
}
.foot.err {
  color: var(--err);
}
</style>
