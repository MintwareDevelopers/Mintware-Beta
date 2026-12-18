// Proven caller identity for the org READ routes (self-audit 2026-12 API-AUTH-08).
//
// `GET /api/orgs/:id/treasury?address=` and `GET /api/orgs/mine?address=` used to trust the `?address`
// claim outright. A claimed address is now honoured only when the request carries a verified Privy
// session (the `privy-token` cookie the Privy SDK sets on login, or an `Authorization: Bearer` access
// token) whose linked wallets include that address. Same-origin fetches send the cookie automatically,
// so the client needs no new signature. Fails closed: no/invalid session ⇒ null.

import { verifyPrivySession, PRIVY_TOKEN_COOKIE } from '@/lib/auth/session'

const EVM_RE = /^0x[a-fA-F0-9]{40}$/
const MAX_TOKEN_LEN = 8192

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) {
      const raw = part.slice(i + 1).trim()
      try { return decodeURIComponent(raw) } catch { return raw }
    }
  }
  return undefined
}

export function sessionTokenFrom(req: Request): string | undefined {
  const auth = req.headers.get('authorization')
  const bearer = auth?.match(/^Bearer (\S+)$/)?.[1]
  const token = bearer ?? readCookie(req.headers.get('cookie'), PRIVY_TOKEN_COOKIE)
  if (!token || token.length > MAX_TOKEN_LEN) return undefined
  return token
}

/**
 * Returns the lowercased `claimed` address when a verified Privy session on `req` owns it, else null.
 * A malformed or absent claim returns null without contacting Privy.
 */
export async function provenCallerAddress(req: Request, claimed: string | null | undefined): Promise<string | null> {
  if (!claimed || !EVM_RE.test(claimed)) return null
  const token = sessionTokenFrom(req)
  if (!token) return null
  const session = await verifyPrivySession(token)
  if (!session) return null
  const addr = claimed.toLowerCase()
  return (session.walletAddresses ?? []).some((w) => w.toLowerCase() === addr) ? addr : null
}
