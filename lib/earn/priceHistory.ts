// Real price history for the tokens our test markets are built around, from main-network pools on
// GeckoTerminal. Only these fixed references can be asked for, so the route can't be used to fan out requests.

export type Range = '1D' | '1W' | '1M'
export const RANGES: Range[] = ['1D', '1W', '1M']
type Ref = { network: string; pool: string; side: 'base' | 'quote'; where: string }
export const REFS: Record<string, Ref> = {
  ETH: { network: 'robinhood', pool: '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca', side: 'quote', where: 'Robinhood Chain' },
  WETH: { network: 'robinhood', pool: '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca', side: 'quote', where: 'Robinhood Chain' },
  BTC: { network: 'base', pool: '0xfbb6eed8e7aa03b138556eedaf5d271a5e1e43ef', side: 'base', where: 'Base' },
  WBTC: { network: 'base', pool: '0xfbb6eed8e7aa03b138556eedaf5d271a5e1e43ef', side: 'base', where: 'Base' },
  PONS: { network: 'robinhood', pool: '0x51b6ca77deae9f17c1d89edfb301ae50053c57a5', side: 'base', where: 'Robinhood Chain' },
}
export const refFor = (symbol: string): Ref | null => REFS[symbol.toUpperCase()] ?? null

export type Point = [number, number] // [unix seconds, usd]
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** Parse GeckoTerminal's OHLCV list into [time, close] pairs, oldest first. Exported for tests. */
export function toPoints(json: unknown): Point[] {
  const list = isRec(json) && isRec(json.data) && isRec(json.data.attributes) && Array.isArray(json.data.attributes.ohlcv_list) ? json.data.attributes.ohlcv_list : []
  return list.map((c) => (Array.isArray(c) ? [Number(c[0]), Number(c[4])] as Point : [NaN, NaN] as Point)).filter(([t, v]) => Number.isFinite(t) && t > 0 && Number.isFinite(v) && v > 0).sort((a, b) => a[0] - b[0])
}

const SHAPE: Record<Range, string> = { '1D': 'hour?aggregate=1&limit=24', '1W': 'hour?aggregate=4&limit=42', '1M': 'day?aggregate=1&limit=30' }
// Good answers are kept five minutes. A failure (GeckoTerminal's free API often turns away bursts) is kept only
// thirty seconds, so the next visitor tries again soon; the last good line is served meanwhile. Concurrent
// requests for the same line share one upstream call.
const cache = new Map<string, { at: number; v: Point[] | null }>()
const inflight = new Map<string, Promise<Point[] | null>>()
export const TTL = 5 * 60_000, FAIL_TTL = 30_000

async function fetchPoints(ref: Ref, range: Range): Promise<Point[] | null> {
  const c = new AbortController(), timer = setTimeout(() => c.abort(), 6000)
  try {
    const r = await fetch(`https://api.geckoterminal.com/api/v2/networks/${ref.network}/pools/${ref.pool}/ohlcv/${SHAPE[range]}&currency=usd&token=${ref.side}`, { headers: { accept: 'application/json' }, signal: c.signal, cache: 'no-store' })
    if (!r.ok) return null
    const p = toPoints(await r.json())
    return p.length >= 3 ? p : null
  } catch { return null } finally { clearTimeout(timer) }
}

export async function priceHistory(symbol: string, range: Range): Promise<{ points: Point[]; where: string } | null> {
  const ref = refFor(symbol)
  if (!ref) return null
  const key = `${ref.pool}:${ref.side}:${range}`, hit = cache.get(key), age = hit ? Date.now() - hit.at : Infinity
  if (hit && age < (hit.v ? TTL : FAIL_TTL)) return hit.v ? { points: hit.v, where: ref.where } : stale(key, ref.where)
  let job = inflight.get(key)
  if (!job) { job = fetchPoints(ref, range).finally(() => inflight.delete(key)); inflight.set(key, job) }
  const v = await job
  if (v) { cache.set(key, { at: Date.now(), v }); good.set(key, v); return { points: v, where: ref.where } }
  cache.set(key, { at: Date.now(), v: null })
  return stale(key, ref.where)
}
// The last good line per key, served while a refresh is failing.
const good = new Map<string, Point[]>()
const stale = (key: string, where: string) => { const v = good.get(key); return v ? { points: v, where } : null }
export function resetPriceHistory() { cache.clear(); inflight.clear(); good.clear() }
