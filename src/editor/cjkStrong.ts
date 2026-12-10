import { Extension } from '@tiptap/core'

/**
 * 中文加粗：Markdown 标准规定 ** 紧挨标点时（如 为**「不可用」**——）不算加粗，那是给英文定的规则。
 * Typora、Obsidian 都放宽了，这里也放宽：成对的 ** 中间不以空白开头结尾，就算加粗。
 * 只认读入，写出仍是原样的 **，文件内容不变。
 */
export const CjkStrong = Extension.create({
  name: 'cjkStrong',
  markdownTokenizer: {
    name: 'strong',
    level: 'inline',
    start: (source) => source.indexOf('**'),
    tokenize(source, _tokens, lexer) {
      const match = /^\*\*(?![\s*])((?:\\.|[^*\\\n]|\*(?!\*))+?)(?<![\s\\])\*\*(?!\*)/.exec(source)
      if (!match) return
      return { type: 'strong', raw: match[0], text: match[1], tokens: lexer.inlineTokens(match[1]) }
    },
  },
})
