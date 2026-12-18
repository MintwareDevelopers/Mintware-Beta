// Self-audit 2026-12 API-AUTH-03: an unhandled error's text (viem embeds the RPC URL) must never reach
// the caller; it is logged server-side under the request id instead.
import { describe, it, expect, vi } from 'vitest'
import { HttpRequestError } from 'viem'
import { createHandler } from './routeHandler'

const URL_WITH_KEY = 'https://rpc.example.invalid/v2/PROVIDER_KEY_PLACEHOLDER'

async function call(opts?: Parameters<typeof createHandler>[1]) {
  const h = createHandler(async () => { throw new HttpRequestError({ url: URL_WITH_KEY, status: 500 }) }, opts)
  return h(new Request('https://x.test/api/thing') as never)
}

describe('createHandler unhandled-error redaction', () => {
  it('returns a generic 500 with the request id header, never the thrown message', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call()
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ success: false, error: 'Internal error', code: 'INTERNAL_ERROR' })
    expect(JSON.stringify(body)).not.toContain('PROVIDER_KEY_PLACEHOLDER')
    expect(res.headers.get('X-Request-Id')).toBeTruthy()
    errSpy.mockRestore()
  })

  it('quiet routes also return the generic error', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const body = await (await call({ quiet: true })).json()
    expect(body.error).toBe('Internal error')
    errSpy.mockRestore()
  })
})
