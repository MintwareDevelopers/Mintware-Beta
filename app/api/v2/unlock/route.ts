import { NextResponse } from 'next/server'
import { createHandler } from '@/lib/web2/routeHandler'
import {
  clearUnlockFailures,
  passwordMatches,
  recordUnlockFailure,
  unlockAttemptAllowed,
  unlockClientIp,
} from '@/lib/deck/gate'
import { V2_PASSWORD, V2_COOKIE, v2Token } from '@/lib/v2/gate'

// Investor unlock for the V2 vision. Validates the password server-side and sets an http-only cookie
// holding the derived token. Fail-closed: 503 while V2_PASSWORD is unset.
// Self-audit 2026-12 API-AUTH-07: constant-time compare, an in-memory per-IP limit on failed
// attempts (works without Upstash), plus the declared createHandler rateLimit.
export const dynamic = 'force-dynamic'

const GATE = 'v2'

export const POST = createHandler(async (req, ctx) => {
  if (!V2_PASSWORD) return ctx.json({ ok: false, error: 'gate_not_configured' }, 503)
  const ip = unlockClientIp(req)
  if (!unlockAttemptAllowed(GATE, ip)) {
    return ctx.json({ ok: false, error: 'too_many_attempts' }, 429)
  }
  const body = (await req.json().catch(() => ({}))) as { password?: string }
  if (!passwordMatches(String(body.password ?? ''), V2_PASSWORD)) {
    recordUnlockFailure(GATE, ip)
    return ctx.json({ ok: false, error: 'wrong_password' }, 401)
  }
  clearUnlockFailures(GATE, ip)
  const res = ctx.json({ ok: true })
  res.cookies.set(V2_COOKIE, v2Token(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
  return res
}, { auth: 'none', rateLimit: { scope: 'v2-unlock', max: 10, windowMs: 60_000 } })

// Lock back to V1 (clear the cookie).
export async function DELETE() {
  const res = NextResponse.json({ ok: true })
  res.cookies.set(V2_COOKIE, '', { path: '/', maxAge: 0 })
  return res
}
