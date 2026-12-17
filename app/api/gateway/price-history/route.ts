import { createHandler } from '@/lib/web2/routeHandler'
import { createTokenBucket } from '@/lib/gateway/sparkline'
import { priceHistory, RANGES, refFor, type Range } from '@/lib/earn/priceHistory'

export const dynamic = 'force-dynamic'

// Real main-network price history for the tokens our test markets use (Ether, Bitcoin, Pons). Fixed references
// only, cached five minutes per token and range.
const ipBucket = createTokenBucket({ capacity: 30, refillPerSec: 30 / 60, maxKeys: 5_000 })
const clientIp = (req: Request) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown'

export const GET = createHandler(async (req, ctx) => {
  if (!ipBucket.take(clientIp(req))) return ctx.json({ success: false, error: 'Too many requests', code: 'RATE_LIMITED' }, 429)
  const q = new URL(req.url).searchParams, symbol = (q.get('token') ?? '').slice(0, 12), range = (q.get('range') ?? '1D') as Range
  if (!refFor(symbol)) return ctx.json({ success: false, error: 'No price reference for this token', code: 'NO_REFERENCE' }, 404)
  if (!RANGES.includes(range)) return ctx.json({ success: false, error: 'range must be 1D, 1W or 1M', code: 'INVALID_RANGE' }, 400)
  const h = await priceHistory(symbol, range)
  if (!h) return ctx.json({ success: false, error: 'Price history is unavailable right now', code: 'UPSTREAM_UNAVAILABLE' }, 503)
  return ctx.json({ success: true, token: symbol.toUpperCase(), range, source: 'GeckoTerminal', ...h })
}, { rateLimit: { scope: 'gateway-price-history', max: 90, windowMs: 60_000 } })
