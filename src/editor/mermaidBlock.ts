// 流程图（```mermaid 代码块）：平时显示画好的图，光标进到块里时下方出现文字可直接改，改完图跟着更新。
// 文件里仍是原来的代码块，Typora、Obsidian 照样认得
import CodeBlock from '@tiptap/extension-code-block'
import type { Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, type EditorState } from '@tiptap/pm/state'
import type Mermaid from 'mermaid'

let mermaidReady: Promise<typeof Mermaid> | undefined
let renderQueue: Promise<unknown> = Promise.resolve()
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

/** 同一篇笔记有多张流程图时按顺序渲染，避免并发争抢 Mermaid 内部全局状态 */
function renderMermaid(id: string, text: string) {
  const run = renderQueue.then(async () => {
    const mermaid = await loadMermaid()
    return mermaid.render(id, text)
  })
  renderQueue = run.catch(() => {})
  return run
}

const darkScheme = window.matchMedia?.('(prefers-color-scheme: dark)')

const isMermaid = (node: PmNode) => node.attrs.language === 'mermaid'

const isInsideCode = (state: EditorState) => {
  const { $from, $to } = state.selection
  if ($from.parent.type.name === 'codeBlock' && $to.parent.type.name === 'codeBlock') return true
  const mark = state.schema.marks.code
  if (!mark) return false
  if (state.storedMarks) return mark.isInSet(state.storedMarks) !== undefined
  return (
    mark.isInSet($from.marks()) !== undefined &&
    ($from.pos === $to.pos || state.doc.rangeHasMark($from.pos, $to.pos, mark))
  )
}

const RAW_CODE_KEYS = new Set(['"', "'", '-'])

export const MermaidCodeBlock = CodeBlock.extend({
  // 官方只认顶格的 ```，前面有空格（列表里很常见）就当没有这一块，一保存代码就丢了
  parseMarkdown(token, helpers) {
    return this.parent?.({ ...token, raw: token.raw?.trimStart() }, helpers) ?? []
  },
  // 代码里自己有 ``` 时，外面要用更长的一圈，不然重新打开会从里面断成几块
  renderMarkdown(node, helpers, ctx) {
    const text = node.content ? helpers.renderChildren(node.content) : ''
    const longest = Math.max(0, ...(text.match(/^[ \t]*`{3,}/gm) ?? []).map((run) => run.trim().length))
    if (!longest) return this.parent?.(node, helpers, ctx) ?? ''
    const fence = '`'.repeat(longest + 1)
    return `${fence}${node.attrs?.language ?? ''}\n${text}\n${fence}`
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        props: {
          // macOS 网页内核会在代码块里把直引号和双连字符替换成弯引号和破折号，命令无法直接运行
          handleKeyDown(view, event) {
            if (
              event.isComposing ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              !RAW_CODE_KEYS.has(event.key) ||
              !isInsideCode(view.state)
            )
              return false
            event.preventDefault()
            view.dispatch(view.state.tr.insertText(event.key))
            return true
          },
          handleDOMEvents: {
            beforeinput(view, event) {
              if (event.inputType === 'insertReplacementText' && isInsideCode(view.state)) {
                event.preventDefault()
                return true
              }
              return false
            },
          },
        },
      }),
    ]
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('div')
      const preview = document.createElement('div')
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      for (const el of [pre, code]) {
        el.setAttribute('spellcheck', 'false')
        el.setAttribute('autocorrect', 'off')
        el.setAttribute('autocapitalize', 'off')
      }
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
        renderMermaid(id, text)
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
        if (disposed) return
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
        // 只把 code 内部文字变化和选区变化交给编辑器；外框类名、data-lang、code 类名和预览区改动一律忽略，避免触发反复重建死循环
        ignoreMutation: (mutation) => {
          if (mutation.type === 'selection') return false
          if (mutation.target === code && mutation.type === 'attributes') return true
          return !code.contains(mutation.target)
        },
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
