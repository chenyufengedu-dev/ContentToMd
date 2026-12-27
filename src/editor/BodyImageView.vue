<script setup lang="ts">
// 正文里的图片：和顶部图片同一套外观和操作——点开放大、拖右下角调大小、复制、裁剪、恢复、删除。
// 操作的实际处理（放大窗口、裁剪框、剪贴板）由确认页通过扩展选项提供
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import { ImageOff, Play, X } from '../components/icons'
import { cueTime } from '../core/audio'
import { vPress } from '../components/pressFeedback'
import { editedImageAttrs, restoredImageAttrs, type ImageActions } from './inlineImage'

const props = defineProps(nodeViewProps)
const actions = computed(() => props.extension.options as ImageActions)
const editable = computed(() => props.editor.isEditable)
const frame = computed(() => actions.value.frameAt?.(props.node.attrs.original?.src ?? props.node.attrs.src))

const MIN_WIDTH = 96
const url = ref('')
const blob = ref<Blob>()
const natural = ref(0)
const menu = ref(false)
const dragWidth = ref<number | null>(null)
/** 图片文件读不到（如附件文件夹被挪走）：显示和顶部图片一样的灰格子 */
const failed = ref(false)
let disposed = false

watch(
  () => [props.node.attrs.src, props.node.attrs.wiki] as const,
  async ([src, wiki]) => {
    let missing = false
    const loaded = await actions.value.load(src, wiki).catch(() => ((missing = true), undefined))
    if (disposed || src !== props.node.attrs.src) return
    failed.value = missing
    if (url.value) URL.revokeObjectURL(url.value)
    blob.value = loaded
    url.value = loaded ? URL.createObjectURL(loaded) : ''
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  disposed = true
  if (url.value) URL.revokeObjectURL(url.value)
})

// 拖动换位置时，跟着鼠标的是一张小缩略图，放在鼠标右下方，不挡住插入位置（Notion、Typora 的做法）。
// 编辑器默认用整张原尺寸的图当拖动影像，会盖住落点；这里在事件冒泡到最外层时再设一次，覆盖默认值
const handle = ref<HTMLElement>()
// 拖动中原图留在原处但变淡（Notion 的做法）：不让下面的文字跳动，又看得出这张正在被拖走
const dragging = ref(false)
const endDrag = () => (dragging.value = false)
const THUMB = 96
const OFFSET = 14
function dragPreview(event: DragEvent) {
  const image = handle.value?.querySelector('img')
  if (!event.dataTransfer || !image?.naturalWidth || !handle.value?.contains(event.target as Node)) return
  dragging.value = true
  const scale = Math.min(1, THUMB / Math.max(image.naturalWidth, image.naturalHeight))
  const w = Math.round(image.naturalWidth * scale)
  const h = Math.round(image.naturalHeight * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w + OFFSET
  canvas.height = h + OFFSET
  const context = canvas.getContext('2d')
  if (!context) return
  context.globalAlpha = 0.85
  context.drawImage(image, OFFSET, OFFSET, w, h)
  // 拖动影像要在页面里才会被浏览器画出来；放到看不见的位置，拖动开始后就移除
  canvas.style.cssText = 'position:fixed;top:-10000px;left:0'
  document.body.append(canvas)
  event.dataTransfer.setDragImage(canvas, 0, 0)
  setTimeout(() => canvas.remove())
}
onMounted(() => {
  document.addEventListener('dragstart', dragPreview)
  document.addEventListener('dragend', endDrag)
  document.addEventListener('drop', endDrag)
})
onBeforeUnmount(() => {
  document.removeEventListener('dragstart', dragPreview)
  document.removeEventListener('dragend', endDrag)
  document.removeEventListener('drop', endDrag)
})

/** 显示宽度：拖动中 > 写进文件的宽度 > Typora 的缩放比例 > 原图宽度；都不超过正文宽度 */
const width = computed(() => {
  if (frame.value && !dragWidth.value && !props.node.attrs.width && !failed.value)
    return 'min(100%, calc(26 * var(--fs-lg)))'
  const w =
    dragWidth.value ??
    props.node.attrs.width ??
    (props.node.attrs.zoom && natural.value ? (natural.value * props.node.attrs.zoom) / 100 : natural.value)
  // 外框按图片宽度定尺寸；读不到图片时宽度为 0，灰格子会被裁掉，改按灰格子的宽度显示
  if (failed.value && !url.value) return 'min(100%, 240px)'
  return w ? `min(100%, ${Math.round(w)}px)` : undefined
})

function maxWidth(el: HTMLElement) {
  return (el.closest('.ProseMirror') as HTMLElement | null)?.clientWidth ?? Infinity
}
function commitWidth(w: number) {
  props.updateAttributes(editedImageAttrs(props.node.attrs, { width: Math.round(w) }))
}

let drag: { pointerId: number; x: number; start: number; max: number } | null = null
function startResize(event: PointerEvent) {
  const figure = (event.currentTarget as HTMLElement).closest<HTMLElement>('.pic')
  if (!figure) return
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  drag = {
    pointerId: event.pointerId,
    x: event.clientX,
    start: figure.getBoundingClientRect().width,
    max: maxWidth(figure),
  }
}
function moveResize(event: PointerEvent) {
  if (drag?.pointerId !== event.pointerId) return
  dragWidth.value = Math.min(drag.max, Math.max(MIN_WIDTH, drag.start + event.clientX - drag.x))
}
function endResize() {
  if (!drag) return
  drag = null
  if (dragWidth.value !== null) commitWidth(dragWidth.value)
  dragWidth.value = null
}
function resizeKey(event: KeyboardEvent) {
  const step = 10
  const delta = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step }[event.key]
  if (!delta) return
  event.preventDefault()
  const figure = (event.currentTarget as HTMLElement).closest<HTMLElement>('.pic')!
  commitWidth(Math.min(maxWidth(figure), Math.max(MIN_WIDTH, figure.getBoundingClientRect().width + delta)))
}

