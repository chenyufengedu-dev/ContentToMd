import { expect, it } from 'vitest'
import { ShellError } from './errors'
import { describeForLog } from './logText'

it('日志只留错误类型和代码位置，去掉正文、文件名、路径和密钥', () => {
  const error = new TypeError(
    `Unexpected token '我' in "我的日记.md" at /Users/me/Vault/日记.md https://api.example.com/v1?k=1 sk-abcdefghijklmnopqrstuvwxyz0123 正文内容`,
  )
  error.stack = `TypeError: 私密正文\n    at saveNote (http://tauri.localhost/assets/index-abc.js:12:34)\nload@tauri://localhost/assets/index-abc.js:5:6`
  const text = describeForLog(error)
  expect(text).toContain('TypeError')
  expect(text).toContain('saveNote index-abc.js:12:34')
  expect(text).toContain('load index-abc.js:5:6')
  for (const secret of ['我', '日记', 'Users', 'Vault', 'example', 'sk-', '正文']) expect(text).not.toContain(secret)
  expect(describeForLog('无法写入“/a/b.md”：没有权限')).not.toMatch(/b\.md|写入/)
})

it('英文文件名和短密钥也不留下，系统错误编号保留', () => {
  for (const message of ['Cannot open secret plan.docx', 'bad key sk-abc123 rejected', 'key abc.def123 (os error 5)']) {
    const error = new Error(message)
    error.stack = `Error: ${message}\n    at open (http://tauri.localhost/assets/index-abc.js:1:2)`
    expect(describeForLog(error).replace(' os error 5', '')).toBe('Error | open index-abc.js:1:2')
    expect(describeForLog(message)).toBe(message.includes('os error') ? 'string os error 5' : 'string')
  }
})

it('外壳返回的系统编号在第二行也能记下，原文混在堆栈里时不当成代码位置', () => {
  expect(describeForLog(new ShellError('无法写入“甲.md”\n拒绝访问。 (os error 5)'))).toMatch(/^Error os error 5( \||$)/)
  const error = new Error('bad file secret-plan.ts:12\nsecond-secret.ts:3')
  error.stack = `Error: ${error.message}\n    at open (http://tauri.localhost/assets/index-abc.js:1:2)`
  expect(describeForLog(error)).toBe('Error | open index-abc.js:1:2')
})
