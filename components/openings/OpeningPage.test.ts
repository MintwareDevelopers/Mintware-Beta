import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('wagmi', () => ({ useAccount: () => ({ connector: undefined }) }))
vi.mock('@/components/web2/providers', () => ({ useMintwarePrivy: () => ({ login: vi.fn() }) }))
vi.mock('@/lib/web3/useMintwareIdentity', () => ({ useMintwareIdentity: () => ({ address: undefined, isConnected: false }) }))
vi.mock('./useOpening', async (original) => ({ ...await original<typeof import('./useOpening')>(), useOpening: vi.fn() }))

import { OpeningPage, FillBar } from './OpeningPage'
import { useOpening, describeOpeningProblem } from './useOpening'
import OpeningRoute from '@/app/app/(personal)/openings/[slug]/page'
import { getOpening, liveView, openingNumbers, pairPreview, type Opening } from '@/lib/openings/openings'
import { openingPrice, readOpening, type OpeningLive } from '@/lib/openings/read'

const o = getOpening('northfield-solar')!
const TOKEN = '0x79643eD8c87c9BAab5A4aaDb1c279b2Bf2395c96' as const
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as const // sorts first, as on Base Sepolia
// $0.10 per token with USDC first: raw tokens per raw USDC = 10 × 1e12 = 1e13.
const SQRT = BigInt(Math.round(Math.sqrt(1e13) * 2 ** 96)).toString()

function live(over: Partial<OpeningLive> = {}): OpeningLive {
  return {
    ok: true, block: 1, phase: 'pairing', opening: o.live!.opening, engine: '0x00000000000000000000000000000000000000e1', token: TOKEN, quote: USDC,
    cap: '100110341', total: '50000000', minFill: '20000000', walletCap: '50000000', teamTokens: (1000n * 10n ** 18n).toString(),
    team: { address: '0x00000000000000000000000000000000000000aa', committed: true, settled: false, shares: '0' },
    sqrtPriceX96: SQRT, closesAt: 2_000_000_000, unlocksAt: 0, lockSeconds: 90 * 86400, backers: 3,
    recent: [{ who: '0x1111111111111111111111111111111111111111', amount: '30000000' }],
    account: null, ...over,
  }
}
type HookState = ReturnType<typeof useOpening>
function setHook(state: Partial<HookState>) {
  vi.mocked(useOpening).mockReturnValue({
    live: null, failed: false, step: 'idle', busy: false, problem: null, hash: null, address: undefined, isConnected: false,
    pair: vi.fn(), close: vi.fn(), claim: vi.fn(), reload: vi.fn(), ...state,
  } as HookState)
}
const html = (opening: Opening = o) => renderToStaticMarkup(createElement(OpeningPage, { o: opening }))
const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;|’/g, "'").replace(/\s+/g, ' ')

beforeEach(() => setHook({}))

describe('opening price and view', () => {
  it('reads $0.10 whichever token sorts first', () => {
    expect(openingPrice(SQRT, USDC, TOKEN)).toBeCloseTo(0.1, 6)
    // Token first: raw USDC per raw token = 0.1 / 1e12 = 1e-13.
    const flipped = BigInt(Math.round(Math.sqrt(1e-13) * 2 ** 96)).toString()
    expect(openingPrice(flipped, '0xffffffffffffffffffffffffffffffffffffffff', '0x0000000000000000000000000000000000000001')).toBeCloseTo(0.1, 6)
  })
  it('turns the contract read into dollars and whole tokens', () => {
    const v = liveView(live(), 1_900_000_000)
    expect(v).toMatchObject({ phase: 'open', cap: 100.110341, matched: 50, minFill: 20, walletCap: 50, teamTokens: 1000, lockDays: 90, backers: 3, due: false, unlocksOn: null })
    expect(v.recent[0]).toEqual({ who: '0x1111…1111', amount: 30 })
  })
  it('is due at the deadline or when full', () => {
    expect(liveView(live(), 2_000_000_000).due).toBe(true)
    expect(liveView(live({ total: '100110341' }), 1).due).toBe(true)
    expect(liveView(live({ phase: 'opened' }), 2_100_000_000).due).toBe(false)
  })
  it('fill, the opening mark and the per-wallet preview', () => {
    const v = liveView(live(), 1)
    expect(openingNumbers(v).willOpen).toBe(true)
    expect(openingNumbers(v).room).toBeCloseTo(50.110341, 6)
    expect(openingNumbers(v).needFill).toBeCloseTo(20 / 100.110341)
    expect(pairPreview(v, 10)).toMatchObject({ amount: 10, usdcPart: 5, capped: false })
    expect(pairPreview(v, 10).tokenPart).toBeCloseTo(50, 3)
    expect(pairPreview(v, 80)).toMatchObject({ amount: 50, capped: true })
  })
})

