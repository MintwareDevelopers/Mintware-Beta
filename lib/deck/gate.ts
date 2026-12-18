import { createHash, timingSafeEqual } from 'crypto'

// Password investors type to unlock /deck. UNSET ⇒ the gate is closed to everyone
// (fail-closed) — nothing behind it renders until DECK_PASSWORD is set in the env.
export const DECK_PASSWORD = process.env.DECK_PASSWORD ?? ''

export const DECK_COOKIE = 'mw_deck'

// Opaque cookie token derived from the password — the literal password never sits in
// the cookie, and the cookie can't be forged without knowing the password.
export function deckToken(): string {
  return DECK_PASSWORD ? createHash('sha256').update(`mw-deck:${DECK_PASSWORD}`).digest('hex') : ''
}

// A SEPARATE gate for the investor data room at /dataroom — its own password (DATAROOM_PASSWORD)
// and its own cookie, so it can be shared independently of the deck. Same fail-closed posture:
// unset ⇒ nobody gets in.
export const DATAROOM_PASSWORD = process.env.DATAROOM_PASSWORD ?? ''

export const DATAROOM_COOKIE = 'mw_dataroom'

export function dataroomToken(): string {
  return DATAROOM_PASSWORD ? createHash('sha256').update(`mw-dataroom:${DATAROOM_PASSWORD}`).digest('hex') : ''
}

// ── Unlock-attempt hardening (self-audit 2026-12 API-AUTH-07) ──────────────────────
// Shared by /api/deck/unlock, /api/dataroom/unlock and /api/v2/unlock.

/** Constant-time password comparison (hashes both sides so lengths never leak). */
export function passwordMatches(input: string, expected: string): boolean {
  if (!expected) return false
  const a = createHash('sha256').update(input).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

// In-memory per-IP limit on FAILED unlock attempts. It works without Upstash (the
// declared createHandler rateLimit is a no-op when Redis is unset). Per-instance, so
// it bounds — not eliminates — distributed guessing.
export const UNLOCK_MAX_FAILURES = 10
export const UNLOCK_WINDOW_MS = 15 * 60 * 1000
const UNLOCK_MAX_KEYS = 10_000

const unlockFailures = new Map<string, { count: number; resetAt: number }>()

export function unlockClientIp(req: { headers: { get(name: string): string | null } }): string {
  return req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown'
}

function unlockKey(gate: string, ip: string): string {
  return `${gate}:${ip}`
}

/** True while this IP still has failed attempts left for this gate. */
export function unlockAttemptAllowed(gate: string, ip: string, now = Date.now()): boolean {
  const entry = unlockFailures.get(unlockKey(gate, ip))
  if (!entry || entry.resetAt <= now) return true
  return entry.count < UNLOCK_MAX_FAILURES
}

export function recordUnlockFailure(gate: string, ip: string, now = Date.now()): void {
  const key = unlockKey(gate, ip)
  const entry = unlockFailures.get(key)
  if (!entry || entry.resetAt <= now) {
    if (unlockFailures.size >= UNLOCK_MAX_KEYS) {
      for (const [k, v] of unlockFailures) if (v.resetAt <= now) unlockFailures.delete(k)
      // Still full: drop the oldest-inserted key rather than grow without bound.
      if (unlockFailures.size >= UNLOCK_MAX_KEYS) {
        const oldest = unlockFailures.keys().next().value
        if (oldest !== undefined) unlockFailures.delete(oldest)
      }
    }
    unlockFailures.set(key, { count: 1, resetAt: now + UNLOCK_WINDOW_MS })
    return
  }
  entry.count += 1
}

export function clearUnlockFailures(gate: string, ip: string): void {
  unlockFailures.delete(unlockKey(gate, ip))
}

/** Test-only: reset the in-memory limiter. */
export function __resetUnlockLimiterForTests(): void {
  unlockFailures.clear()
}
