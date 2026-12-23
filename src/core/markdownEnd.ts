/**
 * 去掉 Markdown 末尾多余的空格和空行。
 * 最后一行是空的编号或待办项时留下一个空格：「2. 」「- [ ] 」靠它辨认，去掉就变成普通文字了
 */
export function trimMarkdownEnd(md: string): string {
  const text = md.trimEnd()
  const emptyItem = /(?:^|\n)[ \t]*(?:\w+[.)]|[-+*] \[[ xX]\])$/.test(text)
  return emptyItem && md[text.length] === ' ' ? `${text} ` : text
}
