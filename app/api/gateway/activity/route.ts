import { isAddress } from 'viem'
import { createHandler } from '@/lib/web2/routeHandler'
import { createTokenBucket } from '@/lib/gateway/sparkline'

export const dynamic = 'force-dynamic'
const ipBucket = createTokenBucket({ capacity: 30, refillPerSec: 0.5, maxKeys: 5_000 })

// GET /api/gateway/activity?address= — one wallet's recorded moves, newest first. Every row is a public on-chain
// event this app verified from its receipt (market_engine_tx_events); moves made elsewhere are not listed.
export const GET = createHandler(async (req, ctx) => {
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0]?.trim() || 'unknown'
  if (!ipBucket.take(ip)) return ctx.json({ success: false, error: 'Too many requests', code: 'RATE_LIMITED' }, 429)
  const address = req.nextUrl.searchParams.get('address')?.toLowerCase()
  if (!address || !isAddress(address)) return ctx.json({ success: false, error: 'address_required' }, 400)
  const { data, error } = await ctx.supabase.from('market_engine_tx_events')
    .select('tx_hash, action, pool_address, chain_id, created_at').eq('user_wallet', address)
    .order('created_at', { ascending: false }).limit(100)
  if (error) { ctx.log.warn('market-engine.activity', 'read failed', { error: error.message }); return ctx.json({ success: false, error: 'activity_unavailable' }, 503) }
  const rows = (data ?? []) as { tx_hash: string; action: string; pool_address: string; chain_id: number; created_at: string }[]
  return ctx.json({ success: true, events: rows.map((r) => ({ hash: r.tx_hash, kind: r.action === 'withdraw' ? 'out' : 'in', pool: r.pool_address, chainId: r.chain_id, at: r.created_at })) })
}, { rateLimit: { scope: 'gateway-activity', max: 30, windowMs: 60_000 } })
