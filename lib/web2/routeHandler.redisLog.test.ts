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
  createHandler(async (_req, ctx) => ctx.json({ ok: true }), { rateLimit: { max: 1, windowMs: 1000 } })
  const output = vi.mocked(console.warn).mock.calls.flat().join(' ')
  expect(output).toContain(`rate limiter INACTIVE`)
  expect(output).toContain(reason)
  expect(output).not.toContain('private-host')
  expect(output).not.toContain('mock-token')
  expect(console.warn).toHaveBeenCalledTimes(1)
  expect(limiter).not.toHaveBeenCalled()
  expect(redis).toHaveBeenCalledTimes(url && token ? 1 : 0)
})

it('keeps constructor acceptance and fallback behavior unchanged', async () => {
  // Diagnostics must not add an HTTPS/host enforcement gate to getRedis.
  vi.stubEnv('KV_REST_API_URL', 'http://custom-redis.test')
  vi.stubEnv('STORAGE_REST_API_TOKEN', 'mock-token')
  const { createHandler } = await import('./routeHandler')
  createHandler(async (_req, ctx) => ctx.json({ ok: true }), { rateLimit: { max: 1, windowMs: 1000 } })
  expect(redis).toHaveBeenCalledExactlyOnceWith({ url: 'http://custom-redis.test', token: 'mock-token' })
  expect(console.info).toHaveBeenCalledWith('[routeHandler] rate limiter ACTIVE — Redis configured')
  expect(limiter).toHaveBeenCalledTimes(1)
})
