import { createHandler } from '@/lib/web2/routeHandler'
import { createTokenBucket } from '@/lib/gateway/sparkline'
import { chainFeed } from '@/lib/earn/chainFeed'

export const dynamic = 'force-dynamic'

// What's trading on Robinhood Chain right now (public, read-only). The server caches for a minute and shares one
// upstream fetch, so callers can't amplify requests to GeckoTerminal. Per-IP floor works without Upstash.
const ipBucket = createTokenBucket({ capacity: 20, refillPerSec: 10 / 60, maxKeys: 5_000 })
const clientIp = (req: Request) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown'

export const GET = createHandler(async (req, ctx) => {
  if (!ipBucket.take(clientIp(req))) return ctx.json({ success: false, error: 'Too many requests', code: 'RATE_LIMITED' }, 429)
  const feed = await chainFeed()
  if (!feed) return ctx.json({ success: false, error: 'Robinhood Chain data is unavailable right now', code: 'UPSTREAM_UNAVAILABLE' }, 503)
  return ctx.json({ success: true, source: 'GeckoTerminal', network: 'Robinhood Chain', ...feed })
}, { rateLimit: { scope: 'gateway-chain-feed', max: 60, windowMs: 60_000 } })
