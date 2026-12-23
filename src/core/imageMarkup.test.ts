import { expect, it } from 'vitest'
import { readImageHtml } from './imageMarkup'

it('图片说明里有损坏的字符时照常识别，不中断打开笔记', () => {
  expect(readImageHtml('<img src="a.png" alt="图\uDC00\uDC00说明" width="300">')).toMatchObject({
    src: 'a.png',
    width: 300,
  })
})
