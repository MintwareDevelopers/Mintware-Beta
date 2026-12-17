// /api/gateway/chain-feed and /api/gateway/price-history: one shared upstream fetch, fixed references only,
// last good table when GeckoTerminal fails.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { resetChainFeed } from '@/lib/earn/chainFeed'

vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({}) }))

const page = {
  data: [{ attributes: { address: '0x' + '1'.repeat(40), reserve_in_usd: '1500000', base_token_price_usd: '129.5', volume_usd: { h24: '8000000' }, price_change_percentage: { h24: '6', h6: '1', h1: '0', m30: '0', m15: '0', m5: '0' }, transactions: { h24: { buys: 9000, sells: 9000 }, m5: { buys: 3, sells: 2 } } }, relationships: { base_token: { data: { id: 'n' } }, quote_token: { data: { id: 'w' } }, dex: { data: { id: 'd' } } } }],
  included: [{ id: 'n', attributes: { symbol: 'NVDA', name: 'NVIDIA • Robinhood Token' } }, { id: 'w', attributes: { symbol: 'WETH', name: 'WETH' } }, { id: 'd', attributes: { name: 'Uniswap V3 (Robinhood)' } }],
}
const ok = (j: unknown) => ({ ok: true, status: 200, json: async () => j })
const req = (path: string, ip: string) => new NextRequest(`https://mintware.test${path}`, { headers: { 'x-forwarded-for': ip } })

beforeEach(() => resetChainFeed())
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('/api/gateway/chain-feed', () => {
  it('returns cleaned rows and shares one upstream fetch across callers', async () => {
    const f = vi.fn(async () => ok(page))
    vi.stubGlobal('fetch', f)
    const { GET } = await import('./route')
    const [a, b] = await Promise.all([GET(req('/api/gateway/chain-feed', '198.51.100.10')), GET(req('/api/gateway/chain-feed', '198.51.100.11'))])
    const ja = await a.json(), jb = await b.json()
    expect(ja.rows).toHaveLength(1)
    expect(ja.rows[0]).toMatchObject({ symbol: 'NVDA', name: 'NVIDIA', kind: 'stock', trades5m: 5 })
    expect(jb.at).toBe(ja.at)
    expect(f).toHaveBeenCalledTimes(3) // three pages, once
  })
  it('serves the last good table, marked stale, when GeckoTerminal fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubGlobal('fetch', vi.fn(async () => ok(page)))
    const { GET } = await import('./route')
    expect((await GET(req('/api/gateway/chain-feed', '198.51.100.12'))).status).toBe(200)
    vi.setSystemTime(Date.now() + 120_000)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) })))
    const r = await GET(req('/api/gateway/chain-feed', '198.51.100.12'))
    expect(r.status).toBe(200)
    expect((await r.json()).stale).toBe(true)
  })
  it('says so plainly when there has never been a table', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
    const { GET } = await import('./route')
    const r = await GET(req('/api/gateway/chain-feed', '198.51.100.13'))
    expect(r.status).toBe(503)
  })
})

describe('/api/gateway/price-history', () => {
  it('only answers for fixed references and known ranges', async () => {
    const f = vi.fn(async () => ok({ data: { attributes: { ohlcv_list: [[3, 1, 1, 1, 3, 0], [1, 1, 1, 1, 1, 0], [2, 1, 1, 1, 2, 0]] } } }))
    vi.stubGlobal('fetch', f)
    const { GET } = await import('../price-history/route')
    expect((await GET(req('/api/gateway/price-history?token=DOGE&range=1D', '198.51.100.20'))).status).toBe(404)
    expect((await GET(req('/api/gateway/price-history?token=ETH&range=5Y', '198.51.100.20'))).status).toBe(400)
    expect(f).not.toHaveBeenCalled()
    const r = await GET(req('/api/gateway/price-history?token=wbtc&range=1W', '198.51.100.20'))
    const j = await r.json()
    expect(j).toMatchObject({ success: true, token: 'WBTC', range: '1W', where: 'Base' })
    expect(j.points).toEqual([[1, 1], [2, 2], [3, 3]])
    expect(String((f.mock.calls[0] as unknown[])[0])).toContain('/networks/base/pools/')
  })
})

describe('price history failures', () => {
  it('retries a failed line after thirty seconds, keeps the last good one meanwhile, and shares concurrent calls', async () => {
    const { priceHistory, resetPriceHistory, FAIL_TTL, TTL } = await import('@/lib/earn/priceHistory')
    resetPriceHistory()
    vi.useFakeTimers({ toFake: ['Date'] })
    const good = ok({ data: { attributes: { ohlcv_list: [[1, 1, 1, 1, 1, 0], [2, 1, 1, 1, 2, 0], [3, 1, 1, 1, 3, 0]] } } })
    const bad = { ok: false, status: 429, json: async () => ({}) }
    const f = vi.fn(async () => bad as unknown)
    vi.stubGlobal('fetch', f)
    expect(await priceHistory('ETH', '1D')).toBeNull()
    expect(await priceHistory('ETH', '1D')).toBeNull()
    expect(f).toHaveBeenCalledTimes(1) // failure remembered briefly
    vi.setSystemTime(Date.now() + FAIL_TTL + 1)
    f.mockImplementation(async () => good)
    const [a, b] = await Promise.all([priceHistory('ETH', '1D'), priceHistory('ETH', '1D')])
    expect(a?.points).toHaveLength(3); expect(b?.points).toHaveLength(3)
    expect(f).toHaveBeenCalledTimes(2) // one shared call
    vi.setSystemTime(Date.now() + TTL + 1)
    f.mockImplementation(async () => bad)
    expect((await priceHistory('ETH', '1D'))?.points).toHaveLength(3) // last good line while failing
  })
})
