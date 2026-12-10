// 流程图（```mermaid 代码块）：平时显示画好的图，光标进到块里时下方出现文字可直接改，改完图跟着更新。
// 文件里仍是原来的代码块，Typora、Obsidian 照样认得
import CodeBlock from '@tiptap/extension-code-block'
import type { Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import type Mermaid from 'mermaid'

let mermaidReady: Promise<typeof Mermaid> | undefined
let renderCount = 0

/** 画图库约 2 MB，用到流程图时才加载 */
function loadMermaid() {
  mermaidReady ??= import('mermaid').then(({ default: mermaid }) => mermaid)
  return mermaidReady.then((mermaid) => {
    // 配色跟着软件的深浅色走，每次画图前按当前模式设一次；关闭自带报错图，避免往 body 塞残留节点
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      theme: darkScheme?.matches ? 'dark' : 'neutral',
      fontFamily: 'inherit',
    })
    return mermaid
  })
}

const darkScheme = window.matchMedia?.('(prefers-color-scheme: dark)')

const isMermaid = (node: PmNode) => node.attrs.language === 'mermaid'

export const MermaidCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('div')
      const preview = document.createElement('div')
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      preview.className = 'mermaid-preview'
      preview.contentEditable = 'false'
      pre.append(code)
      dom.append(preview, pre)
      let current = node
      let drawn = ''
      let timer: number | undefined
      let disposed = false

      const draw = (force = false) => {
        if (disposed || !isMermaid(current)) return
        const text = current.textContent.trim()
        if (text === drawn && !force) return
        drawn = text
        if (!text) {
          preview.replaceChildren()
          return
        }
        const id = `mermaid-${++renderCount}`
        loadMermaid()
          .then((mermaid) => mermaid.render(id, text))
          .then(({ svg }) => {
            if (disposed || drawn !== text || !isMermaid(current)) return
            preview.innerHTML = svg
            preview.classList.remove('mermaid-error')
          })
          .catch(() => {
            document.getElementById(id)?.remove()
            document.getElementById(`d${id}`)?.remove()
            if (disposed || drawn !== text || !isMermaid(current)) return
            preview.textContent = '流程图有语法错误，图没有更新。'
            preview.classList.add('mermaid-error')
          })
      }

      const apply = () => {
        const mermaid = isMermaid(current)
        dom.classList.toggle('mermaid-block', mermaid)
        dom.classList.toggle('code-block', !mermaid)
        dom.dataset.lang = !mermaid && current.attrs.language ? current.attrs.language : ''
        code.className = current.attrs.language ? `language-${current.attrs.language}` : ''
        preview.hidden = !mermaid
        if (mermaid) {
          window.clearTimeout(timer)
          timer = window.setTimeout(draw, drawn ? 400 : 0)
        }
      }

      // 光标在块里时显示文字；点图片也进入编辑
      const syncEditing = ({ editor: e }: { editor: Editor }) => {
        const pos = typeof getPos === 'function' ? getPos() : undefined
        if (pos === undefined) return
        const { from, to } = e.state.selection
        dom.classList.toggle('is-editing', e.isEditable && e.isFocused && from > pos && to < pos + current.nodeSize)
      }
      preview.addEventListener('mousedown', (event) => {
        const pos = typeof getPos === 'function' ? getPos() : undefined
        if (!editor.isEditable || pos === undefined || !isMermaid(current)) return
        event.preventDefault()
        editor
          .chain()
          .focus()
          .setTextSelection(pos + 1 + current.textContent.length)
          .run()
      })
      editor.on('selectionUpdate', syncEditing)
      const redraw = () => isMermaid(current) && draw(true)
      darkScheme?.addEventListener('change', redraw)
      editor.on('focus', syncEditing)
      editor.on('blur', syncEditing)
      apply()
      // 块被重画（比如加了装饰）时新建的视图也要按当前光标显示
      queueMicrotask(() => syncEditing({ editor }))

      return {
        dom,
        contentDOM: code,
        update(updated) {
          if (updated.type !== current.type) return false
          current = updated
          apply()
          return true
        },
        ignoreMutation: (mutation) => preview.contains(mutation.target),
        destroy() {
          disposed = true
          window.clearTimeout(timer)
          editor.off('selectionUpdate', syncEditing)
          darkScheme?.removeEventListener('change', redraw)
          editor.off('focus', syncEditing)
          editor.off('blur', syncEditing)
        },
      }
    }
  },
})
