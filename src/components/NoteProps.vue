<script setup lang="ts">
// 笔记的领域、标签、关键词和收藏时的想法：右栏「属性信息」里竖着排，所有修改都在这里做。
// 对照原文时标题下那一行只是显示（见 ConfirmPage 的 meta-row），不能改
import { vPress } from './pressFeedback'
import { computed, nextTick, ref, useId } from 'vue'
import { Plus, X } from './icons'
import type { Domain } from '../core/config'
import SelectBox from './SelectBox.vue'
import InfoTip from './InfoTip.vue'

const props = defineProps<{
  domains: Domain[]
  existingTags: string[]
  domainFallback?: boolean
  suggestedDomain?: string
  preservedLabels?: ('tags' | 'keywords')[]
}>()
const domainId = defineModel<number>('domainId', { required: true })
const emit = defineEmits<{ newDomain: [name?: string] }>()
const tags = defineModel<string[]>('tags', { required: true })
const keywords = defineModel<string[]>('keywords', { required: true })

const collectionThought = defineModel<string>('collectionThought', { default: '' })
const thoughtId = useId()
const thoughtInput = ref<HTMLTextAreaElement>()
function clearThought() {
  collectionThought.value = ''
  thoughtInput.value?.focus({ preventScroll: true })
}

const known = computed(() => new Set(props.existingTags))
// 下拉最后一项“新增领域…”不是真的领域：选它时不改领域，交给确认页弹框新建（US4）
const NEW_DOMAIN = -1
const domainOptions = computed(() => [
  ...props.domains.filter((d) => !d.missing || d.id === domainId.value).map((d) => ({ value: d.id, label: d.name })),
  { value: NEW_DOMAIN, label: '新增领域…' },
])
const domainChoice = computed({
  get: () => domainId.value,
  set: (v: number) => (v === NEW_DOMAIN ? emit('newDomain') : (domainId.value = v)),
})

type Field = 'tags' | 'keywords'
const adding = ref<Field | null>(null)
const draft = ref('')
// 标签、关键词各用各的输入框引用：共用一个时，关掉的那个卸载会把引用清空，新开的输入框拿不到光标
const tagInput = ref<HTMLInputElement | null>(null)
const keywordInput = ref<HTMLInputElement | null>(null)
const inputEl = computed(() => (adding.value === 'tags' ? tagInput.value : keywordInput.value))
/** 输入框刚出现时和「添加」按钮一样宽，待在按钮原来的位置；打字时跟着内容变宽，放不下才换行 */
const addWidth = ref(0)
let measureCtx: CanvasRenderingContext2D | null = null
/** 按输入框的字体量一段文字有多宽（含左右内边距和边框） */
function textWidth(el: HTMLInputElement, text: string) {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  if (!measureCtx) return 0
  const style = getComputedStyle(el)
  measureCtx.font = style.font
  return Math.ceil(
    measureCtx.measureText(text).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2,
  )
}
const inputWidth = computed(() =>
  draft.value && inputEl.value ? Math.max(addWidth.value, textWidth(inputEl.value, draft.value)) : addWidth.value,
)

/**
 * 按下鼠标就开始（不等松开）：另一栏正在输入时先把它存下，排版随之变化也不会让这次点击落空。
 * 键盘的回车、空格走 click，同一次操作两个都触发时第二次不重复处理
 */
async function startAdding(f: Field, event: Event) {
  if (adding.value === f) return
  if (adding.value) commit()
  addWidth.value = (event.currentTarget as HTMLElement).offsetWidth
  adding.value = f
  draft.value = ''
  await nextTick()
  inputEl.value?.focus({ preventScroll: true })
}

/** 输入框只收自己那一栏：切到另一栏时，旧输入框卸载可能再触发一次失去焦点，不能把新开的那栏关掉 */
const commitField = (f: Field) => adding.value === f && commit()
async function cancelField(f: Field, event: KeyboardEvent) {
  if (event.isComposing || adding.value !== f) return
  event.preventDefault()
  const slot = inputEl.value?.parentElement
  adding.value = null
  await nextTick()
  if (!adding.value) slot?.querySelector('button')?.focus({ preventScroll: true })
}
function onEnter(f: Field, event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  commitField(f)
}

/** 一次可以输入多个，用逗号或顿号分开；去空白、去重；没新增内容时不触发外部更新 */
function commit() {
  const field = adding.value
  if (!field) return
  adding.value = null
  const list = field === 'tags' ? tags.value : keywords.value
  const added = draft.value
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter((x, i, all) => x && !list.includes(x) && all.indexOf(x) === i)
  draft.value = ''
  if (!added.length) return
  if (field === 'tags') tags.value = [...list, ...added]
  else keywords.value = [...list, ...added]
}