function open(event: MouseEvent) {
  if (url.value) actions.value.open?.(url.value, event)
}
function removeImage() {
  const pos = props.getPos()
  if (frame.value && typeof pos === 'number') {
    const at = props.editor.state.doc.resolve(pos)
    // 仅清理为插图新建的独立段落。用户已移入文字时只删除图片。
    if (
      at.parent.type.name === 'paragraph' &&
      at.parent.childCount === 1 &&
      at.node(-1).canReplace(at.index(-1), at.index(-1) + 1)
    ) {
      props.editor.commands.deleteRange({ from: at.before(), to: at.after() })
      return
    }
  }
  props.deleteNode()
}
function copy() {
  menu.value = false
  if (blob.value) actions.value.copy?.(blob.value)
}
async function crop() {
  menu.value = false
  if (!blob.value || !actions.value.crop) return
  const src = await actions.value.crop(blob.value)
  if (src && !disposed) props.updateAttributes(editedImageAttrs(props.node.attrs, { src, wiki: false, zoom: null }))
}
function restore() {
  menu.value = false
  props.updateAttributes(restoredImageAttrs(props.node.attrs))
}
</script>

<template>
  <NodeViewWrapper
    as="span"
    class="pic pic-sized body-pic"
    :class="{
      'pic-menu-open': menu,
      'body-pic-selected': selected && !dragging,
      'body-pic-dragging': dragging,
    }"
    :style="{ width }"
    contenteditable="false"
    @contextmenu.prevent.stop="menu = editable && !failed"
    @focusout="(e: FocusEvent) => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && (menu = false)"
  >
    <!-- 单击由编辑器选中整张图（可拖动换位置、剪切、复制、粘贴、按删除键删掉），双击看大图 -->
    <span
      ref="handle"
      class="pic-crop body-pic-handle"
      :style="frame && !natural ? { aspectRatio: frame.aspect } : undefined"
      data-drag-handle
      draggable="true"
      :title="failed ? '按住拖动可移动位置' : '双击查看大图；按住拖动可移动位置'"
      @click="frame?.show()"
      @dblclick="open"
    >
      <img
        v-if="url"
        :src="url"
        :alt="node.attrs.alt"
        draggable="false"
        @load="natural = ($event.target as HTMLImageElement).naturalWidth"
      />
      <span v-else-if="failed" class="body-pic-failed">
        <ImageOff :size="22" aria-hidden="true" />{{ actions.missingLabel?.() ?? '图片文件不存在' }}
      </span>
      <span v-else class="body-pic-missing">{{ node.attrs.alt || '图片未加载' }}</span>
    </span>
    <button
      v-if="frame && !failed"
      v-press
      type="button"
      class="body-frame-time"
      :aria-label="'回到 ' + cueTime(frame.time) + ' 的视频画面'"
      @mousedown.prevent
      @click.stop="frame.show()"
    >
      <Play :size="14" />{{ cueTime(frame.time) }}
    </button>
    <button v-if="failed && editable" v-press type="button" class="link danger body-pic-remove" @click="deleteNode()">
      删除图片
    </button>
    <template v-if="editable && actions.open">
      <!-- 读不到的图片不带任何按钮，和顶部的灰格子一致；用“删除失效图片”或选中后按删除键删掉 -->
      <button
        v-if="!failed"
        class="pic-resize"
        aria-label="调整图片大小"
        title="拖动这个角，放大或缩小图片"
        data-focus-title="按右箭头放大，按左箭头缩小"
        aria-description="按右箭头放大，按左箭头缩小"
        @pointerdown.stop.prevent="startResize"
        @pointermove="moveResize"
        @pointerup="endResize"
        @pointercancel="endResize"
        @lostpointercapture="endResize"
        @keydown="resizeKey"
      >
        <span aria-hidden="true"></span>
      </button>
      <button
        v-if="!failed"
        type="button"
        class="frame-remove"
        aria-label="删除图片"
        title="删除图片"
        @click="removeImage"
      >
        <X :size="12" aria-hidden="true" data-ai-no-spin />
      </button>
      <button
        v-if="!failed"
        v-press="'icon'"
        type="button"
        class="pic-menu"
        aria-label="图片操作"
        :aria-expanded="menu"
        @click.stop="menu = !menu"
        @keydown.esc.stop="menu = false"
      >
        ⋯
      </button>
      <span v-if="!failed" class="pic-tools" :class="{ 'pic-tools-open': menu }" @keydown.esc.stop="menu = false">
        <button v-press type="button" title="复制图片" :disabled="!blob" @click="copy">复制</button>
        <button v-press type="button" title="调整裁剪" :disabled="!blob" @click="crop">裁剪</button>
        <button v-if="node.attrs.original" v-press type="button" title="恢复原图和原来的大小" @click="restore">
          恢复
        </button>
      </span>
    </template>
  </NodeViewWrapper>
