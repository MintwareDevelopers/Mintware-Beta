// Self-audit 2026-12 API-AUTH-07: password unlock endpoints are attempt-limited per IP (in memory,
// independent of Upstash) and compare in constant time.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = (password: string, ip = '203.0.113.7') =>
  new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ password }) })

describe.each([
  ['deck', 'DECK_PASSWORD', '@/app/api/deck/unlock/route', 'mw_deck'],
  ['dataroom', 'DATAROOM_PASSWORD', '@/app/api/dataroom/unlock/route', 'mw_dataroom'],
  ['v2', 'V2_PASSWORD', '@/app/api/v2/unlock/route', 'mw_v2'],
])('%s unlock', (_gate, envName, modPath, cookie) => {
  beforeEach(() => {
    vi.resetModules()
    process.env[envName] = 'correct-horse'
  })

  async function load() {
    const gate = await import('@/lib/deck/gate')
    gate.__resetUnlockLimiterForTests()
    return { ...(await import(/* @vite-ignore */ modPath)), gate }
  }

  it('locks an IP out after repeated failures, even for the right password, without affecting other IPs', async () => {
    const { POST, gate } = await load()
    for (let i = 0; i < gate.UNLOCK_MAX_FAILURES; i++) expect((await POST(post(`guess${i}`) as never)).status).toBe(401)
    expect((await POST(post('guess-x') as never)).status).toBe(429)
    expect((await POST(post('correct-horse') as never)).status).toBe(429)
    const other = await POST(post('correct-horse', '198.51.100.9') as never)
    expect(other.status).toBe(200)
    expect(other.headers.get('set-cookie')).toContain(`${cookie}=`)
  })

  it('a success clears the failure count', async () => {
    const { POST, gate } = await load()
    for (let i = 0; i < gate.UNLOCK_MAX_FAILURES - 1; i++) await POST(post(`guess${i}`) as never)
    expect((await POST(post('correct-horse') as never)).status).toBe(200)
    for (let i = 0; i < gate.UNLOCK_MAX_FAILURES; i++) expect((await POST(post(`again${i}`) as never)).status).toBe(401)
  })

  it('stays fail-closed when the password is unset', async () => {
    delete process.env[envName]
    const { POST } = await load()
    expect((await POST(post('') as never)).status).toBe(503)
  })
})

describe('passwordMatches / limiter window', () => {
  it('compares exactly and rejects an empty expected value', async () => {
    const { passwordMatches } = await import('@/lib/deck/gate')
    expect(passwordMatches('abc', 'abc')).toBe(true)
    expect(passwordMatches('abc', 'abd')).toBe(false)
    expect(passwordMatches('abc', 'abcd')).toBe(false)
    expect(passwordMatches('', '')).toBe(false)
  })

  it('the lockout expires after the window', async () => {
    const g = await import('@/lib/deck/gate')
    g.__resetUnlockLimiterForTests()
    const t0 = 1_000_000
    for (let i = 0; i < g.UNLOCK_MAX_FAILURES; i++) g.recordUnlockFailure('deck', 'ip', t0)
    expect(g.unlockAttemptAllowed('deck', 'ip', t0 + 1)).toBe(false)
    expect(g.unlockAttemptAllowed('dataroom', 'ip', t0 + 1)).toBe(true)
    expect(g.unlockAttemptAllowed('deck', 'ip', t0 + g.UNLOCK_WINDOW_MS + 1)).toBe(true)
  })
})
