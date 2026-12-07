<script setup lang="ts">
// 正文编辑栏：固定在正文上方的一排浅灰图标，没有底色和边框，平时几乎不被注意。
// 按钮用 mousedown.prevent，点按钮时正文不会失去焦点
import { vPress } from './pressFeedback'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { Editor } from '@tiptap/vue-3'
import { Undo2, Redo2, Bold, Highlighter, ListBullet, ListOrdered, Quote, Image } from './icons'
import { HIGHLIGHT_ARIA_KEY, HIGHLIGHT_KEY } from '../editor/highlight'
import { isMac, shortcutLabel } from '../shell/platform'

const props = defineProps<{ editor: Editor; canInsertImage?: boolean }>()
const emit = defineEmits<{ insertImage: [] }>()

// 编辑器的状态变化 Vue 看不到，每次变化时拨一下计数，按钮的“选中”状态才会跟着刷新
const tick = ref(0)
const bump = () => tick.value++
onMounted(() => props.editor.on('transaction', bump))
onBeforeUnmount(() => props.editor.off('transaction', bump))
const active = (name: string, attrs?: Record<string, unknown>) => tick.value >= 0 && props.editor.isActive(name, attrs)
const canUndo = () => tick.value >= 0 && props.editor.can().undo()
const canRedo = () => tick.value >= 0 && props.editor.can().redo()
const hasSelection = () => tick.value >= 0 && !props.editor.state.selection.empty

const isHeading = () => active('heading', { level: 3 })
const setText = () => props.editor.chain().focus().setParagraph().run()
const setHeading = () => props.editor.chain().focus().setHeading({ level: 3 }).run()
</script>

<template>
  <div class="toolbar" role="toolbar" aria-label="正文编辑" @mousedown.prevent>
    <button
      v-press="'icon'"
      class="tool"
      aria-label="撤销"
      :title="`撤销（${shortcutLabel('Ctrl+Z')}）`"
      :disabled="!canUndo()"
      @click="editor.chain().focus().undo().run()"
    >
      <Undo2 :size="16" />
    </button>
    <button
      v-press="'icon'"
      class="tool"
      aria-label="重做"
      :title="`重做（${shortcutLabel(isMac ? 'Ctrl+Shift+Z' : 'Ctrl+Y')}）`"
      :disabled="!canRedo()"
      @click="editor.chain().focus().redo().run()"
    >
      <Redo2 :size="16" />
    </button>
    <span class="divider" />
    <div class="segmented" role="group" aria-label="段落类型">
      <button
        v-press="'icon'"
        class="seg"
        :class="{ on: !isHeading() }"
        :title="`正文（${shortcutLabel('Ctrl+Alt+0')}）`"
        @click="setText"
      >
        <span class="press-content">正文</span>
      </button>
      <button
        v-press="'icon'"
        class="seg"
        :class="{ on: isHeading() }"
        :title="`小标题（${shortcutLabel('Ctrl+Alt+3')}）`"
        @click="setHeading"
      >
        <span class="press-content">小标题</span>
      </button>
    </div>
    <span class="divider" />
    <button
      v-press="'icon'"
      class="tool"
      :class="{ on: active('bold') }"
      aria-label="加粗"
      :title="`加粗（${shortcutLabel('Ctrl+B')}）`"
      @click="editor.chain().focus().toggleBold().run()"
    >
      <Bold :size="16" />
    </button>
    <button
      v-press="'icon'"
      class="tool"
      :class="{ on: active('highlight') }"
      aria-label="高亮"
      :aria-pressed="active('highlight')"
      :title="`高亮（${HIGHLIGHT_KEY}）`"
      :aria-keyshortcuts="HIGHLIGHT_ARIA_KEY"
      :disabled="!hasSelection()"
      @click="editor.chain().focus().toggleHighlight().run()"
    >
      <Highlighter :size="16" />
    </button>
    <button
      v-press="'icon'"
      class="tool"
      :class="{ on: active('bulletList') }"
      aria-label="无序列表"
      :title="`无序列表（${shortcutLabel('Ctrl+Shift+8')}）`"
      @click="editor.chain().focus().toggleBulletList().run()"
    >
      <ListBullet :size="16" />
    </button>
    <button
      v-press="'icon'"
      class="tool"
      :class="{ on: active('orderedList') }"
      aria-label="编号列表"
      :title="`编号列表（${shortcutLabel('Ctrl+Shift+7')}）`"
      @click="editor.chain().focus().toggleOrderedList().run()"
    >
      <ListOrdered :size="16" />
    </button>
    <button
      v-press="'icon'"
      class="tool"
      :class="{ on: active('blockquote') }"
      aria-label="引用"
      :title="`引用（${shortcutLabel('Ctrl+Shift+B')}）`"
      @click="editor.chain().focus().toggleBlockquote().run()"
    >
      <Quote :size="16" />
    </button>
    <button
      v-if="canInsertImage"
      v-press="'icon'"
      class="tool"
      aria-label="插入图片"
      title="插入图片"
      @click="emit('insertImage')"
    >
      <Image :size="16" />
    </button>
    <div v-if="active('table')" class="table-tools" role="group" aria-label="表格操作">
      <button v-press class="seg" @click="editor.chain().focus().addRowAfter().run()">插入行</button>
      <button v-press class="seg" @click="editor.chain().focus().deleteRow().run()">删除行</button>
      <button v-press class="seg" @click="editor.chain().focus().addColumnAfter().run()">插入列</button>
      <button v-press class="seg" @click="editor.chain().focus().deleteColumn().run()">删除列</button>
    </div>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
}
.table-tools {
  display: flex;
  flex-wrap: wrap;
}
.tool {
  width: var(--h-xs);
  height: var(--h-xs);
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--faint);
  display: grid;
  place-items: center;
}
.tool:hover:not(:disabled) {
  background: var(--hover);
  color: var(--fg-strong);
}
.tool:disabled {
  opacity: 0.4;
}
/* 开启的格式加浅底：选中文字盖住格式时，看按钮也能确认已生效 */
.tool.on,
.tool.on:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}
.divider {
  width: 1px;
  height: 14px;
  margin: 0 var(--sp-2);
  background: var(--line);
}
.segmented {
  display: flex;
  gap: 2px;
}
.seg {
  height: var(--h-xs);
  padding: 0 var(--sp-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--faint);
  font-size: var(--fs-sm);
}
.seg:hover:not(:disabled) {
  background: var(--hover);
  color: var(--fg-strong);
}
.seg.on {
  color: var(--fg-strong);
}
</style>
