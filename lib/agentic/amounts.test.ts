import { expect, it } from 'vitest'
import { displayAmount, formatTokenAmount } from './amounts'

it('formats token amounts without losing precision or rounding nonzero dust to zero', () => {
  expect(formatTokenAmount('3000000', 6, 'USDC')).toBe('3.00 USDC')
  expect(formatTokenAmount('13600000000000000', 18, 'WETH')).toBe('0.0136 WETH')
  expect(formatTokenAmount(1n, 18, 'WETH')).toBe('0.000000000000000001 WETH')
  expect(formatTokenAmount('9007199254740993000001', 6, 'USDC')).toBe(
    '9007199254740993.000001 USDC',
  )
  expect(formatTokenAmount('-1234567', 6, 'USDC')).toBe('-1.234567 USDC')
  expect(formatTokenAmount('0', 6, 'USDC')).toBe('0.00 USDC')
  expect(formatTokenAmount('3', 0, 'UNIT')).toBe('3 UNIT')
})

it('does not invent a ticker for unknown chains or tokens', () => {
  const token = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
  expect(displayAmount(84532, { token, decimals: 6, amount: '3000000' })).toBe('3.00 USDC')
  expect(displayAmount(1, { token, decimals: 6, amount: '3000000' })).toBe(`3.00 ${token}`)
  expect(() => formatTokenAmount('1.5', 6, 'USDC')).toThrow('invalid_token_amount')
  expect(() => formatTokenAmount('1', -1, 'USDC')).toThrow('invalid_token_decimals')
})
