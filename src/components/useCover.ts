// 收藏库方块卡片和列表行共用的封面图。靠近可视区域时预读，解码完再显示。
import { inject, type InjectionKey, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { coverPath, type LibraryNote } from '../core/library'
import { makeThumbs } from '../core/thumbs'
import { readWikiImage } from '../core/imageMarkup'
import { readCover, readNotePicture } from '../shell/tauri'

// 让读盘、后台制图和预览解码能交叠，同时限制等待制图的原图数量。
const MAX_ACTIVE = 3
const pending = new Set<() => void>()
let active = 0
function enqueue(signal: AbortSignal, load: () => Promise<void>) {
  const cancel = () => pending.delete(start)
  function start() {
    pending.delete(start)
    signal.removeEventListener('abort', cancel)
    active++
    void load().finally(() => {
      active--
      pending.values().next().value?.()
    })
  }
  if (active < MAX_ACTIVE) start()
  else {
    pending.add(start)
    signal.addEventListener('abort', cancel, { once: true })
  }
}

// 短暂滚出预读区时保留已完成的小图，来回滚动不用立刻重读原图。
export const libraryHidden: InjectionKey<Readonly<Ref<boolean>>> = Symbol('libraryHidden')
const KEEP_PREVIEW_MS = 1500
export function useCover(el: Ref<HTMLElement | undefined>, note: () => LibraryNote, root: () => string) {
  const thumbUrl = ref('')
  const blurredUrl = ref('')
  let seen: IntersectionObserver | undefined
  const hidden = inject(libraryHidden, null)
  // v-show 隐藏整个库时冻结可见范围，返回后重新测量，兼顾阅读期间改变窗口大小。
  if (hidden)
    watch(
      hidden,
      (paused) => {
        if (paused) seen?.disconnect()
        else if (el.value) seen?.observe(el.value)
      },
      { flush: 'post' },
    )
  let visible = false
  let disposed = false
  let controller: AbortController | undefined
  let releaseTimer: number | undefined

  function clear() {
    window.clearTimeout(releaseTimer)
    controller?.abort()
    controller = undefined
    thumbUrl.value = ''
    blurredUrl.value = ''
  }

  function load() {
    const entry = note()
    const wiki = readWikiImage(entry.cover ?? '')
    const rel = wiki?.path ?? coverPath(entry)
    if (!rel) return
    controller = new AbortController()
    const { signal } = controller
    enqueue(signal, async () => {
      const urls: string[] = []
      const release = () => {
        for (const u of urls) URL.revokeObjectURL(u)
        urls.length = 0
      }
      try {
        const blob =
          !wiki && rel.startsWith('附件/')
            ? await readCover(root(), rel)
            : await readNotePicture(root(), entry.path, rel, !!wiki)
        if (signal.aborted) return
        const { thumb, blurred } = await makeThumbs(blob, signal)
        if (signal.aborted) return
        signal.addEventListener('abort', release, { once: true })
        urls.push(URL.createObjectURL(thumb))
        urls.push(URL.createObjectURL(blurred))
        await Promise.all(urls.map((u) => Object.assign(new Image(), { src: u }).decode()))
        if (signal.aborted) return
        ;[thumbUrl.value, blurredUrl.value] = urls
      } catch {
        release()
        // 图片被删了、挪走了或解不开：退回显示正文，不算错误
      }
    })
  }
  watch([root, () => note().path, () => note().cover], () => {
    clear()
    if (visible) load()
  })
  onMounted(() => {
    seen = new IntersectionObserver(
      (entries) => {
        const next = entries.at(-1)?.isIntersecting
        if (disposed || hidden?.value || next === undefined || visible === next) return
        visible = next
        if (visible) {
          window.clearTimeout(releaseTimer)
          if (!thumbUrl.value) load()
        } else if (thumbUrl.value) {
          releaseTimer = window.setTimeout(clear, KEEP_PREVIEW_MS)
        } else {
          clear()
        }
      },
      { root: el.value?.closest('.app-body'), rootMargin: '300px' },
    )
    if (el.value) seen.observe(el.value)
  })
  onBeforeUnmount(() => {
    disposed = true
    seen?.disconnect()
    clear()
  })
  return { thumbUrl, blurredUrl }
}
