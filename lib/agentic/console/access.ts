import { cookies, headers } from 'next/headers'
import { verifyPrivySession, PRIVY_TOKEN_COOKIE } from '@/lib/auth/session'

/** Flags and authoritative Privy metadata are checked before constructing a hosted store. */
export async function hostedConsoleSession() {
  if (process.env.AGENTIC_UI_ENABLED !== 'true' || process.env.AGENTIC_CONSOLE_ENABLED !== 'true'
    || process.env.AGENTIC_STORE !== 'supabase') return null
  const authorization = (await headers()).get('authorization')
  const token = authorization !== null
    ? authorization.match(/^Bearer (\S+)$/)?.[1]
    : (await cookies()).get(PRIVY_TOKEN_COOKIE)?.value
  if (!token || token.length > 8192) return null
  const session = await verifyPrivySession(token)
  // Admin is the top existing team role; the shared RBAC ladder is deliberately unchanged.
  return session && session.role === 'admin' ? session : null
}
