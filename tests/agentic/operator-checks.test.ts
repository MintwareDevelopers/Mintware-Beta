import { describe, it, expect, vi } from 'vitest'
import { consoleAdmins, HELP } from '../../scripts/agentic/console-admins'
import { rateLimitCheck } from '../../scripts/agentic/rate-limit-check'
import { activeRole, type MintwareOrgMeta } from '../../lib/auth/rbac'

const env = { PRIVY_APP_ID: 'mock-app-id', PRIVY_APP_SECRET: 'mock-secret' }
const admin = { memberships: [{ orgId: 'a', role: 'admin' as const }] }
const wallet = '0x123456789012345678901234567890123456783fA2'
const user = (meta: unknown) => ({ custom_metadata: meta, email: 'private@example.test', name: 'Private Name', linked_accounts: [
  { type: 'email', address: 'private@example.test' }, { type: 'wallet', address: wallet }, { type: 'wallet', address: '0xSECONDwallet' },
] })
const page = (data: unknown[], next_cursor: string | null = null) => new Response(JSON.stringify({ data, next_cursor }))

describe('console admin inventory (mocked fetch only)', () => {
  it('paginates, matches activeRole, and emits only counts and first-wallet suffixes', async () => {
    const metas = [admin, {}, { role: 'admin' },
      { memberships: [{ orgId: 'a', role: 'admin' }, { orgId: 'b', role: 'member' }] },
      { activeOrgId: 'b', memberships: [{ orgId: 'a', role: 'admin' }, { orgId: 'b', role: 'member' }] },
      { activeOrgId: 'a', memberships: [{ orgId: 'a', role: 'admin' }, { orgId: 'b', role: 'member' }] },
      { activeOrgId: 'missing', ...admin }, { memberships: [{ orgId: 'a', role: 'owner' }] },
    ]
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page(metas.slice(0, 4).map(user), 'cursor +/'))
      .mockResolvedValueOnce(page(metas.slice(4).map(user)))
    const lines: string[] = []
    expect(await consoleAdmins(env, fetcher, (line) => lines.push(line))).toBe(0)
    expect(lines).toEqual([`Total users scanned: ${metas.length}`, `Admin users: ${metas.filter((m) => activeRole(m as MintwareOrgMeta) === 'admin').length}`, '…3fA2', '…3fA2'])
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(new URL(String(fetcher.mock.calls[1][0])).searchParams.get('cursor')).toBe('cursor +/')
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('limit')).toBe('100')
    const output = lines.join('\n')
    for (const value of [wallet, 'private@example.test', 'Private Name', env.PRIVY_APP_ID, env.PRIVY_APP_SECRET, 'SECONDwallet']) expect(output).not.toContain(value)
  })
  it('handles no wallet and smart wallets without exposing full short or malformed addresses', async () => {
    const users = [undefined, [{ type: 'smart_wallet', address: wallet }], [{ type: 'wallet', address: 'abcd' }], [{ type: 'wallet', address: 'bad\naddress' }]]
      .map((linked_accounts) => ({ custom_metadata: admin, linked_accounts }))
    const write = vi.fn()
    expect(await consoleAdmins(env, vi.fn<typeof fetch>().mockResolvedValue(page(users)), write)).toBe(0)
    expect(write.mock.calls.flat()).toEqual(['Total users scanned: 4', 'Admin users: 4', '(no linked wallet)', '…3fA2', '(no linked wallet)', '(no linked wallet)'])
  })
  it('fails silently on missing credentials, API errors, malformed pages and cursor loops', async () => {
    const write = vi.fn()
    const unused = vi.fn<typeof fetch>()
    expect(await consoleAdmins({}, unused, write)).toBe(1)
    expect(unused).not.toHaveBeenCalled()
    for (const fetcher of [
      vi.fn<typeof fetch>().mockRejectedValue(new Error(wallet)),
      vi.fn<typeof fetch>().mockResolvedValue(new Response(wallet, { status: 401 })),
      vi.fn<typeof fetch>().mockImplementation(async () => page([user(admin)], 'repeat')),
      vi.fn<typeof fetch>().mockResolvedValue(new Response('{}')),
    ]) expect(await consoleAdmins(env, fetcher, write)).toBe(1)
    expect(write).not.toHaveBeenCalled()
    expect(HELP).toContain(JSON.stringify({ activeOrgId: 'org_id', memberships: [{ orgId: 'org_id', role: 'admin' }] }))
  })
})

describe('offline Redis configuration check', () => {
  it.each(['UPSTASH_REDIS_REST', 'KV_REST_API', 'STORAGE_REST_API'])('supports %s without exposing values', (prefix) => {
    const lines: string[] = []
    const url = 'https://private-db.upstash.io'
    expect(rateLimitCheck({ [`${prefix}_URL`]: url, [`${prefix}_TOKEN`]: 'private-token' }, (s) => lines.push(s))).toBe(0)
    expect(lines.join('\n')).toContain(`URL variable: ${prefix}_URL`)
    expect(lines.join('\n')).not.toContain(url)
    expect(lines.join('\n')).not.toContain('private-token')
  })
  it.each([undefined, '', 'redis://db.upstash.io', 'https://[broken', 'https://upstash.io.evil.test'])('fails for invalid URL %s', (url) => {
    expect(rateLimitCheck({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: 'mock' }, vi.fn())).toBe(1)
  })
  it('requires a token and preserves nullish URL and independent token precedence', () => {
    expect(rateLimitCheck({ KV_REST_API_URL: 'https://db.upstash.io' }, vi.fn())).toBe(1)
    expect(rateLimitCheck({ UPSTASH_REDIS_REST_URL: '', KV_REST_API_URL: 'https://db.upstash.io', KV_REST_API_TOKEN: 'mock' }, vi.fn())).toBe(1)
    expect(rateLimitCheck({ UPSTASH_REDIS_REST_URL: 'https://db.upstash.io', KV_REST_API_TOKEN: 'mock' }, vi.fn())).toBe(0)
    expect(rateLimitCheck({ KV_REST_API_URL: 'https://db.upstash.io', UPSTASH_REDIS_REST_TOKEN: '', KV_REST_API_TOKEN: 'mock' }, vi.fn())).toBe(1)
  })
})
