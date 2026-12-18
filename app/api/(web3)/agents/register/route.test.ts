// Self-audit 2026-12 API-AUTH-06: a claimed ERC-8004 id must be owned on-chain by the registering
// wallet (fail closed when unreadable), and self-reported MWP hashes no longer move the public score.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { buildAgentMwpMessage, buildAgentRegisterMessage } from '@/lib/web3/signedActionMessages'

type Row = Record<string, unknown>
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  owner: vi.fn(),
}))

function from(table: string) {
  const rows = () => (h.tables[table] ??= [])
  const filters: Array<(r: Row) => boolean> = []
  let patch: Row | null = null
  const run = () => rows().filter((r) => filters.every((f) => f(r)))
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    update: (p: Row) => { patch = p; return b },
    insert: async (row: Row) => {
      if (table === 'ai_agent_mwp_hashes' && rows().some((r) => r.mwp_hash === row.mwp_hash && r.address === row.address)) return { error: { code: '23505', message: 'dup' } }
      rows().push({ ...row }); return { error: null }
    },
    upsert: async (row: Row, opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) => {
      const k = opts.onConflict!
      const hit = rows().find((r) => r[k] === row[k])
      if (hit) { if (!opts.ignoreDuplicates) Object.assign(hit, row) } else rows().push({ interpretability: 0, mwp_submissions: 0, ...row })
      return { error: null }
    },
    then: (resolve: (v: unknown) => void) => {
      if (patch) for (const r of run()) Object.assign(r, patch)
      resolve({ data: run(), error: null })
    },
  }
  return b
}

vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ from }) }))
vi.mock('./erc8004Owner', () => ({ readErc8004Owner: h.owner }))

const post = (body: unknown) =>
  new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function register(acct: ReturnType<typeof privateKeyToAccount>, erc8004TokenId?: number) {
  const { POST } = await import('./route')
  const address = acct.address.toLowerCase()
  const issuedAt = Date.now()
  const authMessage = buildAgentRegisterMessage({ address, issuedAt, erc8004TokenId, agentName: 'Agent' })
  return POST(post({ address, issuedAt, erc8004TokenId, agentName: 'Agent', authMessage, authSignature: await acct.signMessage({ message: authMessage }) }) as never)
}

describe('POST /api/agents/register — ERC-8004 ownership', () => {
  beforeEach(() => { h.tables = {}; h.owner.mockReset() })

  it('registers without a token id and never reads the registry', async () => {
    const res = await register(privateKeyToAccount(generatePrivateKey()))
    expect(res.status).toBe(200)
    expect(h.owner).not.toHaveBeenCalled()
    expect(h.tables.ai_agent_profiles[0].erc8004_token_id).toBeNull()
  })

  it('links a token the wallet owns on-chain', async () => {
    const acct = privateKeyToAccount(generatePrivateKey())
    h.owner.mockResolvedValue({ ok: true, owner: acct.address.toLowerCase() })
    const res = await register(acct, 42)
    expect(res.status).toBe(200)
    expect(h.owner).toHaveBeenCalledWith(42n)
    expect(h.tables.ai_agent_profiles[0].erc8004_token_id).toBe(42)
  })

  it('refuses a token owned by someone else (e.g. claiming #37297)', async () => {
    h.owner.mockResolvedValue({ ok: true, owner: '0x' + '11'.repeat(20) })
    const res = await register(privateKeyToAccount(generatePrivateKey()), 37297)
    expect(res.status).toBe(403)
    expect(h.tables.ai_agent_profiles ?? []).toHaveLength(0)
  })

  it('refuses a nonexistent token', async () => {
    h.owner.mockResolvedValue({ ok: false, reason: 'not_found' })
    expect((await register(privateKeyToAccount(generatePrivateKey()), 9)).status).toBe(403)
  })

  it('fails closed when ownership cannot be read', async () => {
    h.owner.mockResolvedValue({ ok: false, reason: 'unverifiable' })
    const res = await register(privateKeyToAccount(generatePrivateKey()), 9)
    expect(res.status).toBe(503)
    expect(h.tables.ai_agent_profiles ?? []).toHaveLength(0)
  })
})

describe('POST /api/agents/mwp — self-reported hashes do not move the score', () => {
  beforeEach(() => { h.tables = {}; h.owner.mockReset() })

  it('records submissions but leaves interpretability at 0', async () => {
    const acct = privateKeyToAccount(generatePrivateKey())
    expect((await register(acct)).status).toBe(200)
    const { POST: mwp } = await import('../mwp/route')
    const address = acct.address.toLowerCase()
    for (let i = 0; i < 3; i++) {
      const issuedAt = Date.now() + i
      const mwpHash = '0x' + i.toString(16).padStart(64, '0')
      const authMessage = buildAgentMwpMessage({ address, mwpHash, issuedAt })
      const res = await mwp(post({ address, mwpHash, issuedAt, authMessage, authSignature: await acct.signMessage({ message: authMessage }) }) as never)
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ ok: true, bonus: 0, newCount: i + 1 })
    }
    const score = h.tables.ai_agent_scores.find((r) => r.address === address)!
    expect(score.interpretability).toBe(0)
    expect(score.mwp_submissions).toBe(3)
    expect(score.is_transparent).toBe(true)
  })
})
