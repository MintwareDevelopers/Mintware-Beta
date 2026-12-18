import { createPublicClient, http, isAddress, type Address, type PublicClient } from 'viem'
import { baseSepolia } from 'viem/chains'
import type { NextRequest } from 'next/server'
import { createHandler } from '@/lib/web2/routeHandler'
import { getOpening } from '@/lib/openings/openings'
import { readOpening, type OpeningLive } from '@/lib/openings/read'

// GET /api/openings/[slug]?account=0x… — one live market opening, read from its contract. No auth: public chain
// data. A short cache keeps polling pages from hammering the public node.
export const dynamic = 'force-dynamic'
const cache = new Map<string, { at: number; body: OpeningLive }>()

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  return createHandler(async (request, ctx) => {
    const o = getOpening(slug)
    if (!o) return ctx.json({ ok: false, error: 'opening_not_found' }, 404)
    if (!o.live) return ctx.json({ ok: false, error: 'not_live' }, 404)
    const account = request.nextUrl.searchParams.get('account')
    if (account && !isAddress(account)) return ctx.json({ ok: false, error: 'invalid_account' }, 400)
    const key = `${slug}:${account?.toLowerCase() ?? ''}`
    const previous = cache.get(key)
    if (previous && Date.now() - previous.at < 8_000) return ctx.json(previous.body)
    try {
      const client = createPublicClient({ chain: baseSepolia, transport: http(process.env.OPENINGS_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com', { timeout: 10_000 }) })
      if (await client.getChainId() !== o.live.chainId) throw new Error('wrong_chain')
      const body = await readOpening(client as unknown as PublicClient, o.live.opening, BigInt(o.live.deployBlock), account ? account as Address : undefined)
      if (cache.size >= 200) cache.delete(cache.keys().next().value!)
      cache.set(key, { at: Date.now(), body })
      return ctx.json(body)
    } catch (error) {
      ctx.log.warn('openings', 'opening read failed', { slug, error: String(error) })
      return previous ? ctx.json(previous.body) : ctx.json({ ok: false, error: 'read_unavailable' }, 503)
    }
  }, { rateLimit: { scope: 'openings', max: 60, windowMs: 60_000 } })(req)
}
