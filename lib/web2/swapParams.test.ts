import { describe, expect, it } from 'vitest'
import { approvalAmounts, slippagePercent } from './swapParams'

const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', usdt = '0xdAC17F958D2ee523a2206206994597C13D831ec7'

describe('swap parameters', () => {
  it('approves exactly the amount sold, in base units', () => {
    expect(approvalAmounts({ chainId: 8453, token: usdc, sellAmountBase: '25000000', allowance: 0n })).toEqual([25_000_000n])
  })
  it('sends no approval when the allowance already covers the sale', () => {
    expect(approvalAmounts({ chainId: 8453, token: usdc, sellAmountBase: '25000000', allowance: 25_000_000n })).toEqual([])
  })
  it('clears a leftover Ethereum USDT allowance first', () => {
    expect(approvalAmounts({ chainId: 1, token: usdt, sellAmountBase: '200', allowance: 100n })).toEqual([0n, 200n])
    expect(approvalAmounts({ chainId: 8453, token: usdc, sellAmountBase: '200', allowance: 100n })).toEqual([200n])
  })
  it('uses a typed tolerance, else the preset, and rejects unusable values', () => {
    expect(slippagePercent('', 0.5)).toBe(0.5)
    expect(slippagePercent('1.5', 0.5)).toBe(1.5)
    for (const bad of ['0', '-1', '50', 'abc']) expect(slippagePercent(bad, 0.5)).toBeNull()
  })
})
