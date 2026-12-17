// What's trading on Robinhood Chain right now, read from GeckoTerminal's public API (server side only).
// Mintware doesn't run these pools: the market page shows them so people can see real activity on the chain
// that our test markets point at. Everything upstream is untrusted, so labels are cleaned, numbers clamped,
// image hosts allowlisted, and pools whose figures look staged are left out rather than shown.
import { safeImg } from '@/lib/gateway/discovery'

import { SPARK_HOURS, type FeedKind, type FeedRow } from './feedTypes'
export { SPARK_HOURS, type FeedKind, type FeedRow }

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown, max = 1e13) => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN; return Number.isFinite(n) && n >= 0 && n <= max ? n : 0 }
const pct = (v: unknown) => { const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN; return Number.isFinite(n) && Math.abs(n) <= 10_000 ? n : null }
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }
/** Plain text only: decode the few entities GeckoTerminal sends, drop anything else odd, cap the length. */
export function clean(v: unknown, max = 48): string {
  if (typeof v !== 'string') return ''
  return v.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? '').replace(/[^\p{L}\p{N} .,&'()\-/]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max)
}
const STOCK_MARK = /\s*•?\s*Robinhood Token\s*$/i
/** "Anthropic, PBC Class A Common Stock • Robinhood Token" → "Anthropic". */
export function stockName(raw: string): string {
  return raw.replace(STOCK_MARK, '').replace(/\s+Class [A-Z]\b.*$/i, '').replace(/\s+(Common Stock|Ordinary Shares|ETF Trust|Trust|Corporation|Corp\.?|Inc\.?|PBC|Holdings)\b.*$/i, '').replace(/[,\s]+$/, '').trim() || raw
}
const QUOTES = new Set(['USDG', 'USDC', 'USDT', 'WETH'])
const NAMES: Record<string, string> = { WETH: 'Ether', ETH: 'Ether', USDG: 'Global Dollar' }

// A pool needs real depth and real trades to be shown. Volume many times its depth from few trades is the
// signature of staged volume, which is what the old feed showed (tens of millions a day from ~40 trades).
export const MIN_DEPTH_USD = 100_000
export const MIN_TRADES_24 = 300
export const MAX_VOLUME_TO_DEPTH = 40
export const MIN_USD_PER_TRADE_CAP = 25_000 // average trade above this with few trades looks staged

// GeckoTerminal reports how much the price changed over the last 5 minutes, 15 and 30 minutes, 1, 6 and 24
// hours. Working backwards from today's price gives the price at each of those times: a small, honest chart of
// the day with no extra requests (its free API allows few). `SPARK_HOURS` is how long ago each point was.
const WINDOWS = ['h24', 'h6', 'h1', 'm30', 'm15', 'm5']
export function curve(price: number, changes: Rec): number[] | null {
  if (!(price > 0)) return null
  const past = WINDOWS.map((k) => { const c = pct(changes[k]); return c == null || c <= -100 ? NaN : price / (1 + c / 100) })
  return past.some((v) => !Number.isFinite(v)) ? null : [...past, price]
}

/** Turn one page of GeckoTerminal pools (with included tokens and dexes) into rows. Exported for tests. */
export function toRows(json: unknown): FeedRow[] {
  if (!isRec(json)) return []
  const data = Array.isArray(json.data) ? json.data.filter(isRec) : []
  const inc = Array.isArray(json.included) ? json.included.filter(isRec) : []
  const byId = new Map(inc.map((x) => [String(x.id), isRec(x.attributes) ? x.attributes : {}]))
  const out: FeedRow[] = []
  for (const p of data) {
    const a = isRec(p.attributes) ? p.attributes : {}, r = isRec(p.relationships) ? p.relationships : {}
    const rel = (k: string) => { const d = isRec(r[k]) && isRec((r[k] as Rec).data) ? ((r[k] as Rec).data as Rec) : {}; return String(d.id ?? '') }
    const base = byId.get(rel('base_token')) ?? {}, quote = byId.get(rel('quote_token')) ?? {}, dex = byId.get(rel('dex')) ?? {}
    const bs = clean(base.symbol, 16).toUpperCase(), qs = clean(quote.symbol, 16).toUpperCase()
    if (!bs || !qs) continue
    // The asset is the side that isn't a dollar (or Ether, when the other side is a stock or a coin).
    const flip = QUOTES.has(bs) && (!QUOTES.has(qs) || (bs !== 'WETH' && qs === 'WETH'))
    const asset = flip ? quote : base, symbol = flip ? qs : bs, pairedWith = flip ? bs : qs
    if (symbol === 'USDG' || symbol === 'USDC' || symbol === 'USDT') continue
    const rawName = clean(asset.name, 120), kind: FeedKind = STOCK_MARK.test(typeof asset.name === 'string' ? asset.name : '') ? 'stock' : 'crypto'
    const id = String(a.address ?? '').toLowerCase()
    if (!/^0x([0-9a-f]{40}|[0-9a-f]{64})$/.test(id)) continue
    const tx = isRec(a.transactions) ? a.transactions : {}, t = (k: string) => { const w = isRec(tx[k]) ? (tx[k] as Rec) : {}; return Math.round(num(w.buys, 1e7) + num(w.sells, 1e7)) }
    const ch = isRec(a.price_change_percentage) ? a.price_change_percentage : {}
    const vol = isRec(a.volume_usd) ? num((a.volume_usd as Rec).h24) : 0
    const priceUsd = num(flip ? a.quote_token_price_usd : a.base_token_price_usd, 1e9)
    out.push({
      id, symbol, kind, pairedWith: NAMES[pairedWith] ?? pairedWith,
      name: kind === 'stock' ? clean(stockName(rawName), 40) : NAMES[symbol] ?? (clean(rawName, 40) || symbol),
      image: safeImg(asset.image_url), priceUsd,
      // GeckoTerminal's changes are for the pool's first token, so they're unknown when the asset is the second.
      change24: flip ? null : pct(ch.h24), spark: flip ? null : curve(priceUsd, ch),
      trades24: t('h24'), trades5m: t('m5'), volume24: vol, depth: num(a.reserve_in_usd),
      venue: clean(dex.name, 40).replace(/\s*\(Robinhood\)\s*$/, '') || 'A trading pool',
    })
  }
  return out
}

/** Leave out thin or staged-looking pools, then keep the busiest pool for each asset. If that pool can't say
 *  how the price moved, borrow the movement from the next busiest pool for the same token. */
export function pick(rows: FeedRow[], limit = 16): FeedRow[] {
  const real = rows.filter((x) => x.priceUsd > 0 && x.depth >= MIN_DEPTH_USD && x.trades24 >= MIN_TRADES_24 && x.volume24 <= x.depth * MAX_VOLUME_TO_DEPTH && x.volume24 / Math.max(1, x.trades24) <= MIN_USD_PER_TRADE_CAP)
  const best = new Map<string, FeedRow>()
  for (const x of real) { const b = best.get(x.symbol); if (!b || x.trades24 > b.trades24) best.set(x.symbol, x) }
  return [...best.values()].map((b) => {
    if (b.change24 != null) return b
    const other = real.filter((x) => x.symbol === b.symbol && x.change24 != null).sort((x, y) => y.trades24 - x.trades24)[0]
    return other ? { ...b, change24: other.change24, spark: other.spark ? other.spark.map((v) => (v * b.priceUsd) / other.priceUsd) : null } : b
  }).sort((a, b) => b.trades24 - a.trades24).slice(0, limit)
}

const GT = 'https://api.geckoterminal.com/api/v2'
async function getJson(url: string, ms = 8000): Promise<unknown> {
  const c = new AbortController(), timer = setTimeout(() => c.abort(), ms)
  try { const r = await fetch(url, { headers: { accept: 'application/json' }, signal: c.signal, cache: 'no-store' }); return r.ok ? await r.json() : null } catch { return null } finally { clearTimeout(timer) }
}

// Server memory: the table is at most a minute old, and concurrent callers share one fetch.
const TABLE_TTL = 60_000
let table: { at: number; rows: FeedRow[] } | null = null
let inflight: Promise<{ at: number; rows: FeedRow[] } | null> | null = null

async function load(): Promise<{ at: number; rows: FeedRow[] } | null> {
  const pages = await Promise.all([1, 2, 3].map((n) => getJson(`${GT}/networks/robinhood/pools?page=${n}&sort=h24_tx_count_desc&include=base_token,quote_token,dex`)))
  if (pages.every((p) => p == null)) return null
  return { at: Date.now(), rows: pick(pages.flatMap(toRows)) }
}

/** The current table, at most a minute old. Falls back to the last good table if GeckoTerminal is down. */
export async function chainFeed(): Promise<{ at: number; rows: FeedRow[]; stale: boolean } | null> {
  if (table && Date.now() - table.at < TABLE_TTL) return { ...table, stale: false }
  inflight ??= load().finally(() => { inflight = null })
  const fresh = await inflight
  if (fresh) { table = fresh; return { ...fresh, stale: false } }
  return table ? { ...table, stale: true } : null
}
export function resetChainFeed() { table = null; inflight = null }
