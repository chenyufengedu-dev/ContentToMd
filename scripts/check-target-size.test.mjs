import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { targetBytes, sizeReport } from './check-target-size.mjs'

test('统计编译目录时硬链接只算一次，不进入目录链接', (t) => {
  const root = mkdtempSync('.target-size-')
  t.after(() => rmSync(root, { recursive: true }))
  const target = join(root, 'target')
  assert.equal(targetBytes(target), 0)
  mkdirSync(join(target, 'debug'), { recursive: true })
  writeFileSync(join(target, 'debug', 'a'), 'abc')
  linkSync(join(target, 'debug', 'a'), join(target, 'b'))
  writeFileSync(join(target, 'c'), 'xyz')
  mkdirSync(join(root, 'outside'))
  writeFileSync(join(root, 'outside', 'other'), 'ignored')
  symlinkSync(resolve(root, 'outside'), join(target, 'link'), 'junction')
  assert.equal(targetBytes(target), 6)
  assert.equal(targetBytes(join(target, 'link')), 0)
})

test('10 GiB 起提醒，超过 15 GiB 才建议清理', () => {
  const gib = 1024 ** 3
  assert.doesNotMatch(sizeReport(10 * gib - 1), /提醒|建议/)
  assert.match(sizeReport(10 * gib), /提醒/)
  assert.match(sizeReport(15 * gib), /提醒/)
  assert.match(sizeReport(15 * gib + 1), /建议.*清理/)
})
