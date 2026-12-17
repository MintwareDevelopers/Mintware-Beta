import { describe, expect, it } from 'vitest'
import { clean, curve, pick, SPARK_HOURS, stockName, toRows } from './chainFeed'
import { toPoints } from './priceHistory'

const tok = (id: string, symbol: string, name: string, image_url: string | null = null) => ({ id, type: 'token', attributes: { symbol, name, image_url } })
const pool = (address: string, base: string, quote: string, a: Record<string, unknown> = {}) => ({
  id: `robinhood_${address}`,
  attributes: {
    address, name: 'x', reserve_in_usd: '1500000', base_token_price_usd: '129.5', quote_token_price_usd: '1443.2',
    volume_usd: { h24: '8000000' }, price_change_percentage: { h24: '6.28' },
    transactions: { h24: { buys: 13000, sells: 13000 }, m5: { buys: 50, sells: 40 } }, ...a,
  },
  relationships: { base_token: { data: { id: base } }, quote_token: { data: { id: quote } }, dex: { data: { id: 'uni' } } },
})
const A = (n: number) => `0x${String(n).padStart(40, '0')}`
const included = [
  tok('nvda', 'NVDA', 'NVIDIA • Robinhood Token', 'https://coin-images.coingecko.com/coins/images/1/large/n.png'),
  tok('spy', 'SPY', 'SPDR S&amp;P 500 ETF Trust • Robinhood Token'),
  tok('weth', 'WETH', 'WETH'), tok('usdg', 'USDG', 'Global Dollar'), tok('meme', 'MEME', 'Meme <script>'),
  { id: 'uni', type: 'dex', attributes: { name: 'Uniswap V3 (Robinhood)' } },
]

describe('chain feed', () => {
  it('reads a stock token row with its plain name, venue and trades', () => {
    const [r] = toRows({ data: [pool(A(1), 'nvda', 'weth')], included })
    expect(r).toMatchObject({ symbol: 'NVDA', name: 'NVIDIA', kind: 'stock', pairedWith: 'Ether', venue: 'Uniswap V3', priceUsd: 129.5, change24: 6.28, trades24: 26000, trades5m: 90 })
    expect(r.image).toContain('coin-images.coingecko.com')
  })
  it('prices the non-dollar side when the dollar is listed first, and leaves the change unknown', () => {
    const [r] = toRows({ data: [pool(A(2), 'usdg', 'weth')], included })
    expect(r).toMatchObject({ symbol: 'WETH', name: 'Ether', kind: 'crypto', priceUsd: 1443.2, change24: null, pairedWith: 'Global Dollar' })
  })
  it('cleans names and decodes entities', () => {
    expect(stockName('Anthropic, PBC Class A Common Stock • Robinhood Token')).toBe('Anthropic')
    expect(stockName(clean('SPDR S&amp;P 500 ETF Trust • Robinhood Token', 120))).toBe('SPDR S&P 500')
    expect(clean('Meme <script>')).toBe('Meme script')
  })
  it('drops bad ids, dollar-only pools and junk numbers', () => {
    const rows = toRows({ data: [pool('nope', 'nvda', 'weth'), pool(A(3), 'usdg', 'usdg'), pool(A(4), 'nvda', 'weth', { base_token_price_usd: 'NaN' })], included })
    expect(rows).toHaveLength(1)
    expect(rows[0].priceUsd).toBe(0)
    expect(pick(rows)).toHaveLength(0)
    expect(toRows(null)).toEqual([]); expect(toRows({ data: 'x' })).toEqual([])
  })
  it('leaves out thin and staged-looking pools and keeps the busiest pool per token', () => {
    const rows = toRows({ data: [
      pool(A(5), 'nvda', 'weth'),
      pool(A(6), 'nvda', 'usdg', { transactions: { h24: { buys: 500, sells: 500 } } }),
      pool(A(7), 'meme', 'usdg', { reserve_in_usd: '40000000', volume_usd: { h24: '58000000' }, transactions: { h24: { buys: 20, sells: 26 } } }),
      pool(A(8), 'spy', 'usdg', { reserve_in_usd: '20000' }),
    ], included })
    const out = pick(rows)
    expect(out.map((r) => r.id)).toEqual([A(5)])
  })
  it('reads price history points oldest first and skips bad ones', () => {
    expect(toPoints({ data: { attributes: { ohlcv_list: [[300, 1, 1, 1, 3, 0], [100, 1, 1, 1, 1, 0], [200, 1, 1, 1, 'x', 0]] } } })).toEqual([[100, 1], [300, 3]])
    expect(toPoints({})).toEqual([])
  })
})

describe('day curve', () => {
  it('works back from the price using each window’s change', () => {
    const c = curve(110, { h24: '10', h6: '0', h1: '0', m30: '0', m15: '0', m5: '10' })!
    expect(c).toHaveLength(SPARK_HOURS.length)
    expect(c[0]).toBeCloseTo(100); expect(c[5]).toBeCloseTo(100); expect(c[6]).toBe(110)
  })
  it('gives nothing when a window is missing or impossible', () => {
    expect(curve(110, { h24: '10' })).toBeNull()
    expect(curve(110, { h24: '-100', h6: '0', h1: '0', m30: '0', m15: '0', m5: '0' })).toBeNull()
    expect(curve(0, {})).toBeNull()
  })
  it('borrows the movement for a token from its next busiest pool', () => {
    const rows = toRows({ data: [pool(A(9), 'usdg', 'weth', { transactions: { h24: { buys: 9000, sells: 9000 } } }), pool(A(10), 'weth', 'usdg', { transactions: { h24: { buys: 500, sells: 500 } }, base_token_price_usd: '1443.2', price_change_percentage: { h24: '4', h6: '1', h1: '0', m30: '0', m15: '0', m5: '0' } })], included })
    const [r] = pick(rows)
    expect(r.id).toBe(A(9)); expect(r.change24).toBe(4); expect(r.spark).toHaveLength(7)
  })
})
