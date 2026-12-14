import { z } from 'zod'
import { monitorAccess } from '@/lib/agentic/monitor/repository'
export const runtime = 'nodejs'
const Body = z.object({ tenantId: z.string().uuid(), id: z.string().uuid().optional(), note: z.string().trim().min(1).max(280).optional() }).strict()
export async function POST(request: Request) {
  if (process.env.AGENTIC_MONITOR_ENABLED !== 'true') return Response.json({ error: 'Not enabled' }, { status: 404 })
  if (request.headers.get('origin') !== new URL(request.url).origin) return Response.json({ error: 'Origin rejected' }, { status: 403 })
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  if (!token || token.length > 8192) return Response.json({ error: 'Authentication required' }, { status: 401 })
  try {
    const reader = request.body?.getReader(); if (!reader) throw Error('body_required')
    const chunks: Uint8Array[] = []; let size = 0
    try { for (;;) { const p = await reader.read(); if (p.done) break; size += p.value.length; if (size > 2048) return Response.json({ error: 'Body too large' }, { status: 413 }); chunks.push(p.value) } } finally { await reader.cancel() }
    const body = Body.parse(JSON.parse(Buffer.concat(chunks).toString()))
    const view = await monitorAccess({ accessToken: token, wallet: request.headers.get('x-wallet-address') ?? '' }, body.tenantId, body.id, body.note)
    return Response.json(view, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch { return Response.json({ error: 'Monitor access denied or invalid request' }, { status: 403 }) }
}
