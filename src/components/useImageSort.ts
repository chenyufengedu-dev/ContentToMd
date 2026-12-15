import { onBeforeUnmount, shallowRef } from 'vue'

interface Placement {
  index: number
  after: boolean
}

// 先选最近的一行，再按图片中线分左右。行尾和下一行行首是同一个插入位置。
function placement(items: HTMLElement[], x: number, y: number): Placement {
  const boxes = items.map((item) => item.getBoundingClientRect())
  const distance = (r: DOMRect) => Math.abs(y - (r.top + r.bottom) / 2)
  const row = boxes.reduce((a, b) => (distance(a) <= distance(b) ? a : b))
  let index = boxes.indexOf(row)
  while (boxes[index + 1]?.top === row.top && x >= boxes[index].right) index++
  const box = boxes[index]
  return { index, after: x >= (box.left + box.right) / 2 }
}

/** 仅松开时改变顺序。外部文件投放仍走系统拖放。 */
export function useImageSort(move: (from: number, to: number) => void) {
  const sorting = shallowRef<{ from: number; target?: Placement }>()
  let cancel: (() => void) | undefined
  let dragged = false
  onBeforeUnmount(() => cancel?.())

  // 指针捕获后松开仍会触发原按钮的 click。键盘点击不受影响。
  function afterDrag(event: MouseEvent) {
    return dragged && event.detail > 0
  }

  function startSort(event: PointerEvent, from: number) {
    if (event.button !== 0 || !event.isPrimary || cancel) return
    dragged = false
    const button = event.currentTarget
    if (!(button instanceof HTMLButtonElement)) return
    const rail = button.closest<HTMLElement>('.thumbs')
    if (!rail) return
    const items = [...rail.querySelectorAll<HTMLElement>('.thumb-item')]
    if (items.length < 2) return
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const id = event.pointerId
    button.setPointerCapture(id)

    const update = (e: PointerEvent) => {
      if (e.pointerId !== id) return
      if (!dragged && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 5) return
      dragged = true
      const rect = rail.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      const inside = x >= 0 && x <= rect.width && y >= -8 && y <= rect.height + 8
      const target = inside ? placement(items, e.clientX, e.clientY) : undefined
      // 跟手移动只平移预览图，越过插入点才更新缩略图列表。
      const size = button.offsetWidth
      const left = x + size > rect.width ? x - size : x + 12
      const top = Math.max(0, Math.min(rect.height - size / 2, y - size / 2))
      rail.style.setProperty('--sort-position', `translate(${left}px, ${top}px)`)
      const previous = sorting.value?.target
      if (!sorting.value || previous?.index !== target?.index || previous?.after !== target?.after) {
        sorting.value = { from, target }
      }
    }

    const finish = () => {
      controller.abort()
      cancel = undefined
      sorting.value = undefined
      rail.style.removeProperty('--sort-position')
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id)
    }

    cancel = finish
    button.addEventListener('pointermove', update, options)
    button.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== id) return
        update(e)
        const target = sorting.value?.target
        finish()
        if (!target || !rail.isConnected || items.some((item, i) => item !== rail.children[i])) return
        const slot = target.index + Number(target.after)
        move(from, slot > from ? slot - 1 : slot)
      },
      options,
    )
    button.addEventListener('lostpointercapture', finish, options)
    button.addEventListener('pointercancel', finish, options)
    window.addEventListener('blur', finish, options)
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') finish()
      },
      options,
    )
  }
  return { sorting, startSort, afterDrag }
}
