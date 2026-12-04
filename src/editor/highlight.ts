import BaseHighlight from '@tiptap/extension-highlight'

export const HIGHLIGHT_KEY = 'Ctrl+H'

// 官方分词器不接受正文里混有单个等号的高亮，保留旧笔记的写法。
export const Highlight = BaseHighlight.extend({
  addKeyboardShortcuts() {
    return {
      [HIGHLIGHT_KEY.replace('+', '-').toLowerCase()]: () =>
        !this.editor.state.selection.empty && this.editor.commands.toggleHighlight(),
    }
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
