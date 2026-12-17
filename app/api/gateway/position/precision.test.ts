// The database answers the way the real one does: a numeric column comes back as a JSON number (losing digits,
// and unreadable as a BigInt from 1e21) unless the query asks for it as text.
import { beforeEach, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({ shares: '0', stored: '0', usdc: '0' }))
const A = (n: string) => '0x' + n.repeat(20), POOL = '0x' + 'ab'.repeat(32)
vi.mock('@/lib/gateway/marketEngine', () => ({
  marketEngineConfigForPool: async () => ({ chainId: 84532, rpcUrl: 'https://rpc.test', defaultEngine: null }),
  resolveMarketEngine: async () => ({ poolAddress: POOL, chainId: 84532, engineAddress: A('11'), quoteAsset: A('22'), token0: A('33'), token1: A('22'), verified: true, source: 'registry', live: true }),
}))
vi.mock('@/lib/gateway/chain', () => ({ marketEnginePublicClient: () => ({ readContract: async ({ functionName }: { functionName: string }) => functionName === 'totalNav' ? BigInt(s.usdc) : BigInt(s.shares) }) }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ from: () => ({ select: (cols: string) => {
  const num = (c: string, v: string) => cols.includes(`${c}::text`) ? v : Number(v)
  const data = [{ action: 'deposit', shares_atomic: num('shares_atomic', s.stored), amount0_atomic: num('amount0_atomic', '0'), amount1_atomic: num('amount1_atomic', s.usdc), block_number: num('block_number', '72713000'), transaction_index: 1 }]
  const q = { eq: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(ok) }
  return q
} }) }) }))
const read = async () => { const { GET } = await import('./route'); const u = `https://mw.test/api/gateway/position?pool=${POOL}&address=${A('44')}`; const r = new Request(u); (r as unknown as { nextUrl: URL }).nextUrl = new URL(u); const res = await GET(r as never); return { status: res.status, body: await res.json() } }
beforeEach(() => { vi.resetModules() })

it.each([['100000000974831191056', '100000000'], ['1000000009748311910567', '1000000000'], ['250000000000000000000001', '250000000000']])('shows what was put in for %s shares', async (shares, usdc) => {
  Object.assign(s, { shares, stored: shares, usdc })
  const { status, body } = await read()
  expect(status).toBe(200)
  expect(body.position).toMatchObject({ shares, costBasisAtomic: usdc, costBasisComplete: true })
})
it('still shows the position when its history cannot be read', async () => {
  Object.assign(s, { shares: '5000000000000000000000', stored: 'not a number', usdc: '5000000000' })
  const { status, body } = await read()
  expect(status).toBe(200)
  expect(body.position).toMatchObject({ shares: '5000000000000000000000', costBasisAtomic: null, costBasisComplete: false })
})
