import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { h, render } from 'vue'
import { Image, Play } from '../components/icons'
import type { FrameGroup } from './frameLinks'
import { cueTime } from '../core/audio'

// 时间和画面入口只属于编辑器的视图，不能进入编辑历史、剪贴板正文或 Markdown。
const KEY = new PluginKey<DecorationSet>('headingReplay')
export const HeadingReplay = Extension.create({
  name: 'headingReplay',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: KEY,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, current) {
            const next = tr.getMeta(KEY)
            if (next instanceof DecorationSet) return next
            return tr.docChanged ? DecorationSet.empty : current
          },
        },
        props: { decorations: (state) => KEY.getState(state) },
      }),
    ]
  },
})

function entry(
  pos: number,
  action: { time: number } | { first: number; count: number; active: boolean },
  activate: () => void,
) {
  const frame = 'first' in action
  const label = frame ? action.count + ' 张' : cueTime(action.time)
  return Decoration.widget(
    pos,
    () => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = frame ? 'heading-frames' : 'heading-replay'
      button.onmousedown = (e) => e.preventDefault()
      button.onclick = (e) => {
        e.stopPropagation()
        activate()
      }
      if (frame) {
        button.title = '查看关联画面'
        button.setAttribute('aria-pressed', String(action.active))
      }
      button.setAttribute('aria-label', (frame ? '查看关联画面，' : '回听 ') + label)
      render(h(frame ? Image : Play, { size: 14 }), button)
      button.append(label)
      return button
    },
    {
      key: JSON.stringify(action),
      side: frame ? -1 : 0,
      stopEvent: () => true,
      ignoreSelection: true,
      destroy: (node) => {
        if (node instanceof HTMLElement) render(null, node)
      },
    },
  )
}

export function showHeadingTimes(
  editor: Editor,
  headings: Map<HTMLElement, number>,
  jump: (time: number) => void,
  frames?: { groups: FrameGroup[]; selected?: number; show: (frame: number) => void },
) {
  const decorations: Decoration[] = []
  if (frames)
    for (const group of frames.groups) {
      const active = group.items.find((item) => item.frame === frames.selected)
      if (active) decorations.push(Decoration.inline(active.from, active.to, { class: 'frame-quote' }))
      const first = group.items[0].frame
      decorations.push(
        entry(group.pos, { first, count: group.items.length, active: !!active }, () => frames.show(first)),
      )
    }
  for (const [heading, time] of headings) {
    const pos = editor.view.posAtDOM(heading, heading.childNodes.length)
    decorations.push(entry(pos, { time }, () => jump(time)))
  }
  const { state, view } = editor
  view.dispatch(state.tr.setMeta(KEY, DecorationSet.create(state.doc, decorations)).setMeta('addToHistory', false))
}
