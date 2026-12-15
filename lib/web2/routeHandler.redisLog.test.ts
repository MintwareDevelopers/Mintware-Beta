import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { redis, limiter } = vi.hoisted(() => ({ redis: vi.fn(), limiter: vi.fn() }))
vi.mock('@upstash/redis', () => ({ Redis: redis }))
vi.mock('@upstash/ratelimit', () => ({ Ratelimit: Object.assign(limiter, { slidingWindow: vi.fn() }) }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: vi.fn() }))

beforeEach(() => {
  vi.resetModules()
  redis.mockReset().mockImplementation(function () {})
  limiter.mockReset().mockImplementation(function () {})
  for (const prefix of ['UPSTASH_REDIS_REST', 'KV_REST_API', 'STORAGE_REST_API']) {
    vi.stubEnv(`${prefix}_URL`, undefined)
    vi.stubEnv(`${prefix}_TOKEN`, undefined)
  }
  // Exercise the real cold-start path, without any external clients.
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('VITEST', '')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

it.each([
  [undefined, 'mock-token', 'missing URL'],
  ['https://db.upstash.io', undefined, 'missing token'],
  ['redis://private-host', 'mock-token', 'not https'],
  ['https://[private-host', 'mock-token', 'unparseable URL'],
  ['https://private-host.upstash.io', 'mock-token', 'initialization failed (URL checks passed)'],
])('redacts boot failure for %s', async (url, token, reason) => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', url)
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', token)
  redis.mockImplementation(function () { throw new Error(`secret input ${url} ${token}`) })
  const { createHandler } = await import('./routeHandler')
  createHandler(async (_req, ctx) => ctx.json({ ok: true }), { rateLimit: { scope: 'test', max: 1, windowMs: 1000 } })
  const output = vi.mocked(console.warn).mock.calls.flat().join(' ')
  expect(output).toContain(`rate limiter INACTIVE`)
  expect(output).toContain(reason)
  expect(output).not.toContain('private-host')
  expect(output).not.toContain('mock-token')
  expect(console.warn).toHaveBeenCalledTimes(1)
  expect(limiter).not.toHaveBeenCalled()
  expect(redis).toHaveBeenCalledTimes(reason.startsWith('initialization') ? 1 : 0)
})

it.each([
  ' https://db.upstash.io ', '"https://db.upstash.io"', "'https://db.upstash.io/'", 'db.upstash.io', 'https://custom-redis.test',
])('activates for a correctable or plain https address: %s', async (url) => {
  vi.stubEnv('KV_REST_API_URL', url)
  vi.stubEnv('KV_REST_API_TOKEN', ' mock-token ')
  const { createHandler } = await import('./routeHandler')
  createHandler(async (_req, ctx) => ctx.json({ ok: true }), { rateLimit: { scope: 'test', max: 1, windowMs: 1000 } })
  expect(redis).toHaveBeenCalledExactlyOnceWith({ url: url === 'https://custom-redis.test' ? url : 'https://db.upstash.io', token: 'mock-token', retry: false })
  expect(console.info).toHaveBeenCalledWith('[routeHandler] rate limiter ACTIVE — Redis configured')
})

it.each(['http://db.upstash.io', 'https://user:pass@db.upstash.io', 'https://db.upstash.io/path'])('stays inactive for %s', async (url) => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', url)
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'mock-token')
  const { createHandler } = await import('./routeHandler')
  createHandler(async (_req, ctx) => ctx.json({ ok: true }), { rateLimit: { scope: 'test', max: 1, windowMs: 1000 } })
  expect(redis).not.toHaveBeenCalled()
  expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).not.toContain('user:pass')
})

it('counts per route by first IP, returns 429, and never logs the IP', async () => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://db.upstash.io')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'mock-token')
  const limit = vi.fn().mockResolvedValue({ success: false })
  limiter.mockImplementation(function () { return { limit } })
  const { createHandler } = await import('./routeHandler')
  const ok = async (_req: unknown, ctx: { json: (d: unknown) => never }) => ctx.json({ ok: true })
  const a = createHandler(ok as never, { rateLimit: { scope: 'a', max: 1, windowMs: 1000 } })
  createHandler(ok as never, { rateLimit: { scope: 'b', max: 1, windowMs: 1000 } })
  expect(limiter.mock.calls.map(([c]) => c.prefix)).toEqual(['mw_rl:a', 'mw_rl:b'])
  const { NextRequest } = await import('next/server')
  const request = () => new NextRequest('https://x.test', { headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } })
  expect((await a(request())).status).toBe(429)
  expect(limit).toHaveBeenCalledWith('203.0.113.7')
  expect(vi.mocked(console.warn).mock.calls.flat().map(x => JSON.stringify(x)).join(' ')).not.toContain('203.0.113.7')
  // An Upstash outage must not block visitors.
  limit.mockRejectedValue(new Error('down'))
  expect((await a(request())).status).toBe(200)
})

it('declares a unique scope for every rate-limited route', async () => {
  const { globSync, readFileSync } = await import('node:fs')
  const scopes = globSync('app/api/**/route.ts').flatMap(f => [...readFileSync(f, 'utf8').matchAll(/rateLimit:\s*\{\s*scope: '([^']+)'/g)].map(m => m[1]))
  expect(scopes.length).toBeGreaterThanOrEqual(14)
  expect(new Set(scopes).size).toBe(scopes.length)
})

it.each(['error', 'timeout'])('an unreachable Redis (%s) costs one attempt, then is skipped for a minute', async (mode) => {
  vi.useFakeTimers()
  try {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://db.upstash.io')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'mock-token')
    const limit = vi.fn(async () => { if (mode === 'error') throw new Error('fetch failed'); return { success: true, reason: 'timeout' } })
    limiter.mockImplementation(function () { return { limit } })
    const { createHandler } = await import('./routeHandler')
    const { NextRequest } = await import('next/server')
    const route = createHandler(async (_req, ctx) => ctx.json({ ok: true }), { rateLimit: { scope: 'a', max: 1, windowMs: 1000 } })
    const call = async () => (await route(new NextRequest('https://x.test'))).status
    expect(limiter.mock.calls[0][0].timeout).toBe(1000)
    expect([await call(), await call(), await call()]).toEqual([200, 200, 200])
    expect(limit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_001)
    await call()
    expect(limit).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})
