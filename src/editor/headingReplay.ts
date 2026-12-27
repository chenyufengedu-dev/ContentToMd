import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { h, render } from 'vue'
import { Play } from '../components/icons'
import { cueTime } from '../core/audio'

// 时间入口只属于编辑器的视图，不能进入编辑历史、剪贴板正文或 Markdown。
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

export function showHeadingTimes(editor: Editor, headings: Map<HTMLElement, number>, jump: (time: number) => void) {
  const decorations: Decoration[] = []
  for (const [heading, time] of headings) {
    const pos = editor.view.posAtDOM(heading, heading.childNodes.length)
    decorations.push(
      Decoration.widget(
        pos,
        () => {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'heading-replay'
          button.setAttribute('aria-label', '回听 ' + cueTime(time))
          button.onmousedown = (e) => e.preventDefault()
          button.onclick = (e) => {
            e.stopPropagation()
            jump(time)
          }
          render(h(Play, { size: 14 }), button)
          button.append(cueTime(time))
          return button
        },
        {
          key: String(time),
          stopEvent: () => true,
          ignoreSelection: true,
          destroy: (node) => {
            if (node instanceof HTMLElement) render(null, node)
          },
        },
      ),
    )
  }
  const { state, view } = editor
  view.dispatch(state.tr.setMeta(KEY, DecorationSet.create(state.doc, decorations)).setMeta('addToHistory', false))
}
