import { describe, expect, it } from 'vitest'
import { collectBodyImages, localImagePaths, mergeLabels, takeLeadingTitle } from './importNote'

describe('导入笔记', () => {
  it('开头的一级标题当标题，从正文拿掉；没有就不动', () => {
    expect(takeLeadingTitle('# 设计规则\n\n正文第一段')).toEqual({ title: '设计规则', body: '正文第一段' })
    expect(takeLeadingTitle('正文\n# 不是开头')).toEqual({ title: '', body: '正文\n# 不是开头' })
  })

  it('本机图片读出来换成占位链接，网址和读不到的保持原样', async () => {
    const body = '![图一](assets/a.png)\n\n![网图](https://x.com/b.png)\n\n![丢了](gone.png)'
    const read = async (path: string) => {
      if (path !== 'assets/a.png') throw new Error('missing')
      return new Blob(['png'], { type: 'image/png' })
    }
    const out = await collectBodyImages(body, read)
    expect(out.images).toHaveLength(1)
    expect(out.images[0].file.name).toBe('a.png')
    expect(out.body).toContain(`![图一](${out.images[0].src})`)
    expect(out.images[0].src).toMatch(/^附件\/正文图片-.*\.png$/)
    expect(out.body).toContain('![网图](https://x.com/b.png)')
    expect(out.body).toContain('![丢了](gone.png)')
  })

  it('笔记自带的标签在前，AI 补的在后，去重限量', () => {
    expect(mergeLabels(['设计', '规范'], ['规范', '图标', '色彩'], 4)).toEqual(['设计', '规范', '图标', '色彩'])
  })

  it('数出正文里的本机图片，网址和别的文件不算', () => {
    const body =
      '![a](assets/a.png)\n![b](https://x.com/b.png)\n[文档](other.md)\n![a](assets/a.png)\n![图](assets/my%20pic.svg)'
    expect(localImagePaths(body)).toEqual(['assets/a.png', 'assets/my pic.svg'])
  })

  it('按扩展名补齐导入图片的 MIME 类型，SVG 不会变空导致空白', async () => {
    const { imageMimeType } = await import('./importNote')
    expect(imageMimeType('icons/logo.svg')).toBe('image/svg+xml')
    expect(imageMimeType('a/B.JPG')).toBe('image/jpeg')
    expect(imageMimeType('a/c.png')).toBe('image/png')
    expect(imageMimeType('a/unknown.bin')).toBe('')
  })
})
