import { describe, expect, it } from 'vitest'
import type { OpeningView } from '@/lib/openings/openings'
import type { OpeningLive } from '@/lib/openings/read'
import { openingNext } from './next'

const view: OpeningView = { phase: 'open', price: 0.1, teamTokens: 1000, cap: 100.11, matched: 5, backers: 1, minFill: 20, walletCap: 50,
  lockDays: 90, closesAt: 1_798_222_644, closesOn: '25 Dec 2026', unlocksOn: null, due: false, recent: [] }
const acct = (o: Partial<NonNullable<OpeningLive['account']>> = {}): NonNullable<OpeningLive['account']> =>
  ({ paid: '5000000', settled: false, usdc: '0', allowance: '0', shares: '0', claimable: '0', ...o })

describe('what happens next for an opening holder', () => {
  it('says nothing for a wallet with nothing in it', () => {
    expect(openingNext(view, null)).toBeNull()
    expect(openingNext(view, acct({ paid: '0' }))).toBeNull()
  })
  it('while pairing: the date, the minimum, and both outcomes', () => {
    const n = openingNext(view, acct())!
    expect(n.headline).toBe('Pairing is open until 25 Dec 2026')
    expect(n.detail).toContain('$5')
    expect(n.detail).toContain('$20')
    expect(n.detail).toContain('you get your USDC back')
    expect(n.action).toBeUndefined()
  })
  it('while pairing past the minimum: it will open', () => {
    expect(openingNext({ ...view, matched: 25 }, acct())!.detail).toContain('it opens at the close')
  })
  it('once due: anyone can close it, including them', () => {
    expect(openingNext({ ...view, due: true }, acct())).toMatchObject({ headline: 'Pairing has ended', action: 'close' })
    expect(openingNext({ ...view, due: true }, acct())!.detail).toContain('take your $5 back')
    expect(openingNext({ ...view, due: true, matched: 25 }, acct())!.detail).toContain('claim your share')
  })
  it('after it opens: claim, then holding shares', () => {
    expect(openingNext({ ...view, phase: 'opened' }, acct())).toMatchObject({ action: 'claim' })
    const held = openingNext({ ...view, phase: 'opened' }, acct({ settled: true, shares: '2500000000000000000' }))!
    expect(held.headline).toBe('You hold shares in this market')
    expect(held.detail).toContain('2.5 shares')
    expect(held.action).toBe('take_out')
  })
  it('after it misses: refund, then nothing', () => {
    expect(openingNext({ ...view, phase: 'missed' }, acct())).toMatchObject({ action: 'refund' })
    expect(openingNext({ ...view, phase: 'missed' }, acct({ settled: true }))).toBeNull()
  })
  it('never uses banned words', () => {
    const all = [openingNext(view, acct()), openingNext({ ...view, due: true }, acct()), openingNext({ ...view, phase: 'opened' }, acct()),
      openingNext({ ...view, phase: 'missed' }, acct()), openingNext({ ...view, phase: 'opened' }, acct({ settled: true, shares: '1' }))]
    for (const n of all) expect(`${n!.headline} ${n!.detail}`).not.toMatch(/invest|deposit|savings|guarantee|APY/i)
  })
})