describe('opening page, live', () => {
  it('says it is reading before the first read, and that it can’t reach the network when it fails', () => {
    expect(text(html())).toContain('Reading the opening from the test network')
    setHook({ failed: true })
    expect(text(html())).toContain("can't reach the test network")
  })
  it('shows the contract’s numbers and the real rules', () => {
    setHook({ live: live() })
    const t = text(html())
    expect(t).toContain('Northfield Solar is opening its market')
    expect(t).toContain('$50 of $100.11')
    expect(t).toContain('paired by 3 people')
    expect(t).toContain("the team can't leave for 90 days, and you can leave any time")
    expect(t).toContain('1%, shared by everyone in the pool')
    expect(t).toContain('Test network')
    expect(t).toContain('Example')
    expect(t).not.toMatch(/all of (its|the) trading fees|people comes in|first block|higher fee/)
  })
  it('asks to connect before pairing, then pairs', () => {
    setHook({ live: live() })
    expect(html()).toMatch(/<button[^>]*>Connect to pair<\/button>/)
    setHook({ live: live({ account: { paid: '10000000', settled: false, usdc: '40000000', allowance: '0', shares: '0', claimable: '0' } }), address: '0xabc' as `0x${string}`, isConnected: true })
    const out = html()
    expect(out).toMatch(/<button[^>]*>Pair USDC<\/button>/)
    expect(text(out)).toContain("You've paired $10 of your $50")
    expect(text(out)).toContain('You have $40 test USDC')
  })
  it('offers to open the market once pairing is over', () => {
    setHook({ live: live({ closesAt: 1 }) })
    expect(text(html())).toContain('Open the market')
    setHook({ live: live({ closesAt: 1, total: '5000000' }) })
    expect(text(html())).toContain('Close and refund')
  })
  it('offers the share after opening, and the refund after a miss', () => {
    const acct = { paid: '10000000', settled: false, usdc: '0', allowance: '0', shares: '0', claimable: '5' }
    setHook({ live: live({ phase: 'opened', unlocksAt: 2_100_000_000, account: acct }), address: '0xabc' as `0x${string}`, isConnected: true })
    expect(text(html())).toContain('Claim your share')
    setHook({ live: live({ phase: 'missed', account: acct }), address: '0xabc' as `0x${string}`, isConnected: true })
    expect(text(html())).toContain('Get your USDC back')
  })
  it('reports a problem with where the money is', () => {
    setHook({ live: live(), step: 'problem', problem: describeOpeningProblem({ shortMessage: 'reverted with WalletCapExceeded()' }) })
    const t = text(html())
    expect(t).toContain("That's over your limit")
    expect(t).toContain('Still with you')
  })
  it('avoids banned words', () => {
    setHook({ live: live() })
    const t = text(html()).toLowerCase()
    for (const w of ['guaranteed', 'savings', 'apy', 'invest', 'deposit']) expect(t).not.toContain(w)
  })
  it('back link goes to the markets page', () => {
    expect(html()).toContain('href="/app/markets"')
  })
})

describe('opening page, sample only', () => {
  it('labels sample figures and never offers to pair', () => {
    const sample: Opening = { ...o, live: undefined, sample: liveView(live(), 1) }
    const t = text(html(sample))
    expect(t).toContain('sample figures')
    expect(t).not.toContain('Pair USDC')
  })
})

describe('fill bar', () => {
  it('describes the fill and the opening mark for screen readers', () => {
    expect(renderToStaticMarkup(createElement(FillBar, { fill: 0.5, need: 0.2, met: true }))).toContain('50% paired. The market can open at 20%.')
  })
})

describe('reading the contract', () => {
  it('counts each backer once, lists the latest first, and sizes a claim', async () => {
    const values: Record<string, unknown> = {
      phase: 3, cap: 100n, total: 60n, minFill: 20n, walletCap: 50n, teamTokens: 1000n, sqrtPriceX96: 1n, closesAt: 5n, unlocksAt: 9n, lockSeconds: 7776000n,
      engine: '0x00000000000000000000000000000000000000e1', token: TOKEN, quote: USDC, paid: 30n, settled: false, communityShares: 1000n,
      team: '0x00000000000000000000000000000000000000aa', teamShares: 400n, teamCommitted: true, teamSettled: false,
    }
    const client = {
      getBlockNumber: async () => 100n,
      readContract: async ({ functionName }: { functionName: string }) => functionName === 'balanceOf' ? 7n : functionName === 'allowance' ? 0n : values[functionName],
      getLogs: async () => [
        { args: { backer: '0xa', amount: 30n }, blockNumber: 10n, logIndex: 0 },
        { args: { backer: '0xb', amount: 20n }, blockNumber: 11n, logIndex: 0 },
        { args: { backer: '0xa', amount: 10n }, blockNumber: 12n, logIndex: 0 },
      ],
    }
    const r = await readOpening(client as never, o.live!.opening, 95n, '0x0000000000000000000000000000000000000abc')
    expect(r.phase).toBe('opened')
    expect(r.backers).toBe(2)
    expect(r.recent[0]).toEqual({ who: '0xa', amount: '10' })
    expect(r.account).toMatchObject({ paid: '30', claimable: '500', shares: '7' })
  })
})

describe('opening route', () => {
  it('renders a known opening', async () => {
    const el = await OpeningRoute({ params: Promise.resolve({ slug: 'northfield-solar' }) })
    expect(text(renderToStaticMarkup(el))).toContain('is opening its market')
  })
  it('404s an unknown one', async () => {
    await expect(OpeningRoute({ params: Promise.resolve({ slug: 'nope' }) })).rejects.toThrow()
  })
})
