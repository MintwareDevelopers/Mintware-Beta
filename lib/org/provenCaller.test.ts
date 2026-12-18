// Self-audit 2026-12 API-AUTH-08: org READ routes honour ?address only with a verified Privy session
// that owns it.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  verify: vi.fn(),
  snapshot: vi.fn(),
}))

function from(table: string) {
  const filters: Array<(r: Row) => boolean> = []
  let head = false
  const run = () => (h.tables[table] ?? []).filter((r) => filters.every((f) => f(r)))
  const b: Record<string, unknown> = {
    select: (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return b },
    eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    single: async () => { const r = run(); return r.length === 1 ? { data: r[0], error: null } : { data: null, error: { message: 'x' } } },
    then: (resolve: (v: unknown) => void) => resolve(head ? { count: run().length, error: null } : { data: run(), error: null }),
  }
  return b
}

vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ from }) }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: h.verify, PRIVY_TOKEN_COOKIE: 'privy-token' }))
vi.mock('@/lib/org/treasuryReader', () => ({
  rpcForChain: () => 'http://127.0.0.1:9',
  readSafeInfo: async () => null,
  makeTreasuryReader: () => ({ snapshot: h.snapshot, memberSuppliedUsdc: async () => 5n, owner: async () => '0x' + '0a'.repeat(20) }),
}))

const OWNER = '0x' + 'aa'.repeat(20)
const MEMBER = '0x' + 'bb'.repeat(20)
const ORG = '00000000-0000-4000-8000-000000000001'

const get = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers })

beforeEach(() => {
  h.verify.mockReset()
  h.snapshot.mockReset().mockResolvedValue({ navUsdc: 1000n })
  h.tables = {
    orgs: [{ id: ORG, name: 'Org', slug: 'org', owner_wallet: OWNER, treasury_vault_address: '0x' + 'cc'.repeat(20), treasury_chain_id: 84532, created_at: 'now' }],
    org_members: [{ org_id: ORG, wallet: MEMBER, role: 'admin', status: 'active', eas_uid: 'uid' }],
  }
})

describe('provenCallerAddress', () => {
  it('accepts the claim only when the verified session links that wallet (cookie or bearer)', async () => {
    const { provenCallerAddress } = await import('./provenCaller')
    h.verify.mockImplementation(async (t: string) => (t === 'good' ? { userId: 'u', role: null, walletAddresses: [MEMBER] } : null))
    expect(await provenCallerAddress(get('http://x', { cookie: 'a=b; privy-token=good' }), MEMBER.toUpperCase().replace('0X', '0x'))).toBe(MEMBER)
    expect(await provenCallerAddress(get('http://x', { authorization: 'Bearer good' }), MEMBER)).toBe(MEMBER)
    expect(await provenCallerAddress(get('http://x', { cookie: 'privy-token=good' }), OWNER)).toBeNull()
    expect(await provenCallerAddress(get('http://x', { cookie: 'privy-token=bad' }), MEMBER)).toBeNull()
    expect(await provenCallerAddress(get('http://x'), MEMBER)).toBeNull()
    expect(await provenCallerAddress(get('http://x', { cookie: 'privy-token=good' }), 'nope')).toBeNull()
  })
})

describe('GET /api/orgs/:id/treasury', () => {
  async function call(headers: Record<string, string> = {}, address = MEMBER) {
    const { GET } = await import('@/app/api/orgs/[id]/treasury/route')
    const res = await GET(get(`http://x/api/orgs/org/treasury?address=${address}`, headers) as never, { params: Promise.resolve({ id: 'org' }) })
    return res.json()
  }

  it('an unproven ?address gets only the public view', async () => {
    const body = await call()
    expect(h.verify).not.toHaveBeenCalled()
    expect(body.org.ownerWallet).toBeUndefined()
    expect(body.memberCount).toBeNull()
    expect(body.snapshot).toBeNull()
    expect(body.control).toBeNull()
    expect(body.member).toBeNull()
  })

  it('a session that does not own the claimed address still gets the public view', async () => {
    h.verify.mockResolvedValue({ userId: 'u', role: null, walletAddresses: ['0x' + 'dd'.repeat(20)] })
    const body = await call({ cookie: 'privy-token=t' })
    expect(body.member).toBeNull()
    expect(body.snapshot).toBeNull()
  })

  it('a member with a verified session gets the privileged view', async () => {
    h.verify.mockResolvedValue({ userId: 'u', role: null, walletAddresses: [MEMBER] })
    const body = await call({ cookie: 'privy-token=t' })
    expect(body.org.ownerWallet).toBe(OWNER)
    expect(body.memberCount).toBe(1)
    expect(body.snapshot).toEqual({ navUsdc: '1000' })
    expect(body.member).toMatchObject({ address: MEMBER, suppliedUsdc: '5', easUid: 'uid' })
  })

  it('a failed vault read does not echo the error text', async () => {
    h.snapshot.mockRejectedValue(new Error('HTTP request failed. URL: https://rpc.example.invalid/KEY'))
    const body = await call()
    expect(body.error).toBe('treasury_read_failed')
    expect(JSON.stringify(body)).not.toContain('KEY')
  })
})

describe('GET /api/orgs/mine', () => {
  async function call(headers: Record<string, string> = {}, address = MEMBER) {
    const { GET } = await import('@/app/api/orgs/mine/route')
    return GET(get(`http://x/api/orgs/mine?address=${address}`, headers) as never)
  }

  it('refuses an address the caller has not proven', async () => {
    const res = await call()
    expect(res.status).toBe(401)
    expect((await res.json()).orgs).toEqual([])
  })

  it('lists orgs for the session-owned wallet', async () => {
    h.verify.mockResolvedValue({ userId: 'u', role: null, walletAddresses: [OWNER] })
    h.tables.org_members = []
    const res = await call({ cookie: 'privy-token=t' }, OWNER)
    expect(res.status).toBe(200)
    expect((await res.json()).orgs).toEqual([expect.objectContaining({ id: ORG, role: 'owner', isOwner: true })])
  })
})