/** 删除时被删的那个先脱离排版淡出，留在原位，其余的同时滑过去补位（FLIP） */
function holdPlace(el: Element) {
  const node = el as HTMLElement
  node.style.left = `${node.offsetLeft}px`
  node.style.top = `${node.offsetTop}px`
  node.style.width = `${node.offsetWidth}px`
}

const removeTag = (t: string) => (tags.value = tags.value.filter((x) => x !== t))
const removeKeyword = (k: string) => (keywords.value = keywords.value.filter((x) => x !== k))

const TIPS = {
  domain: '决定笔记存入哪个领域文件夹。',
  tags: '在收藏库点击标签可筛选笔记，角标表示新标签。',
  keywords: '在收藏库搜索这些词，即使正文中没有，也能找到这篇笔记。',
}
</script>

<template>
  <div class="props">
    <div class="field">
      <div class="field-head">
        <span class="label">领域</span>
        <InfoTip :text="TIPS.domain" />
      </div>
      <SelectBox v-model="domainChoice" class="domain" :options="domainOptions" accessible-label="领域" size="md" />
      <p v-if="domainFallback" class="warn">已归入“其他”，可重新选择领域。</p>
      <p v-if="suggestedDomain" class="domain-suggestion">
        建议新建：{{ suggestedDomain }}
        <button v-press class="link" @click="emit('newDomain', suggestedDomain)">新建</button>
      </p>
    </div>

    <div class="field">
      <div class="field-head">
        <span class="label">标签</span>
        <span class="purpose">用于筛选</span>
        <InfoTip :text="TIPS.tags" />
      </div>
      <p v-if="preservedLabels?.includes('tags')" class="warn">按原文件保留，可在外部编辑器修改。</p>
      <TransitionGroup v-else tag="div" name="chip" class="chips" @before-leave="holdPlace">
        <span v-for="t in tags" :key="t" class="chip" data-note-field="标签">
          {{ t }}
          <button v-press="'icon'" class="chip-x hit-area" :aria-label="`删除标签 ${t}`" @click="removeTag(t)">
            <X :size="13" />
          </button>
          <span v-if="!known.has(t)" class="new-dot" title="新标签，保存笔记后生效。" />
        </span>
        <span key="adder" class="chip-adder">
          <input
            v-if="adding === 'tags'"
            ref="tagInput"
            v-model="draft"
            class="chip-input"
            :style="{ width: `${inputWidth}px` }"
            aria-label="新标签"
            placeholder="回车添加"
            @keydown.enter="onEnter('tags', $event)"
            @blur="commitField('tags')"
            @keydown.esc="cancelField('tags', $event)"
          />
          <button
            v-else
            type="button"
            class="chip-add"
            aria-label="添加标签"
            @mousedown.left.prevent="startAdding('tags', $event)"
            @click="startAdding('tags', $event)"
          >
            <Plus :size="14" /><span>添加标签</span>
          </button>
        </span>
      </TransitionGroup>
    </div>

    <div class="field">
      <div class="field-head">
        <span class="label">关键词</span>
        <span class="purpose">用于搜索</span>
        <InfoTip :text="TIPS.keywords" />
      </div>
      <p v-if="preservedLabels?.includes('keywords')" class="warn">按原文件保留，可在外部编辑器修改。</p>
      <TransitionGroup v-else tag="div" name="chip" class="chips" @before-leave="holdPlace">
        <span v-for="k in keywords" :key="k" class="chip" data-note-field="关键词">
          {{ k }}
          <button v-press="'icon'" class="chip-x hit-area" :aria-label="`删除关键词 ${k}`" @click="removeKeyword(k)">
            <X :size="13" />
          </button>
        </span>
        <span key="adder" class="chip-adder">
          <input
            v-if="adding === 'keywords'"
            ref="keywordInput"
            v-model="draft"
            class="chip-input"
            :style="{ width: `${inputWidth}px` }"
            aria-label="新关键词"
            placeholder="回车添加"
            @keydown.enter="onEnter('keywords', $event)"
            @blur="commitField('keywords')"
            @keydown.esc="cancelField('keywords', $event)"
          />
          <button
            v-else
            type="button"
            class="chip-add"
            aria-label="添加关键词"
            @mousedown.left.prevent="startAdding('keywords', $event)"
            @click="startAdding('keywords', $event)"
          >
            <Plus :size="14" /><span>添加关键词</span>
          </button>
        </span>
      </TransitionGroup>
    </div>

    <div class="field">
      <div class="field-head thought-head">
        <label class="label" :for="thoughtId">收藏时的想法</label>
        <span class="purpose">选填</span>
        <button
          v-if="collectionThought"
          type="button"
          class="clear-thought"
          aria-label="清空想法"
          @pointerdown.prevent
          @click="clearThought"
        >
          清空
        </button>
      </div>
      <textarea
        :id="thoughtId"
        ref="thoughtInput"
        v-model="collectionThought"
        class="thought"
        data-note-field="收藏时的想法"
        rows="2"
        placeholder="哪一点让你想把它存下来？"
      />
    </div>
  </div>
