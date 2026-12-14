import { describe, expect, it } from 'vitest'
import { API_CSP, buildPageCsp, createNonce, isFrameablePath } from './csp'

const directive = (csp: string, name: string) =>
  csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `))!.split(/\s+/).slice(1)

describe('page CSP', () => {
  const nonce = createNonce()
  const prod = buildPageCsp({ nonce, isDev: false })

  it('allows scripts only by nonce (no unsafe-inline, no eval in production)', () => {
    const script = directive(prod, 'script-src')
    expect(script).toContain(`'nonce-${nonce}'`)
    expect(script).toContain("'strict-dynamic'")
    expect(script).not.toContain("'unsafe-inline'")
    expect(script).not.toContain("'unsafe-eval'")
  })

  it('adds unsafe-eval only in development', () => {
    expect(directive(buildPageCsp({ nonce, isDev: true }), 'script-src')).toContain("'unsafe-eval'")
  })

  it('blocks plugins, base-tag hijack, foreign form posts and framing', () => {
    expect(directive(prod, 'object-src')).toEqual(["'none'"])
    expect(directive(prod, 'base-uri')).toEqual(["'self'"])
    expect(directive(prod, 'form-action')).toEqual(["'self'"])
    expect(directive(prod, 'frame-ancestors')).toEqual(["'none'"])
  })

  it('lets only the public treasury badge be framed', () => {
    expect(isFrameablePath('/org/acme/badge')).toBe(true)
    expect(isFrameablePath('/org/acme/treasury')).toBe(false)
    expect(isFrameablePath('/org/acme/badge/x')).toBe(false)
    expect(directive(buildPageCsp({ nonce, isDev: false, frameable: true }), 'frame-ancestors')).toEqual(['*'])
  })

  it('rejects a malformed nonce instead of emitting a broken policy', () => {
    expect(() => buildPageCsp({ nonce: "x' 'unsafe-inline", isDev: false })).toThrow()
  })

  it('creates a fresh, unpredictable nonce each time', () => {
    const seen = new Set(Array.from({ length: 200 }, () => createNonce()))
    expect(seen.size).toBe(200)
    for (const n of seen) expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/)
  })

  it('API responses run no script and cannot be framed', () => {
    expect(API_CSP).toContain("default-src 'none'")
    expect(API_CSP).toContain("frame-ancestors 'none'")
  })
})
