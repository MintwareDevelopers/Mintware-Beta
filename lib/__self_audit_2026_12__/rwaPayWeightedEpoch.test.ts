import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computeWeightedDistribution } from '@/lib/rewards/vault/weightedDistribution'
import { buildTwoTokenMerkleTree } from '@/lib/rewards/vault/twoTokenMerkleBuilder'

const mocks = vi.hoisted(() => ({
  build: vi.fn(), submit: vi.fn(), percentile: vi.fn(),
}))
vi.mock('@/lib/web2/routeHandler', () => ({ createHandler: (fn: unknown) => fn }))
vi.mock('@/lib/constants', () => ({ CHAIN_RPC: { base: 'http://unused.invalid', base_sepolia: 'http://unused.invalid' } }))
vi.mock('@/lib/rewards/vault/attributionSnapshot', () => ({ getAttributionPercentile: mocks.percentile }))
vi.mock('@/lib/rewards/vault/weightedEpochCloser', async (original) => ({
  ...await original<typeof import('@/lib/rewards/vault/weightedEpochCloser')>(),
  submitCloseEpoch: mocks.submit,
}))
vi.mock('@/lib/rewards/vault/weightedEpochOrchestrator', () => ({
  buildAndSignWeightedEpoch: mocks.build,
  ScoreSourceUnavailableError: class extends Error {},
}))
import { POST } from '@/app/api/(rewards)/cron/vault-weighted-epoch-close/route'

const wallet = '0x0000000000000000000000000000000000000001'
function signed(root: string) {
  return {
    merkleRoot: root, total0Wei: '100', total1Wei: '0',
    leaves: [{ wallet, amount0Wei: '100', amount1Wei: '0', proof: [] }],
    treeDump: { root }, marginRequired: { amount0: 0, amount1: 0 },
    closeEpochArgs: { merkleRoot: root },
  }
}

function harness(persistError = false) {
  let persisted: any
  const vaultUpdates: any[] = []
  const vault = {
    id: 'test-vault', chain_id: 84532, weighted_distributor_address: wallet,
    weighted_distributor_vault_id: `0x${'01'.repeat(32)}`, token0_decimals: 6,
    token1_decimals: 6, current_epoch: 1, epoch_ends_at: '2020-01-01', fees0: 0.0001, fees1: 0,
  }
  const from = vi.fn((table: string) => {
    if (table === 'social_vaults') return {
      select: () => ({ not: async () => ({ data: [vault], error: null }) }),
      update: (row: any) => { vaultUpdates.push(row); return { eq: async () => ({ data: null, error: null }) } },
    }
    if (table === 'vault_lp_positions') return { select: () => ({ eq: () => ({ eq: async () => ({ data: [{
      wallet, liquidity_units: 100, lock_tier: 'flex', deposited_at: '2026-12-01',
    }], error: null }) }) }) }
    if (table === 'referral_records') return { select: () => ({ in: async () => ({ data: [], error: null }) }) }
    if (table === 'vault_weighted_epochs') return { upsert: async (row: any) => {
      if (persistError) return { data: null, error: { message: 'simulated database outage' } }
      persisted = row
      return { data: null, error: null }
    } }
    throw new Error(`Unexpected table ${table}`)
  })
  const ctx = { supabase: { from }, json: (data: unknown) => data, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }
  return { run: () => (POST as any)({}, ctx), persisted: () => persisted, vaultUpdates }
}

// Safety assertions intentionally FAIL against the audited implementation.
describe('rwaPay audit reproductions (RWAPAY-03/04/05)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // No key material is used: transaction submission and signing are fully mocked.
    vi.stubEnv('KEEPER_PRIVATE_KEY', 'configured-test-sentinel')
    mocks.percentile.mockResolvedValue(50)
    mocks.submit.mockResolvedValue('0xmock-pending-transaction')
    mocks.build.mockResolvedValue(signed(`0x${'aa'.repeat(32)}`))
  })

  it('RWAPAY-04: rounded allocations must not exceed the funded token pot', () => {
    const lps = [1, 2, 3].map((i) => ({
      wallet: `0x${i.toString().padStart(40, '0')}`, liquidityUnits: 1,
      lockTier: 'flex' as const, daysHeld: 0, attrPercentile: 0,
    }))
    const allocation = computeWeightedDistribution(lps, { amount0: 0.000002, amount1: 0 })
    const tree = buildTwoTokenMerkleTree(allocation.entries, 6, 6)
    expect(BigInt(tree.total0Wei)).toBeLessThanOrEqual(2n)
  })

  it('RWAPAY-03: a failed proof persistence must not be reported as closed', async () => {
    const h = harness(true)
    const result = await h.run()
    expect(h.persisted()).toBeUndefined()
    expect(result.closed).toBe(0)
  })

  it('RWAPAY-05: a successful close must advance the off-chain epoch counter', async () => {
    const h = harness()
    const result = await h.run()
    expect(result.closed).toBe(1)
    // The contract opens epoch N+1 on close; the cron must reconcile current_epoch (it never does).
    expect(h.vaultUpdates.length).toBeGreaterThan(0)
  })

  it('RWAPAY-05: a retry must not replace proofs for an already confirmed on-chain root', async () => {
    const confirmedRoot = `0x${'aa'.repeat(32)}`
    const nextRoot = `0x${'bb'.repeat(32)}`
    mocks.build.mockResolvedValueOnce(signed(confirmedRoot)).mockResolvedValueOnce(signed(nextRoot))
    const h = harness()
    // First submitted tx is assumed confirmed before the second cron run.
    await h.run()
    expect(h.persisted().merkle_root).toBe(confirmedRoot)
    // A later signature for the old DB epoch will revert on-chain, but writeContract
    // can still return its hash. No receipt/reconciliation is requested by the route.
    await h.run()
    expect(h.persisted().merkle_root).toBe(confirmedRoot)
  })
})
