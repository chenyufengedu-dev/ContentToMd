import { computed, ref, nextTick } from 'vue'
import type { Rect } from '../../core/image'
import type { JobImage } from '../../core/pipeline'

const DEFAULT_PIC_WIDTH = 280
const DEFAULT_PIC_HEIGHT = 180
export function defaultPicWidth({ w, h }: { w: number; h: number }): number | undefined {
  return w > 0 && h > 0 ? Math.max(1, Math.round(Math.min(DEFAULT_PIC_WIDTH, (DEFAULT_PIC_HEIGHT * w) / h))) : undefined
}

export function usePictureLayout(pics: JobImage[], rememberEdits: () => void, updateLink: () => void) {
  const naturals = ref(pics.map(() => ({ w: 0, h: 0 })))
  function onPicLoad(i: number, e: Event) {
    const el = e.target as HTMLImageElement
    naturals.value[i] = { w: el.naturalWidth, h: el.naturalHeight }
  }
  /** 用定位把图片裁成框里的那一块：容器按框的比例，图片按“整张 / 框”放大并移位 */
  function cropView(i: number) {
    const n = naturals.value[i]
    const c: Rect = pics[i].crop ?? { x: 0, y: 0, w: n.w, h: n.h }
    if (!n.w || !c.w || !c.h) return { box: {}, fig: {}, img: { position: 'static' as const, width: '100%' } }
    return {
      box: { aspectRatio: `${c.w} / ${c.h}` },
      fig: {
        width:
          'min(100%, ' +
          (pics[i].zoom ? ((pics[i].width ?? c.w) * pics[i].zoom) / 100 : (pics[i].width ?? defaultPicWidth(c))) +
          'px)',
      },
      img: {
        width: `${(n.w / c.w) * 100}%`,
        height: `${(n.h / c.h) * 100}%`,
        left: `${(-c.x / c.w) * 100}%`,
        top: `${(-c.y / c.h) * 100}%`,
      },
    }
  }
  // 拖动只改变排版宽度；pointer capture 保证移出图片后仍可结束，不注册全局监听。
  const MIN_PIC_WIDTH = 96
  let resize:
    | {
        index: number
        pointerId: number
        x: number
        y: number
        ratio: number
        width: number
        original?: number
        zoom?: number
      }
    | undefined
  function setPicWidth(i: number, element: HTMLElement, width: number) {
    const max = element.parentElement?.clientWidth ?? 0
    if (!max) return
    pics[i].width = Math.round(Math.min(max, Math.max(Math.min(MIN_PIC_WIDTH, max), width)))
    pics[i].zoom = undefined
    rememberEdits()
    void nextTick(updateLink)
  }
  function startResize(i: number, event: PointerEvent) {
    if (event.button !== 0 || !(event.currentTarget instanceof HTMLButtonElement)) return
    const button = event.currentTarget
    const figure = button.closest<HTMLElement>('.pic')
    if (!figure) return
    button.focus({ preventScroll: true })
    resize = {
      index: i,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      ratio: (pics[i].crop?.w ?? naturals.value[i].w) / (pics[i].crop?.h ?? naturals.value[i].h) || 1,
      width: figure.getBoundingClientRect().width,
      original: pics[i].width,
      zoom: pics[i].zoom,
    }
    button.setPointerCapture(event.pointerId)
  }
  function moveResize(event: PointerEvent) {
    if (!resize || resize.pointerId !== event.pointerId || !(event.currentTarget instanceof HTMLElement)) return
    const figure = event.currentTarget.closest<HTMLElement>('.pic')
    const dx = event.clientX - resize.x
    const dy = (event.clientY - resize.y) * resize.ratio
    if (figure) setPicWidth(resize.index, figure, resize.width + (Math.abs(dx) >= Math.abs(dy) ? dx : dy))
  }
  function endResize(event: PointerEvent) {
    if (!resize || resize.pointerId !== event.pointerId) return
    if (event.type === 'pointercancel') resetPicWidth(resize.index, resize.original, resize.zoom)
    resize = undefined
  }
  function resetPicWidth(i: number, width?: number, zoom?: number) {
    pics[i].width = width
    pics[i].zoom = zoom
    rememberEdits()
    void nextTick(updateLink)
  }
  function resetPicture(i: number) {
    pics[i].crop = null
    resetPicWidth(i)
  }
  function resizeKey(i: number, event: KeyboardEvent) {
    if (event.isComposing || !(event.currentTarget instanceof HTMLElement)) return
    const figure = event.currentTarget.closest<HTMLElement>('.pic')
    if (!figure) return
    if (event.key === 'Escape' && resize) {
      event.preventDefault()
      event.stopPropagation()
      resetPicWidth(resize.index, resize.original, resize.zoom)
      resize = undefined
      return
    }
    const direction = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
    if (!direction) return
    event.preventDefault()
    setPicWidth(i, figure, (pics[i].width ?? figure.getBoundingClientRect().width) + direction * 10)
  }
  const sameRect = (a?: Rect | null, b?: Rect | null) =>
    !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
  const cropNote = computed(() => {
    const p = pics[0]
    if (!p?.autoCrop) return ''
    if (sameRect(p.crop, p.autoCrop)) return '已自动裁去截图状态栏和空白边缘'
    return p.crop ? '已应用手动裁剪' : '已恢复原图'
  })
  const cropping = ref<number | null>(null)
  const pictureMenu = ref<number | null>(null)
  const copyingPicture = ref(false)
  function openPictureMenu(index: number, event: MouseEvent) {
    if (!(event.currentTarget instanceof HTMLElement)) return
    const figure = event.currentTarget
    const trigger = figure.querySelector<HTMLButtonElement>('.pic-menu')
    if (trigger && getComputedStyle(trigger).display !== 'none') trigger.focus({ preventScroll: true })
    else figure.querySelector<HTMLButtonElement>('.pic-tools button')?.focus({ preventScroll: true })
    pictureMenu.value = index
  }

  function leavePictureMenu(event: FocusEvent) {
    if (!(event.currentTarget instanceof HTMLElement)) return
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
      pictureMenu.value = null
    }
  }

  function closePictureMenu(event: Event) {
    if (event.currentTarget instanceof HTMLElement) {
      event.currentTarget.closest('.pic')?.querySelector<HTMLButtonElement>('.pic-menu')?.focus({ preventScroll: true })
    }
    pictureMenu.value = null
  }
  function onCropDone(crops: (Rect | null)[]) {
    crops.forEach((c, i) => (pics[i].crop = c))
    cropping.value = null
    rememberEdits()
  }

  return {
    naturals,
    onPicLoad,
    cropView,
    startResize,
    moveResize,
    endResize,
    resizeKey,
    resetPicture,
    cropNote,
    cropping,
    pictureMenu,
    copyingPicture,
    openPictureMenu,
    leavePictureMenu,
    closePictureMenu,
    onCropDone,
  }
}
