import { describe, expect, it } from 'vitest'
import { modelText, localImagePaths, mergeLabels, takeLeadingTitle } from './importNote'

describe('导入笔记', () => {
  it('整篇 Markdown 作为文字重新整理时，不把带有收藏想法的属性区发给模型', () => {
    const body = '正文提到 collection_thought: 不应误删'
    const text = '\uFEFF---\r\ncollection_thought: |\r\n  私人想法\r\n  第二行\r\n---\r\n' + body
    expect(modelText(text)).toBe(body)
    expect(modelText(body)).toBe(body)
    expect(modelText('---\ntitle: 旧笔记\n---\n' + body)).toBe('---\ntitle: 旧笔记\n---\n' + body)
  })

  it('开头的一级标题当标题，从正文拿掉；没有就不动', () => {
    expect(takeLeadingTitle('# 设计规则\n\n正文第一段')).toEqual({ title: '设计规则', body: '正文第一段' })
    expect(takeLeadingTitle('正文\n# 不是开头')).toEqual({ title: '', body: '正文\n# 不是开头' })
  })

  it('保留标题中的井号、缩进代码和本地收藏的一级标题', () => {
    const text = '# C# ###\n\n接口规范'
    expect(takeLeadingTitle(text, true)).toEqual({ title: 'C#', body: text })
    expect(takeLeadingTitle('# C#\n\n正文')).toEqual({ title: 'C#', body: '正文' })
    const code = '    # 代码注释\n    doWork()'
    expect(takeLeadingTitle(code)).toEqual({ title: '', body: code })
  })

  it('笔记自带的标签在前，AI 补的在后，去重限量', () => {
    expect(mergeLabels(['设计', '规范'], ['规范', '图标', '色彩'], 4)).toEqual(['设计', '规范', '图标', '色彩'])
  })

  it('数出正文里的本机图片，网址和别的文件不算', () => {
    const body =
      '![a](assets/a.png)\n![b](https://x.com/b.png)\n[文档](other.md)\n![a](assets/a.png)\n![图](assets/my%20pic.svg)'
    expect(localImagePaths(body)).toEqual(['assets/a.png', 'assets/my pic.svg'])
  })

  it('合并 Obsidian 和 Markdown 图片路径，忽略代码、转义、网络图片和其他嵌入', () => {
    const body = [
      '封面 ![[assets/资料 图.png|300]] 和 ![[图二.JPG]]',
      '![重复](assets/./资料%20图.png) ![[图二.JPG|200]]',
      '![[笔记.md]] ![[视频.mp4]] ![[https://example.com/外链.png]]',
      '`![[行内.png]]` \\![[示例.png]]',
      '```md',
      '![[代码.png]]',
      '```',
    ].join('\n')
    expect(localImagePaths(body)).toEqual(['assets/资料 图.png', '图二.JPG'])
  })

  it('合并经过子目录再返回的图片路径，保留不同目录、根目录及上级目录的同名图片', () => {
    const body = [
      '![[folder/a.png]] ![](folder/sub/../a.png) ![](folder/a/b/../../a.png)',
      '![](../folder/a.png) ![](../folder/sub/%2E%2E/a.png) ![](../../folder/a.png)',
      '![](/folder/a.png) ![](other/a.png) ![](//example.com/folder/a.png)',
    ].join('\n')
    expect(localImagePaths(body)).toEqual([
      'folder/a.png',
      '../folder/a.png',
      '../../folder/a.png',
      '/folder/a.png',
      'other/a.png',
    ])
  })

  it('按扩展名补齐导入图片的 MIME 类型，SVG 不会变空导致空白', async () => {
    const { imageMimeType } = await import('./importNote')
    expect(imageMimeType('icons/logo.svg')).toBe('image/svg+xml')
    expect(imageMimeType('a/B.JPG')).toBe('image/jpeg')
    expect(imageMimeType('a/c.png')).toBe('image/png')
    expect(imageMimeType('a/unknown.bin')).toBe('')
  })
})
it('发给模型的副本隐藏本地链接、图片和引用路径，保留网址', () => {
  const copy = modelText(
    '![图](C:\\Users\\private\\a.png)\n[资料](file:///Users/private/book.pdf)\n![图][a]\n\n[a]: /Users/private/p.png\n\n[网页](https://example.com)',
  )
  expect(copy).not.toContain('private')
  expect(copy).toContain('https://example.com')
  expect(modelText('看 ![[私人/2026/病历.png|300]] 和 ![[图.png]]')).toBe('看 ![[病历.png|300]] 和 ![[图.png]]')
})

it('只隐藏 HTML 内的本机地址，不改正文同名参数或网页地址', () => {
  const text =
    '代码示例：src=demo\n\n<a href="https://example.com"><img height="100" SRC="私密目录/a.png" srcset="私密目录/b.png 2x"></a>'
  const copy = modelText(text)
  expect(copy).not.toContain('私密目录')
  expect(copy).toContain('https://example.com')
  expect(copy).toContain('src=demo')
})
