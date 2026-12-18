// =============================================================================
// GET /api/attribution/score-v2?address=0x…
//
// Serves the Attribution Engine v2 score. In v2.0 it runs the deterministic
// engine over the mock data provider (golden wallets + empty profile for
// everything else) so the new methodology is callable and reviewable TODAY.
//
// Cutover path: swap `getWalletActivity` (mockProvider) for a live GoldRush/
// Alchemy/subgraph adapter — this route and the engine stay byte-for-byte the
// same. The response is the v2 canonical shape; a compat adapter to the legacy
// `/score` fields is added at cutover time.
// =============================================================================

import { createHandler } from '@/lib/web2/routeHandler'
import { computeScore } from '@/lib/attribution/score'
import { resolveWalletActivity } from '@/lib/attribution/provider'
import { buildReferralFetcher } from '@/lib/attribution/providers/referrals'
import { buildSanctionsFetcher } from '@/lib/attribution/providers/chainalysis'
import { buildNansenRiskFetcher } from '@/lib/attribution/providers/nansen'
import { toLegacyScore } from '@/lib/attribution/legacyShape'
import { createTokenBucket } from '@/lib/gateway/sparkline'

export const dynamic = 'force-dynamic'

const ADDR_RE = /^0x[a-fA-F0-9]{40}$/

// Self-audit API-AUTH-05: this free route runs the same keyed provider fan-out as the paid x402 score.
// Two in-memory floors that ALWAYS apply (fail closed — they do not depend on Upstash being configured,
// unlike the declared `rateLimit` below, which only adds a distributed limit when Redis is set):
//   - per-IP bucket on every request (cache hits included);
//   - one GLOBAL bucket on cache misses, bounding total provider fan-out per instance.
// Plus a per-address result cache so repeat lookups never reach the providers. Per-instance only.
const ipBucket = createTokenBucket({ capacity: 20, refillPerSec: 0.2, maxKeys: 5_000 })
const missBucket = createTokenBucket({ capacity: 60, refillPerSec: 1, maxKeys: 1 })
const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX = 1_000
type Scored = { at: number; activity: Awaited<ReturnType<typeof resolveWalletActivity>>['activity']; source: string; degraded: string | null; result: ReturnType<typeof computeScore> }
const cache = new Map<string, Scored>()
const inflight = new Map<string, Promise<Scored>>()

function cached(key: string, now: number): Scored | null {
  const hit = cache.get(key)
  if (!hit) return null
  if (now - hit.at > CACHE_TTL_MS) { cache.delete(key); return null }
  return hit
}
function remember(key: string, v: Scored) {
  cache.delete(key)
  cache.set(key, v)
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export const GET = createHandler(async (req, ctx) => {
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0]?.trim() || 'unknown'
  if (!ipBucket.take(ip)) return ctx.json({ success: false, error: 'Too many requests', code: 'RATE_LIMITED' }, 429)

  const url = new URL(req.url)
  const address = url.searchParams.get('address')?.trim()
  const legacy = url.searchParams.get('legacy') === '1'
  if (!address) {
    return ctx.json({ success: false, error: 'address query param required', code: 'missing_address' }, 400)
  }
  // Accept the golden-wallet aliases (0xLP, 0xFARM, …) in preview so the engine
  // is demonstrable before the live data layer lands; real addresses must be well-formed.
  const isGolden = address.toLowerCase().startsWith('0x') && address.length < 42
  if (!isGolden && !ADDR_RE.test(address)) {
    return ctx.json({ success: false, error: 'invalid address', code: 'bad_address' }, 400)
  }

  const key = address.toLowerCase()
  let scored = cached(key, Date.now())
  if (!scored) {
    let pending = inflight.get(key)
    if (!pending) {
      if (!missBucket.take('global')) return ctx.json({ success: false, error: 'Too many requests', code: 'RATE_LIMITED' }, 429)
      pending = (async () => {
        const at = Date.now()
        const { activity, source, degraded } = await resolveWalletActivity(address, at, {
          referralFetcher: buildReferralFetcher(ctx.supabase),
          sanctionsFetcher: buildSanctionsFetcher(),
          riskFetcher: buildNansenRiskFetcher(),
        })
        const result = computeScore(activity, at)
        ctx.log.info('attribution', 'scored wallet', { address, score: result.score, tier: result.tier, source, degraded })
        const v: Scored = { at, activity, source, degraded: degraded ?? null, result }
        remember(key, v)
        return v
      })().finally(() => inflight.delete(key))
      inflight.set(key, pending)
    }
    scored = await pending
  }
  const { activity, source, degraded, result, at: now } = scored

  // Legacy-shaped response for the app UI cutover (drop-in for the old worker's
  // `/score`). Everything derived from real data; invented old-worker fields empty.
  if (legacy) {
    return ctx.json({ ...toLegacyScore(result, activity, now), source })
  }

  // Native v2 response + safe diagnostics (never exposes the key).
  const diagnostics = {
    zerionKeyPresent: Boolean(process.env.ZERION_API_KEY),
    fallbackReason: degraded ?? null,
    firstSeenMs: activity.firstSeenMs,
    txCount: activity.totalTxCount,
  }
  return ctx.json({ ...result, source, diagnostics })
}, { rateLimit: { scope: 'attribution-score-v2', max: 20, windowMs: 60_000 } })
