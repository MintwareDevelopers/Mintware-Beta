import { timingSafeEqual } from 'node:crypto'
import { OnboardingStore } from '@/lib/agentic/onboarding/store'
export const runtime = 'nodejs'
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
export async function POST(request: Request, context: { params: Promise<{assetId: string}> }) {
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
