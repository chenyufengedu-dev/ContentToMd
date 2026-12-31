<script setup lang="ts">
import type { Component } from 'vue'
import {
  CalendarDays,
  Clock,
  FileText,
  Globe,
  Image as ImageIcon,
  Link2,
  Mic,
  Plus,
  User,
  Video,
} from '../../components/icons'
import InfoTip from '../../components/InfoTip.vue'
import { vPress } from '../../components/pressFeedback'
import type { ConfirmProps } from './types'
import type { useNoteSource } from './useNoteSource'

const props = defineProps<{
  source: ReturnType<typeof useNoteSource>
  job: ConfirmProps['job']
  edit?: ConfirmProps['edit']
  fileName: string
  pictureCount: number
  sourceIcon: Component
  savedMedia?: string
  retainedPath: string
  duration: string
  hasRange: boolean
  noteMode: string
  mediaSource?: string
  created: string
  saving: boolean
}>()
const emit = defineEmits<{ typeFileName: [event: Event]; finishFileName: [] }>()
const {
  sourceLink,
  sourceCredit,
  sourceEdit,
  sourceInput,
  pasteSource,
  pastedShare,
  applySourceLink,
  openSourceLink,
  copySourceLink,
  editSourceLink,
  attachmentPicker,
  pickAttachments,
  savedAttachments,
  pendingAttachments,
  openNoteAttachment,
  attachmentToRemove,
} = props.source
</script>

<template>
  <!-- 文件名就是标题：两边改的是同一个东西（文件名里不允许的字符保存时换成“-”） -->
  <label class="file-field">
    <h3>文件名</h3>
    <span class="name-input">
      <input
        :value="fileName"
        spellcheck="false"
        aria-label="文件名"
        @input="emit('typeFileName', $event)"
        @blur="emit('finishFileName')"
      />
      <span class="ext">.md</span>
    </span>
  </label>
  <slot />
  <div class="source">
    <h3>来源信息</h3>
    <dl class="facts">
      <div v-if="pictureCount" class="fact">
        <dt><ImageIcon :size="16" />图片</dt>
        <dd>{{ pictureCount }} 张</dd>
      </div>
      <div v-else-if="!edit" class="fact">
        <dt><component :is="sourceIcon" :size="16" />{{ job.type }}文件</dt>
        <dd class="file">{{ job.fileName }}</dd>
      </div>
      <div v-if="edit && sourceCredit.platform" class="fact">
        <dt><Globe :size="16" />平台</dt>
        <dd data-note-field="平台">{{ sourceCredit.platform }}</dd>
      </div>
      <div v-if="edit && sourceCredit.author" class="fact">
        <dt><User :size="16" />作者</dt>
        <dd class="file" data-note-field="作者">{{ sourceCredit.author }}</dd>
      </div>
      <div v-if="edit && retainedPath" class="fact">
        <dt><component :is="sourceIcon" :size="16" />{{ job.type }}文件</dt>
        <dd class="file" :title="retainedPath.split('/').at(-1)">{{ retainedPath.split('/').at(-1) }}</dd>
      </div>
      <div v-if="duration" class="fact">
        <dt><Clock :size="16" />{{ hasRange ? '所选片段' : '时长' }}</dt>
        <dd>{{ duration }}</dd>
      </div>
      <div v-if="!edit?.meta.presentKeys || edit.meta.presentKeys.includes('mode')" class="fact">
        <dt><FileText :size="16" />整理方式</dt>
        <dd>{{ noteMode }}</dd>
      </div>
      <div v-if="mediaSource" class="fact">
        <dt><Mic :size="16" />分析依据</dt>
        <dd>{{ mediaSource }}</dd>
      </div>
      <div class="fact" :class="{ 'editing-source': sourceEdit !== null }">
        <dt><Link2 :size="16" />来源链接</dt>
        <dd class="file link-text">
          <template v-if="sourceEdit !== null">
            <input
              ref="sourceInput"
              v-model="sourceEdit"
              type="text"
              aria-label="来源链接"
              spellcheck="false"
              autocorrect="off"
              autocapitalize="off"
              @paste="pasteSource"
              @input="pastedShare = undefined"
              @keydown.enter.stop.prevent="applySourceLink"
              @keydown.esc.stop.prevent="sourceEdit = null"
            />
            <button v-press type="button" class="link" @mousedown.prevent @click="applySourceLink">确定</button>
          </template>
          <template v-else>
            <a
              v-if="/^https?:\/\//i.test(sourceLink)"
              data-note-field="来源"
              :href="sourceLink"
              @click.prevent="openSourceLink"
            >
              {{ sourceLink }}
            </a>
            <span v-else-if="sourceLink" data-note-field="来源">{{ sourceLink }}</span>
            <button v-if="sourceLink" v-press type="button" class="link" @click="copySourceLink">复制</button>
            <button v-press type="button" class="link" @click="editSourceLink">
              {{ sourceLink ? '编辑' : '添加来源链接' }}
            </button>
          </template>
        </dd>
      </div>
      <div class="fact">
        <dt><CalendarDays :size="16" />收藏日期</dt>
        <dd data-note-field="收藏日期">{{ created }}</dd>
      </div>
    </dl>
    <template v-if="edit">
      <div class="attachment-heading">
        <h3>附件 <InfoTip text="可添加相关文件。保存修改后，附件会复制到收藏库。" /></h3>
        <button
          v-press="'icon'"
          type="button"
          class="link attachment-add"
          :disabled="saving"
          @click="attachmentPicker?.click()"
        >
          <Plus :size="14" aria-hidden="true" /><span>添加附件</span>
        </button>
        <input ref="attachmentPicker" type="file" multiple hidden @change="pickAttachments" />
      </div>
      <ul v-if="savedMedia || savedAttachments.length || pendingAttachments.length" class="facts note-attachments">
        <li v-if="savedMedia">
          <component :is="job.type === '音频' ? Mic : Video" :size="16" aria-hidden="true" />
          <button
            class="attachment-name attachment-open"
            :title="savedMedia.split('/').pop()"
            :disabled="job.type === '音频' && !retainedPath"
            @click="openNoteAttachment(savedMedia)"
          >
            {{ savedMedia.split('/').pop() }}
          </button>
          <span class="attachment-status">{{
            job.type === '音频' ? (retainedPath ? '原音频' : '找不到原文件') : '原视频'
          }}</span>
        </li>
        <li v-for="(path, i) in savedAttachments" :key="path">
          <FileText :size="16" aria-hidden="true" />
          <button
            class="attachment-name attachment-open"
            :title="path.split('/').pop()"
            @click="openNoteAttachment(path)"
          >
            {{ path.split('/').pop() }}
          </button>
          <button v-press class="link" :disabled="saving" @click="attachmentToRemove = { index: i, pending: false }">
            移除
          </button>
        </li>
        <li v-for="(file, i) in pendingAttachments" :key="i">
          <FileText :size="16" aria-hidden="true" />
          <span class="attachment-name" :title="file.name">{{ file.name }}</span>
          <span class="attachment-status">待保存</span>
          <button v-press class="link" :disabled="saving" @click="attachmentToRemove = { index: i, pending: true }">
            移除
          </button>
        </li>
      </ul>
      <p v-else class="attachment-empty">无</p>
    </template>
  </div>
