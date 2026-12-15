import { cookies, headers } from 'next/headers'
import { verifyPrivySession, PRIVY_TOKEN_COOKIE } from '@/lib/auth/session'

const WALLET = /^0x[0-9a-f]{40}$/
/** AGENTIC_CONSOLE_WALLETS: comma-separated operator wallets. Any malformed entry closes the console. */
export function operatorWallets(raw = process.env.AGENTIC_CONSOLE_WALLETS): string[] {
  const wallets = (raw ?? '').split(',').map(w => w.trim().toLowerCase()).filter(Boolean)
  return wallets.every(w => WALLET.test(w)) ? wallets : []
}

/** Flags and the operator list are checked before verifying a session or constructing a hosted store.
 * Team roles are per customer organization, so an org admin is NOT a Mintware operator: access is
 * granted only to a verified Privy user who has linked (signed with) a listed wallet. */
export async function hostedConsoleSession() {
  if (process.env.AGENTIC_UI_ENABLED !== 'true' || process.env.AGENTIC_CONSOLE_ENABLED !== 'true'
    || process.env.AGENTIC_STORE !== 'supabase') return null
  const operators = operatorWallets()
  if (!operators.length) return null
  const authorization = (await headers()).get('authorization')
  const token = authorization !== null
    ? authorization.match(/^Bearer (\S+)$/)?.[1]
    : (await cookies()).get(PRIVY_TOKEN_COOKIE)?.value
  if (!token || token.length > 8192) return null
  const session = await verifyPrivySession(token)
  return session?.walletAddresses?.some(w => operators.includes(w.toLowerCase())) ? session : null
}