</template>

<style scoped>
.domain-suggestion {
  margin: var(--sp-2) 0 0;
  color: var(--muted);
  font-size: var(--fs-sm);
}
.label {
  color: var(--fg-strong);
  font-weight: var(--fw-label);
}
.chips {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
}
/* 增删标签：被删的淡出缩小，其余的滑到新位置；新加的淡入。时长曲线同全站 --ease */
.chip-move {
  transition: transform var(--ease);
}
.chip.chip-enter-active,
.chip.chip-leave-active {
  transition:
    opacity var(--ease),
    transform var(--ease);
}
.chip.chip-enter-from,
.chip.chip-leave-to {
  opacity: 0;
  transform: scale(0.85);
}
.chip.chip-leave-active {
  position: absolute;
  pointer-events: none;
}
/* 「添加」按钮和输入框共占一个稳定槽位，互换时不触发 TransitionGroup 的离场/入场与重排 */
.chip-adder {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
}
@media (prefers-reduced-motion: reduce) {
  .chip-move,
  .chip.chip-enter-active,
  .chip.chip-leave-active {
    transition: none;
  }
}
.chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  border-radius: var(--radius-chip);
  background: var(--chip-bg);
  border: 1px solid var(--chip-border);
  color: var(--fg);
}
.chip-x {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--faint);
  display: grid;
  place-items: center;
}
.chip-x:hover:not(:disabled) {
  background: var(--hover);
  color: var(--fg-strong);
}
.new-dot {
  /* 新标签：右上角一个小红点 */
  position: absolute;
  top: -3px;
  right: -3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--new);
  box-shadow: 0 0 0 2px var(--card);
}
.chip-input {
  box-sizing: border-box;
  padding: 0 var(--px-sm);
  border: 1px solid var(--accent);
  border-radius: var(--radius-chip);
  box-shadow: 0 0 0 3px var(--accent-soft);
  background: var(--card);
  color: var(--fg);
  font: inherit;
  outline: none;
}

.field + .field {
  margin-top: var(--sp-5);
}
.field-head {
  display: flex;
  align-items: center;
  gap: var(--field-gap, var(--sp-1));
  margin-bottom: var(--sp-2);
  font-size: var(--fs-md);
}
.purpose {
  color: var(--faint);
  font-size: var(--fs-sm);
}
.chip {
  height: var(--h-sm);
  padding: 0 calc(var(--px-sm) / 2) 0 var(--px-sm);
  font-size: var(--fs-sm);
}
.chip-input {
  box-sizing: border-box;
  max-width: 100%;
  height: var(--h-sm);
  font-size: var(--fs-sm);
}
.warn {
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-sm);
  color: var(--warn);
}
.thought-head {
  min-height: var(--sp-5);
  --field-gap: calc(var(--sp-4) / 2);
}
.clear-thought {
  margin-left: auto;
  height: var(--sp-5);
  padding: 0 var(--sp-1);
  color: var(--muted);
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  font-size: var(--fs-sm);
}
.clear-thought:hover:not(:disabled) {
  color: var(--accent);
  background: var(--accent-soft);
}
/* 上下的留白固定在滚动区外，滚动到中间也只露出两行。 */
.thought {
  --line-height: calc(var(--sp-5) + var(--sp-1) / 2);
  --match-color: color-mix(in srgb, var(--highlight-yellow) 64%, var(--attention) 36%);
  display: block;
  box-sizing: border-box;
  width: 100%;
  height: calc(2 * var(--line-height) + var(--sp-5));
  margin: 0;
  padding: 0 var(--px-sm);
  border-style: solid;
  border-color: var(--card-muted);
  border-width: calc(var(--sp-5) / 2) 1px;
  border-radius: var(--radius-md);
  color: var(--fg);
  font: inherit;
  line-height: var(--line-height);
  resize: none;
  overflow: hidden auto;
  overflow-wrap: anywhere;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
  outline: none;
}
.thought:not(:focus) {
  background: var(--find-mark, none) var(--card-muted);
}
.thought::placeholder {
  color: var(--faint);
}
.thought:hover:not(:focus) {
  box-shadow: 0 0 0 1px var(--line);
}
.thought:focus {
  background: var(--card-muted);
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 var(--sp-1) var(--accent-soft);
}
.thought::selection {
  background: var(--match-color);
  color: var(--fg-strong);
}
</style>
