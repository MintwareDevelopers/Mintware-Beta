// Regression for self-audit PLATFORM-02: stale quotes must never be published or executed.
import { describe, expect, it } from 'vitest'
import { createRequestGate, makeQuoteSnapshot, quoteStaleReason, sameQuoteSnapshot, toWeiDecimal } from './quoteSnapshot'

const base = makeQuoteSnapshot({
  chainId: 8453,
  sellToken: '0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa',
  buyToken: '0xBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbbBBBBbbbb',
  sellAmountWei: '1000000',
  taker: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC',
  slippagePercent: 0.5,
  feeBps: 50,
})

describe('request gate', () => {
  it('drops a slow older response that resolves after a newer one', async () => {
    const gate = createRequestGate()
    let published: string | null = null
    const run = async (label: string, delay: number) => {
      const id = gate.begin()
      await new Promise((r) => setTimeout(r, delay))
      if (gate.isCurrent(id)) published = label
    }
    const slowOld = run('old', 30)
    const fastNew = run('new', 5)
    await Promise.all([slowOld, fastNew])
    expect(published).toBe('new')
  })

  it('invalidate() retires the in-flight request (unmount / inputs cleared)', () => {
    const gate = createRequestGate()
    const id = gate.begin()
    gate.invalidate()
    expect(gate.isCurrent(id)).toBe(false)
  })
})

describe('snapshot comparison', () => {
  it('is address-case-insensitive and sensitive to every trade input', () => {
    expect(sameQuoteSnapshot(base, { ...base, sellToken: base.sellToken.toUpperCase().replace('0X', '0x') })).toBe(true)
    for (const change of [
      { chainId: 1 }, { sellToken: '0x' + '1'.repeat(40) }, { buyToken: '0x' + '2'.repeat(40) },
      { sellAmountWei: '1000001' }, { taker: '0x' + '3'.repeat(40) }, { slippagePercent: 1 }, { feeBps: 10 },
    ]) expect(sameQuoteSnapshot(base, { ...base, ...change })).toBe(false)
    expect(sameQuoteSnapshot(null, base)).toBe(false)
  })
})

describe('quoteStaleReason (execution guard)', () => {
  const ok = { quoteSnapshot: base, current: base, account: base.taker, walletChainId: 8453, txChainId: 8453 }
  it('passes only when inputs, account, wallet chain and tx chain all match', () => {
    expect(quoteStaleReason(ok)).toBeNull()
  })
  it('refuses changed inputs, account, chain, tx chain or amount', () => {
    expect(quoteStaleReason({ ...ok, current: { ...base, sellAmountWei: '2' } })).toBe('inputs_changed')
    expect(quoteStaleReason({ ...ok, current: null })).toBe('inputs_changed')
    expect(quoteStaleReason({ ...ok, account: '0x' + '9'.repeat(40) })).toBe('account_changed')
    expect(quoteStaleReason({ ...ok, walletChainId: 1 })).toBe('chain_changed')
    expect(quoteStaleReason({ ...ok, txChainId: 1 })).toBe('tx_chain_mismatch')
    expect(quoteStaleReason({ ...ok, txChainId: null, amountIn: '5' })).toBe('amount_mismatch')
    expect(quoteStaleReason({ ...ok, quoteSnapshot: null })).toBe('no_snapshot')
  })
})

describe('toWeiDecimal', () => {
  it('matches the previous toWei for 6 and 18 decimals', () => {
    expect(toWeiDecimal('1.5', 6)).toBe('1500000')
    expect(toWeiDecimal('0.000000000000000001', 18)).toBe('1')
    expect(toWeiDecimal('2', 18)).toBe('2000000000000000000')
  })
})
