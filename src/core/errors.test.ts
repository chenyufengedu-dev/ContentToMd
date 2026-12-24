import { expect, it } from 'vitest'
import { AppError, describeError } from './errors'

it('余额不足按错误码明确提示服务商充值，不依赖服务返回文字', () => {
  expect(describeError(new AppError('balance', '旧提示', 'HTTP 402'), 'DeepSeek')).toEqual({
    code: 'balance',
    message: 'DeepSeek 账户余额不足，请先充值。',
    detail: 'HTTP 402',
  })
  expect(describeError(new AppError('balance', '旧提示'), '硅基流动').message).toBe('硅基流动 账户余额不足，请先充值。')
})

it('网络失败保留错误码及提示，不误报余额不足', () => {
  expect(describeError(new AppError('network', '原提示'), 'DeepSeek')).toEqual({
    code: 'network',
    message: '原提示',
    detail: undefined,
  })
})

it('知道是哪家服务商时，密钥无效写出名字；不知道时保留原提示', () => {
  const error = new AppError('auth', '原提示', 'HTTP 401')
  expect(describeError(error, 'DeepSeek')).toEqual({
    code: 'auth',
    message: 'DeepSeek 密钥无效，请检查后重新填写。',
    detail: 'HTTP 401',
  })
  expect(describeError(error).message).toBe('原提示')
})
