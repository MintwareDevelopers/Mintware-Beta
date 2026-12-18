import { cookies, headers } from 'next/headers'
import { verifyPrivySession, PRIVY_TOKEN_COOKIE } from '@/lib/auth/session'
import { operatorWallets } from '@/lib/agentic/console/access'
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
  const wallets = (session.walletAddresses ?? []).map(w => w.toLowerCase())
  // `admin` is the global Mintware-operator flag: SQL lets it read and review every tenant's intake.
  // Team roles are per customer org (an org admin is NOT an operator), so it comes only from a linked
  // wallet on the AGENTIC_CONSOLE_WALLETS allowlist, never from session.role (self-audit AGENTIC-01).
  const operators = operatorWallets()
  return { wallets, admin: wallets.some(w => operators.includes(w)), userId: session.userId }
}
export type IssuerIdentity = NonNullable<Awaited<ReturnType<typeof issuerIdentity>>>
