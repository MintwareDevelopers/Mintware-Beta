import { issuerEnabled, issuerIdentity } from '@/lib/agentic/issuer/access'
import { issuerRepository } from '@/lib/agentic/issuer/repository'
import { timingSafeEqual } from 'node:crypto'
import { OnboardingStore } from '@/lib/agentic/onboarding/store'
export const runtime = 'nodejs'
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
export async function POST(request: Request, context: { params: Promise<{assetId: string}> }) {
  if (process.env.AGENTIC_STORE === 'supabase') {
    if (!issuerEnabled()) return reply({ error: 'Not found' }, 404)
    try {
      if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error: 'Not found' }, 404)
      const identity = await issuerIdentity(request)
      if (!identity) return reply({ error: 'Not found' }, 404)
      const reader = request.body?.getReader()
      if (!reader) return reply({ error: 'Invalid input' }, 400)
      const chunks: Uint8Array[] = []; let size = 0
      try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length;
        if (size > 200000) return reply({ error: 'Document too large' }, 413); chunks.push(part.value) } }
      finally { await reader.cancel() }
      const { tenantId, ...command } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const result = await issuerRepository(identity).execute({ tenantId, assetId: (await context.params).assetId }, command)
      return result ? reply({ record: result }) : reply({ error: 'Not found' }, 404)
    } catch { return reply({ error: 'Unavailable, unauthorized or changed. Reload before retrying.' }, 404) }
  }
  if (process.env.VERCEL) return reply({ error: 'Not found' }, 404)
  const expected = process.env.AGENTIC_ONBOARDING_TOKEN
  if (process.env.AGENTIC_ONBOARDING_ENABLED !== 'true' || !expected || expected.length < 32) return reply({error: 'Local onboarding is not enabled'}, 404)
  const url = new URL(request.url)
  if (!['127.0.0.1','localhost'].includes(url.hostname) || request.headers.get('host') !== url.host || request.headers.get('origin') !== url.origin) return reply({error: 'Local origin required'}, 403)
  const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''
  if (token.length > 256 || Buffer.byteLength(token) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return reply({error: 'Local session required'}, 401)
  try {
    const {assetId} = await context.params
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(assetId)) return reply({error: 'Invalid asset'}, 400)
    const reader = request.body?.getReader()
    if (!reader) return reply({error: 'Body required'}, 400)
    const chunks: Uint8Array[] = []; let size = 0
    try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 8192) return reply({error: 'Body too large'}, 413); chunks.push(part.value) } }
    finally { await reader.cancel() }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const store = new OnboardingStore()
    return reply(body.action === 'read' ? await store.read(assetId) : await store.decide(assetId, body, 'local-session-reviewer'))
  } catch (error) { return reply({error: error instanceof Error ? error.message : 'Onboarding operation failed'}, 409) }
}

export async function GET(request: Request, context: { params: Promise<{ assetId: string }> }) {
  if (!issuerEnabled()) return reply({ error: 'Not found' }, 404)
  try {
    const identity = await issuerIdentity(request)
    if (!identity) return reply({ error: 'Not found' }, 404)
    const url = new URL(request.url)
    const document = await issuerRepository(identity).document({ tenantId: url.searchParams.get('tenantId'), assetId: (await context.params).assetId }, url.searchParams.get('document') ?? '')
    if (!document) return reply({ error: 'Not found' }, 404)
    return new Response(Buffer.from(document.content, 'base64'), { headers: { 'Cache-Control': 'private, no-store',
      'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="document.${document.format === 'pdf' ? 'pdf' : 'txt'}"`, 'X-Content-Type-Options': 'nosniff' } })
  } catch { return reply({ error: 'Not found' }, 404) }
}
