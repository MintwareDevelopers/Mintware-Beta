import { cookies, headers } from 'next/headers'
import { verifyPrivySession, PRIVY_TOKEN_COOKIE } from '@/lib/auth/session'
export function issuerEnabled() {
  return process.env.AGENTIC_UI_ENABLED === 'true' && process.env.AGENTIC_ONBOARDING_ENABLED === 'true'
    && process.env.AGENTIC_DOSSIER_ENABLED === 'true' && process.env.AGENTIC_STORE === 'supabase'
}
/** Identity comes only from a freshly verified session; SQL checks current org membership. */
export async function issuerIdentity(request?: Request) {
  if (!issuerEnabled()) return null
  const h = request?.headers ?? await headers()
  const authorization = h.get('authorization')
  const token = authorization !== null ? authorization.match(/^Bearer (\S+)$/)?.[1]
    : (await cookies()).get(PRIVY_TOKEN_COOKIE)?.value
  if (!token || token.length > 8192) return null
  const session = await verifyPrivySession(token)
  if (!session) return null
  return { wallets: session.walletAddresses ?? [], admin: session.role === 'admin', userId: session.userId }
}
export type IssuerIdentity = NonNullable<Awaited<ReturnType<typeof issuerIdentity>>>
