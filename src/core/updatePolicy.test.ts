import { expect, it } from 'vitest'
import { updateLevel, shouldPrompt } from './updatePolicy'

const policy = {
  version: '1.10.0',
  windows: { requiredBelow: '1.2.0', recommendedBelow: '1.10.0' },
  macos: { requiredBelow: null, recommendedBelow: null },
}

it('按平台划分最低版本，边界相等时不强制，按数字比较', () => {
  expect(updateLevel(policy, '1.1.9', '1.10.0', 'windows')).toBe('required')
  expect(updateLevel(policy, '1.2.0', '1.10.0', 'windows')).toBe('recommended')
  expect(updateLevel(policy, '1.9.0', '1.10.0', 'windows')).toBe('recommended')
  expect(updateLevel(policy, '1.1.9', '1.10.0', 'macos')).toBe('normal')
})

it('版本不匹配、阈值越界或格式错误都降级为普通更新', () => {
  expect(updateLevel(policy, '1.0.0', '1.11.0', 'windows')).toBe('normal')
  for (const requiredBelow of ['1.11.0', 'abc', '01.0.0']) {
    expect(
      updateLevel({ ...policy, windows: { ...policy.windows, requiredBelow } }, '1.0.0', '1.10.0', 'windows'),
    ).toBe('normal')
  }
})

it('稍后提醒仅作用于当前推荐版本，强制更新不受影响', () => {
  const day = 86400000
  expect(shouldPrompt('recommended', 1, day)).toBe(false)
  expect(shouldPrompt('recommended', 1, day + 1)).toBe(true)
  expect(shouldPrompt('required', 1, 2)).toBe(true)
  expect(shouldPrompt('normal', 0, day)).toBe(false)
})
