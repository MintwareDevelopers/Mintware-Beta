import { issuerEnabled, issuerIdentity } from '@/lib/agentic/issuer/access'
import { issuerRepository } from '@/lib/agentic/issuer/repository'
import { boundedJson } from '@/lib/agentic/issuer/http'
import { openingIntake, PrepareBody } from '@/lib/agentic/launch/openingIntake'
export const runtime = 'nodejs'
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
/**
 * Operators only: what's left before an approved issuer's opening, and "Prepare opening", which turns the
 * terms a person entered into a checked launch package awaiting approval. It never signs or deploys.
 */
export async function POST(request: Request) {
  if (process.env.AGENTIC_LAUNCH_ENABLED !== 'true' || !issuerEnabled()) return reply({ error: 'Not found' }, 404)
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error: 'Not found' }, 404)
  const accessToken = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  const wallet = (request.headers.get('x-wallet-address') ?? '').toLowerCase()
  try {
    const identity = await issuerIdentity(request)
    if (!identity?.admin || !accessToken || !identity.wallets.includes(wallet)) return reply({ error: 'Not found' }, 404)
    const parsed = PrepareBody.safeParse(await boundedJson(request, 4096))
    if (!parsed.success) return reply({ error: 'invalid_terms' }, 400)
    const issuers = issuerRepository(identity)
    return reply(await openingIntake({ accessToken, wallet }, parsed.data, { readIssuer: scope => issuers.execute(scope, { action: 'read' }) }))
  } catch { return reply({ error: 'Unavailable or unauthorized. Reload before retrying.' }, 404) }
}
