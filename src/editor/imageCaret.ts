// 光标挨着正文图片且没有紧邻文字时，自己画一根不占宽度、和图片本体一样高的闪烁光标。
// Chrome 在两张图之间、行首图前、行尾图后画不出光标或容易被图片盖住；
// 做法同 ProseMirror 官方的 gapcursor：这些位置由编辑器自己画，同时藏起浏览器的光标；
// 挨着普通文字时仍用浏览器原生光标，不影响正常打字和输入法
import { Extension } from '@tiptap/core'
import { Plugin, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

function hasVisibleText(node: { isText: boolean; text?: string } | null | undefined): boolean {
  return Boolean(node?.isText && /\S/.test(node.text ?? ''))
}

function besideImage(state: EditorState) {
  const { selection } = state
  if (!selection.empty) return null
  const { nodeBefore, nodeAfter } = selection.$from
  if (nodeBefore?.type.name === 'image' && !hasVisibleText(nodeAfter)) return { pos: selection.from, after: true }
  if (nodeAfter?.type.name === 'image' && !hasVisibleText(nodeBefore)) return { pos: selection.from, after: false }
  return null
}

export const ImageCaret = Extension.create({
  name: 'imageCaret',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          attributes: (state): Record<string, string> => (besideImage(state) ? { class: 'hide-native-caret' } : {}),
          decorations(state) {
            const spot = besideImage(state)
            if (!spot) return null
            const caret = Decoration.widget(
              spot.pos,
              (view) => {
                const el = document.createElement('span')
                el.className = 'image-caret'
                // 只量图片或失效灰格子本体（.pic-crop），不把下方「删除图片」按钮的高度算进去
                const dom = view.nodeDOM(spot.after ? spot.pos - 1 : spot.pos)
                // 撤销等操作重画到一半时，这个位置可能还是文字，量不了高度就用默认高度
                const image = dom instanceof HTMLElement ? dom : null
                const box = image?.querySelector<HTMLElement>('.pic-crop') ?? image
                if (box?.offsetHeight) el.style.height = `${box.offsetHeight}px`
                return el
              },
              { side: spot.after ? -1 : 1, key: `image-caret-${spot.pos}`, ignoreSelection: true },
            )
            return DecorationSet.create(state.doc, [caret])
          },
        },
      }),
    ]
  },
})
