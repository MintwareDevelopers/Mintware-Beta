import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { proxy } from '../../proxy'

const req = (path: string, init?: { method?: string; cookies?: string }) =>
  new NextRequest(new URL(path, 'https://mintware.finance'), {
    method: init?.method ?? 'GET',
    headers: init?.cookies ? { cookie: init.cookies } : undefined,
  })

const nonceOf = (csp: string | null) => /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp ?? '')?.[1]

afterEach(() => vi.unstubAllEnvs())

describe('proxy CSP nonce', () => {
  it('gives each page response a fresh nonce on the response and the forwarded request', async () => {
    const a = await proxy(req('/markets'))
    const b = await proxy(req('/markets'))
    const na = nonceOf(a.headers.get('content-security-policy'))
    expect(na).toBeTruthy()
    expect(na).not.toBe(nonceOf(b.headers.get('content-security-policy')))
    // NextResponse.next({ request: { headers } }) forwards overridden request headers this way.
    expect(a.headers.get('x-middleware-request-x-nonce')).toBe(na)
    expect(nonceOf(a.headers.get('x-middleware-request-content-security-policy'))).toBe(na)
  })

  it('keeps the treasury badge frameable and everything else unframeable', async () => {
    expect((await proxy(req('/org/acme/badge'))).headers.get('content-security-policy')).toContain('frame-ancestors *')
    expect((await proxy(req('/'))).headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })

  it('does not add a page policy to API routes', async () => {
    const res = await proxy(req('/api/markets'))
    expect(res.headers.get('content-security-policy')).toBeNull()
  })

  it('still applies the /app hard gate before the nonce when enabled', async () => {
    vi.stubEnv('TEAM_HARD_GATE', 'true')
    const res = await proxy(req('/app/team'))
    expect(res.status).toBeGreaterThanOrEqual(300)
    expect(res.status).toBeLessThan(400)
    expect(res.headers.get('location')).toContain('next=%2Fapp%2Fteam')
  })

  it('passes /app through with a nonce when the hard gate is off', async () => {
    const res = await proxy(req('/app/markets'))
    expect(res.status).toBe(200)
    expect(nonceOf(res.headers.get('content-security-policy'))).toBeTruthy()
  })

  it('still rate-limits protected API endpoints', async () => {
    let last = 0
    for (let i = 0; i < 25; i++) last = (await proxy(req('/api/swap/quote', { method: 'POST' }))).status
    expect(last).toBe(429)
  })
})
