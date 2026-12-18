// Regression for self-audit API-AUTH-05: the free score route must not be an unthrottled provider fan-out.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ resolve: vi.fn(async () => ({ activity: { firstSeenMs: 0, totalTxCount: 0 }, source: 'mock', degraded: undefined })) }))
vi.mock('@/lib/attribution/provider', () => ({ resolveWalletActivity: h.resolve }))
vi.mock('@/lib/attribution/score', () => ({ computeScore: () => ({ score: 1, tier: 'bronze' }) }))
vi.mock('@/lib/attribution/providers/referrals', () => ({ buildReferralFetcher: () => undefined }))
vi.mock('@/lib/attribution/providers/chainalysis', () => ({ buildSanctionsFetcher: () => undefined }))
vi.mock('@/lib/attribution/providers/nansen', () => ({ buildNansenRiskFetcher: () => undefined }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({}) }))

const addr = (n: number) => '0x' + n.toString(16).padStart(40, '0')
const call = (GET: (r: never) => Promise<Response>, address: string, ip = '1.1.1.1') =>
  GET(new Request(`http://localhost/api/attribution/score-v2?address=${address}`, { headers: { 'x-forwarded-for': ip } }) as never)

beforeEach(() => { vi.resetModules(); h.resolve.mockClear() })

describe('score-v2 limits', () => {
  it('serves repeat lookups from cache and throttles one IP', async () => {
    const { GET } = await import('./route')
    const statuses: number[] = []
    for (let i = 0; i < 60; i++) statuses.push((await call(GET, addr(1))).status)
    expect(statuses.filter((s) => s === 200).length).toBe(20)
    expect(statuses.filter((s) => s === 429).length).toBe(40)
    expect(h.resolve).toHaveBeenCalledTimes(1)
  })

  it('bounds total provider fan-out across many IPs and addresses', async () => {
    const { GET } = await import('./route')
    let ok = 0
    for (let i = 0; i < 100; i++) if ((await call(GET, addr(i + 10), `10.0.0.${i}`)).status === 200) ok++
    expect(ok).toBe(60)
    expect(h.resolve).toHaveBeenCalledTimes(60)
  })

  it('coalesces concurrent misses for one address', async () => {
    const { GET } = await import('./route')
    const res = await Promise.all([1, 2, 3].map((i) => call(GET, addr(5), `2.2.2.${i}`)))
    expect(res.every((r) => r.status === 200)).toBe(true)
    expect(h.resolve).toHaveBeenCalledTimes(1)
  })
})