</template>

<style scoped>
/* 文件名（右栏第一行）：和下面的属性一样的小标题，下面一个输入框，后缀 .md 淡色 */
.file-field {
  display: block;
  margin-bottom: var(--sp-5);
}
.name-input {
  display: flex;
  align-items: center;
  height: var(--h-md);
  padding: 0 var(--px-sm);
  border: 0;
  border-radius: var(--radius-md);
  background: var(--card-muted);
}
.name-input:focus-within {
  background: var(--card);
  box-shadow:
    0 0 0 1px var(--accent),
    0 0 0 4px var(--accent-soft);
}
.name-input input {
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: none;
  font: inherit;
  color: var(--fg);
}
.ext {
  color: var(--faint);
}
.source {
  margin-top: var(--sp-6);
}
.file-field h3,
.source h3 {
  margin: 0 0 var(--sp-2);
  font-size: var(--fs-md);
  font-weight: var(--fw-label);
  color: var(--fg-strong);
}
.facts {
  margin: 0;
  padding: var(--sp-1) var(--sp-4);
  background: var(--card-muted);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
}
.attachment-heading,
.note-attachments li {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.attachment-heading {
  justify-content: space-between;
  margin-top: var(--sp-5);
}
.attachment-heading h3 {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  margin: 0;
}
.attachment-add,
.fact dd > .link:last-child {
  /* 文字右边和上下的内容对齐 */
  padding-inline-end: 0;
}
.attachment-add {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
}
.note-attachments {
  margin-top: var(--sp-2);
  list-style: none;
}
.attachment-empty {
  margin: var(--sp-2) 0 0;
  color: var(--muted);
  font-size: var(--fs-sm);
}
.note-attachments li > svg {
  color: var(--faint);
}
.note-attachments li + li {
  border-top: 1px solid var(--line);
}
.note-attachments li {
  min-height: var(--h-md);
}
.note-attachments li > :not(.attachment-name) {
  flex: none;
}
.note-attachments .attachment-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.note-attachments .attachment-open {
  height: var(--h-sm);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
}
.note-attachments .attachment-open:hover:not(:disabled),
.note-attachments .attachment-open:focus-visible {
  background: transparent;
  text-decoration: underline;
}
.attachment-status {
  color: var(--muted);
  font-size: var(--fs-sm);
}
.fact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) 0;
}
.fact + .fact {
  border-top: 1px solid var(--line);
}
.fact dt {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  color: var(--faint);
  white-space: nowrap;
}
.fact dd {
  margin: 0;
  color: var(--fg);
  text-align: right;
}
.fact .file {
  overflow-wrap: anywhere;
}
.fact .link-text {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-height: var(--h-xs);
  min-width: 0;
  gap: var(--sp-1);
  white-space: nowrap;
}
.editing-source .link-text {
  flex: 1;
}
.fact .link-text input {
  box-sizing: border-box;
  min-width: 0;
  width: 0;
  flex: 1;
  height: var(--h-xs);
  padding-inline: var(--sp-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--card);
  color: var(--fg);
  font: inherit;
}
.fact .link-text input:focus {
  border-color: var(--accent);
  outline: none;
}
.fact .link-text button {
  flex: none;
}
.fact .link-text a,
.fact .link-text span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--accent);
}
</style>
