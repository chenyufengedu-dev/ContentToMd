<script setup lang="ts">
// 在仓库里新建存放文件夹：输入框 + 取消 / 新建，下面一行是出错原因或说明。设置页和首次引导共用
import { computed, onMounted, ref } from 'vue'
import { vPress } from './pressFeedback'
import { checkNewFolderName } from '../core/config'
import { ensureSubfolder } from '../shell/tauri'

const props = defineProps<{ vault: string; existing: string[] }>()
const emit = defineEmits<{ cancel: []; created: [name: string] }>()

const name = ref('')
const input = ref<HTMLInputElement>()
const creating = ref(false)
const error = ref('')
const problem = computed(() => (name.value.trim() ? checkNewFolderName(name.value, props.existing) : null))
onMounted(() => input.value?.focus())

async function create() {
  if (creating.value) return
  const invalid = checkNewFolderName(name.value, props.existing)
  if (invalid) return (error.value = invalid)
  const folder = name.value.trim()
  creating.value = true
  try {
    await ensureSubfolder(props.vault, folder)
  } catch (e) {
    return (error.value = `文件夹创建失败：${String(e)}`)
  } finally {
    creating.value = false
  }
  emit('created', folder)
}
</script>

<template>
  <div class="new-folder">
    <input
      ref="input"
      v-model="name"
      placeholder="文件夹名称，例如“收藏”"
      aria-label="新文件夹的名字"
      spellcheck="false"
      autocorrect="off"
      autocapitalize="off"
      @input="error = ''"
      @keydown.enter.prevent="create"
      @keydown.esc.prevent="emit('cancel')"
    />
    <button v-press class="soft" @click="emit('cancel')">取消</button>
    <button v-press class="primary" :disabled="!name.trim() || !!problem || creating" @click="create">
      {{ creating ? '新建中…' : '新建' }}
    </button>
    <span v-if="error || problem" class="err note" role="alert">{{ error || problem }}</span>
    <span v-else class="hint note">将在仓库根目录创建此文件夹。</span>
  </div>
</template>

<style scoped>
.new-folder {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
}
.new-folder input {
  flex: 1;
  min-width: 0;
  height: var(--h-md);
  box-sizing: border-box;
  padding: 0 var(--px-sm);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--card);
  color: var(--fg);
  font: inherit;
  outline: none;
}
.new-folder input:hover {
  border-color: var(--line-strong);
}
.new-folder input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.new-folder button {
  flex: none;
  height: var(--h-md);
  font-size: var(--fs-action);
  white-space: nowrap;
}
.new-folder .soft {
  border: 0;
  background: var(--hover);
}
.note {
  flex-basis: 100%;
  font-size: var(--fs-xs);
}
.err {
  color: var(--err);
}
.hint {
  color: var(--faint);
}
</style>