</template>

<style scoped>
.body-pic {
  display: inline-block;
  max-width: 100%;
  vertical-align: top;
  margin: var(--sp-1) calc(var(--sp-1) / 2);
  line-height: 0;
}
/* 顶部图片要按裁剪范围摆放原图，正文图片直接按宽度显示 */
.body-pic-dragging {
  opacity: 0.3;
}
.body-pic-dragging .pic-tools,
.body-pic-dragging .pic-menu,
.body-pic-dragging .frame-remove,
.body-pic-dragging .pic-resize {
  display: none;
}
.body-pic.body-pic-dragging .pic-crop {
  outline: none;
}
.body-pic-handle {
  cursor: grab;
}
.body-pic-handle:active {
  cursor: grabbing;
}
.body-frame-time {
  position: absolute;
  left: var(--sp-2);
  bottom: var(--sp-2);
  display: inline-flex;
  gap: var(--sp-1);
  align-items: center;
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-sm);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--primary);
  color: var(--card);
}
.body-pic .pic-crop img {
  position: static;
  width: 100%;
  height: auto;
}
.body-pic-remove {
  display: block;
  margin-top: var(--sp-2);
  font-size: var(--fs-sm);
  line-height: 1.6;
}
.body-pic-failed {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  width: 240px;
  max-width: 100%;
  height: 160px;
  border-radius: var(--radius-md);
  background: var(--card-muted);
  color: var(--muted);
  font-size: var(--fs-sm);
  line-height: 1.6;
}
.body-pic-missing {
  display: block;
  padding: var(--sp-3);
  color: var(--faint);
  font-size: var(--fs-sm);
  line-height: 1.6;
}
.body-pic-selected .pic-crop {
  outline: calc(var(--sp-1) / 2) solid var(--accent);
  outline-offset: calc(var(--sp-1) / 2);
}
.body-pic .pic-tools {
  line-height: normal;
}
</style>
