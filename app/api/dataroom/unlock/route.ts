import { createHandler } from '@/lib/web2/routeHandler'
import {
  clearUnlockFailures,
  passwordMatches,
  recordUnlockFailure,
  unlockAttemptAllowed,
  unlockClientIp,
} from '@/lib/deck/gate'
import { DATAROOM_PASSWORD, DATAROOM_COOKIE, dataroomToken } from '@/lib/deck/gate'

// Server-side gate for the investor data room: validate the password against DATAROOM_PASSWORD
// and, on success, set an http-only cookie holding the derived token. The data-room HTML is never
// sent to a caller without a valid cookie (the /dataroom server component checks it). Fail-closed
// if unset. Separate from the /deck gate — its own password and cookie.
// Self-audit 2026-12 API-AUTH-07: constant-time compare, an in-memory per-IP limit on failed
// attempts (works without Upstash), plus the declared createHandler rateLimit.
export const dynamic = 'force-dynamic'

const GATE = 'dataroom'

export const POST = createHandler(async (req, ctx) => {
  if (!DATAROOM_PASSWORD) return ctx.json({ ok: false, error: 'gate_not_configured' }, 503)
  const ip = unlockClientIp(req)
  if (!unlockAttemptAllowed(GATE, ip)) {
    return ctx.json({ ok: false, error: 'too_many_attempts' }, 429)
  }
  const body = (await req.json().catch(() => ({}))) as { password?: string }
  if (!passwordMatches(String(body.password ?? ''), DATAROOM_PASSWORD)) {
    recordUnlockFailure(GATE, ip)
    return ctx.json({ ok: false, error: 'wrong_password' }, 401)
  }
  clearUnlockFailures(GATE, ip)
  const res = ctx.json({ ok: true })
  res.cookies.set(DATAROOM_COOKIE, dataroomToken(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
  return res
}, { auth: 'none', rateLimit: { scope: 'dataroom-unlock', max: 10, windowMs: 60_000 } })
