import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { describeProblem, RevertedError } from '@/lib/earn/problem'
import { jobStore, isMoving } from './job'
import type { MarketState } from './useMarket'

const list = vi.hoisted(() => ({ positions: [] as unknown[], markets: [] as unknown[], partial: false }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement('a', { href }, children as string) }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => '/app/portfolio' }))
vi.mock('wagmi', () => ({ useAccount: () => ({}) }))
vi.mock('@/lib/web3/useMintwareIdentity', () => ({ useMintwareIdentity: () => ({ address: '0x' + '44'.repeat(20), isConnected: true }) }))
vi.mock('@/components/web2/providers', () => ({ useMintwarePrivy: () => ({ login: vi.fn() }) }))
vi.mock('./useEarn', async (o) => ({ ...await o<typeof import('./useEarn')>(), usePositions: () => ({ state: 'ok', data: list.positions, partial: list.partial, reload() {} }), useMarkets: () => ({ state: 'ok', data: list.markets, reload() {} }), useIdle: () => ({ state: 'ok', data: [] }) }))
import { Panel } from './MarketDetail'
import { EarnPortfolio } from './EarnPortfolio'

const base = {
  step: 'idle', isConnected: true, metaState: 'ok', posState: 'ok', canDeposit: true, canWithdraw: true, amount: '', pct: 100, hasPos: true, quote: 'USDC', name: 'Ether', quoteDecimals: 6,
  wallet: { dollars: 50_000_000n, gas: 1n }, testMoney: null, lending: null, lends: false, explorer: 'https://x', review: null, pending: null, problem: null, result: null,
  fmt: (a: bigint) => (Number(a) / 1e6).toFixed(2), fmtPaired: (a: bigint) => (Number(a) / 1e18).toString(), reset() {}, loadMeta() {},
} as unknown as MarketState
const panel = (patch: object, closed = false) => renderToStaticMarkup(createElement(Panel, { m: { ...base, ...patch } as MarketState, closed }))
beforeEach(() => { jobStore.clear(); list.positions = []; list.markets = []; list.partial = false })

it('a retired market takes no new money but can still be taken out of', () => {
  const html = panel({ canDeposit: false }, true)
  expect(html).toContain('How much of it?')
  expect(html).toContain('>Review</button>')
})
it('refuses more than the wallet holds', () => {
  expect(panel({ amount: '60' })).toMatch(/disabled=""[^>]*>More than you have/)
  expect(panel({ amount: '50' })).toContain('>Review</button>')
})
it('shows both tokens on the way out, and says when only part came back', () => {
  const result = { kind: 'withdraw', hash: '0x1', quote: 1_500_000n, paired: 10n ** 15n, partial: true }
  const html = panel({ step: 'done', result })
  expect(html).toContain('Part of it is out')
  expect(html).toContain('You got USDC')
  expect(html).toContain('You got Ether')
  expect(html).toContain('still yours')
})
it('a missing history entry never reads as a failed move', () => {
  const html = panel({ step: 'record_failed', result: { kind: 'deposit', hash: '0x1', quote: 1_000_000n, paired: 0n, partial: false } })
  expect(html).toContain('It’s working')
  expect(html).toContain('Your money is fine')
})
it('says where the money is first when a move is stopped', () => {
  const html = panel({ step: 'problem', problem: describeProblem(new RevertedError()) })
  expect(html.indexOf('Still with you')).toBeLessThan(html.indexOf('so it was stopped'))
  expect(html).toContain('kept its small fee')
})
it('tracks one move at a time, and only its own updates count', () => {
  const id = jobStore.start({ kind: 'in', label: '5 USDC', market: 'Ether', href: '/x', phase: 'sending' })
  expect(isMoving(jobStore.get())).toBe(true)
  jobStore.set(id, { phase: 'done' })
  expect(isMoving(jobStore.get())).toBe(false)
  jobStore.set(id + 1, { phase: 'problem' })
  expect(jobStore.get()?.phase).toBe('done')
})
it('MW-05: a holding whose value can’t be read stays listed, readable and manageable', () => {
  const pool = '0x' + 'ab'.repeat(32), engine = '0x' + '11'.repeat(20)
  list.positions = [{ poolAddress: pool, marketEngine: engine, pairLabel: 'WETH / USDC', chainId: 84532, shares: '2000000000000000000', positionValueAtomic: null, live: false }]
  list.markets = [{ poolAddress: pool, chainId: 84532, quoteDecimals: 6, quoteSymbol: 'USDC' }]
  const html = renderToStaticMarkup(createElement(EarnPortfolio))
  expect(html).toContain('Value unavailable')
  expect(html).toContain('2 shares')
  expect(html).toContain('less than the full amount')
  expect(html).toContain('you can still take yours out')
  expect(html).toContain(`pm=${engine}`)
})
it('never shows $0 when a market couldn’t be checked', () => {
  list.partial = true
  const html = renderToStaticMarkup(createElement(EarnPortfolio))
  expect(html).toContain('We couldn’t check every market')
  expect(html).not.toContain('$0')
})

it('names the maker of the test dollars when another test token has the same name', () => {
  const html = panel({ testMoney: { mint: true, faucet: '0x1', maker: 'Aave', gas: 'https://g' }, wallet: { dollars: 0n, gas: 1n } })
  expect(html).toContain('This market uses Aave’s test USDC')
  expect(html).toContain('Get 1,000 test USDC')
})
it('says a market earns from lending only when it does', () => {
  expect(panel({})).not.toContain('lending')
  expect(panel({ lends: true, lending: { venue: 'Aave', lentQuote: 1, ratePct: 0.05 } })).toContain('Trading fees and lending')
})
