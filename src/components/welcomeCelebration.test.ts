// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  hasWelcomeCelebrationPlayed,
  markWelcomeCelebrationPlayed,
  resetWelcomeCelebrationPreview,
} from '../../dev/welcomeCelebration'
beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size
    },
  })
  resetWelcomeCelebrationPreview()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetWelcomeCelebrationPreview()
})
it('原型读取不消耗机会，播放记录跨模块重开保留', async () => {
  expect(hasWelcomeCelebrationPlayed()).toBe(false)
  expect(hasWelcomeCelebrationPlayed()).toBe(false)
  markWelcomeCelebrationPlayed()
  vi.resetModules()
  const reopened = await import('../../dev/welcomeCelebration')
  expect(reopened.hasWelcomeCelebrationPlayed()).toBe(true)
})
it('原型禁止持久化时仍允许首次体验，会话内不重播', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {
      throw new Error('blocked')
    },
    removeItem: () => {},
    clear: () => {},
    key: () => null,
    length: 0,
  })
  expect(hasWelcomeCelebrationPlayed()).toBe(false)
  markWelcomeCelebrationPlayed()
  expect(hasWelcomeCelebrationPlayed()).toBe(true)
})
it('原型显式重置才清除播放记录', () => {
  markWelcomeCelebrationPlayed()
  resetWelcomeCelebrationPreview()
  expect(hasWelcomeCelebrationPlayed()).toBe(false)
})
