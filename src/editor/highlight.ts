import BaseHighlight from '@tiptap/extension-highlight'

import { isMac, shortcutLabel } from '../shell/platform'

// ⌘H 是 Mac 的“隐藏窗口”，Mac 用 ⌘D，同样只按两个键。
const highlightShortcut = isMac ? 'Ctrl+D' : 'Ctrl+H'
export const HIGHLIGHT_KEY = shortcutLabel(highlightShortcut)
export const HIGHLIGHT_ARIA_KEY = highlightShortcut.replace('Ctrl', isMac ? 'Meta' : 'Control')

// 官方分词器不接受正文里混有单个等号的高亮，保留旧笔记的写法。
export const Highlight = BaseHighlight.extend({
  addKeyboardShortcuts() {
    const key = HIGHLIGHT_ARIA_KEY.replaceAll('+', '-')
    const toggle = () => !this.editor.state.selection.empty && this.editor.commands.toggleHighlight()
    return { [key.toLowerCase()]: toggle }
  },
  markdownTokenizer: {
    name: 'highlight',
    level: 'inline',
    start: (source) => source.indexOf('=='),
    tokenize(source, _tokens, lexer) {
      const match = /^==((?:\\.|[^=\\\n]|=(?!=))+)==(?![=])/.exec(source)
      if (!match) return
      return { type: 'highlight', raw: match[0], tokens: lexer.inlineTokens(match[1]) }
    },
  },
})
