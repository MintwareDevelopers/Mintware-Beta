// Regression tests for RWAPAY-03 / RWAPAY-05 (self-audit 2026-12): the weekly weighted
// epoch close must persist proofs before submitting, only report `closed` after a
// successful receipt, surface failures as non-2xx, never replace an existing tree, and
// advance the off-chain epoch counter after a confirmed close.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ build: vi.fn(), submit: vi.fn(), percentile: vi.fn() }))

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

import { POST } from './route'
import {
  CloseEpochNotSentError,
  CloseEpochOutcomeUnknownError,
  CloseEpochRevertedError,
} from '@/lib/rewards/vault/weightedEpochCloser'

const wallet = '0x0000000000000000000000000000000000000001'
const ROOT = `0x${'aa'.repeat(32)}`
const TX = `0x${'cd'.repeat(32)}` as `0x${string}`

function signed(root = ROOT) {
  return {
    merkleRoot: root, total0Wei: '100', total1Wei: '0',
    leaves: [{ wallet, amount0Wei: '100', amount1Wei: '0', proof: [] }],
    treeDump: { root }, marginRequired: { amount0: 0, amount1: 0 },
    closeEpochArgs: { merkleRoot: root },
  }
}

type Op = { table: string; op: string; payload?: any; filters: Array<[string, string, unknown]> }
type Err = { message: string } | null

interface FakeOpts {
  existingRow?: { merkle_root: string; tx_hash: string | null } | null
  upsertError?: Err
  markError?: Err
  counterError?: Err
  epochEndsAt?: string
}

function harness(opts: FakeOpts = {}) {
  const ops: Op[] = []
  const vault = {
    id: 'v1', chain_id: 84532, weighted_distributor_address: wallet,
    weighted_distributor_vault_id: `0x${'01'.repeat(32)}`, token0_decimals: 6,
    token1_decimals: 6, current_epoch: 3, epoch_ends_at: opts.epochEndsAt ?? '2020-01-01', fees0: 1, fees1: 0,
  }
  function resolve(o: Op, single: boolean): { data: any; error: Err } {
    if (o.table === 'social_vaults' && o.op === 'select') return { data: [vault], error: null }
    if (o.table === 'social_vaults' && o.op === 'update') return { data: null, error: opts.counterError ?? null }
    if (o.table === 'vault_lp_positions') return { data: [{ wallet, liquidity_units: 100, lock_tier: 'flex', deposited_at: '2026-12-01' }], error: null }
    if (o.table === 'referral_records') return { data: [], error: null }
    if (o.table === 'vault_weighted_epochs') {
      if (o.op === 'select' && single) return { data: opts.existingRow ?? null, error: null }
      if (o.op === 'upsert') return { data: null, error: opts.upsertError ?? null }
      if (o.op === 'update') return { data: null, error: opts.markError ?? null }
      if (o.op === 'delete') return { data: null, error: null }
    }
    throw new Error(`unexpected ${o.table}.${o.op}`)
  }
  function query(table: string) {
    const o: Op = { table, op: 'select', filters: [] }
    let single = false
    const q: any = {
      select: () => { if (o.op === 'select') ops.push(o); return q },
      upsert: (p: any) => { o.op = 'upsert'; o.payload = p; ops.push(o); return q },
      update: (p: any) => { o.op = 'update'; o.payload = p; ops.push(o); return q },
      delete: () => { o.op = 'delete'; ops.push(o); return q },
      eq: (c: string, v: unknown) => { o.filters.push(['eq', c, v]); return q },
      is: (c: string, v: unknown) => { o.filters.push(['is', c, v]); return q },
      in: (c: string, v: unknown) => { o.filters.push(['in', c, v]); return q },
      not: (c: string, _op: string, v: unknown) => { o.filters.push(['not', c, v]); return q },
      maybeSingle: () => { single = true; return q },
      then: (res: any, rej: any) => {
        try { return Promise.resolve(resolve(o, single)).then(res, rej) } catch (e) { return Promise.reject(e).then(res, rej) }
      },
    }
    return q
  }
  let status = 200
  const ctx = {
    supabase: { from: (t: string) => query(t) },
    json: (data: unknown, s = 200) => { status = s; return data },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
  return {
    run: async () => { const body: any = await (POST as any)({}, ctx); return { body, status } },
    ops,
    find: (table: string, op: string) => ops.filter((o) => o.table === table && o.op === op),
  }
}

describe('vault-weighted-epoch-close (RWAPAY-03/05)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('KEEPER_PRIVATE_KEY', 'configured-test-sentinel')
    mocks.percentile.mockResolvedValue(50)
    mocks.build.mockResolvedValue(signed())
    mocks.submit.mockResolvedValue(TX)
  })

  it('persists the tree (unconfirmed) before submitting, then marks it and advances the counter', async () => {
    const h = harness()
    mocks.submit.mockImplementation(async () => {
      // The pending tree must already be stored when the tx is sent.
      expect(h.find('vault_weighted_epochs', 'upsert')).toHaveLength(1)
      return TX
    })
    const { body, status } = await h.run()
    expect(status).toBe(200)
    expect(body.closed).toBe(1)
    expect(h.find('vault_weighted_epochs', 'upsert')[0].payload.tx_hash).toBeNull()
    expect(h.find('vault_weighted_epochs', 'update')[0].payload).toEqual({ tx_hash: TX })
    expect(h.find('social_vaults', 'update')[0].payload).toEqual({ current_epoch: 4 })
    expect(mocks.submit.mock.calls[0][0].expectedEpoch).toBe(3)
  })

  it('does not submit or report closed when proof persistence fails', async () => {
    const h = harness({ upsertError: { message: 'db down' } })
    const { body, status } = await h.run()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(body.closed).toBe(0)
    expect(body.results[0].status).toBe('persist_failed')
    expect(status).toBe(500)
  })

  it('a reverted close is a failure: pending tree removed, counter untouched', async () => {
    mocks.submit.mockRejectedValue(new CloseEpochRevertedError(TX))
    const h = harness()
    const { body, status } = await h.run()
    expect(status).toBe(500)
    expect(body.closed).toBe(0)
    expect(body.results[0].status).toBe('close_reverted')
    const del = h.find('vault_weighted_epochs', 'delete')
    expect(del).toHaveLength(1)
    expect(del[0].filters).toContainEqual(['is', 'tx_hash', null])
    expect(h.find('social_vaults', 'update')).toHaveLength(0)
  })

  it('a pre-flight refusal is a failure and removes the pending tree', async () => {
    mocks.submit.mockRejectedValue(new CloseEpochNotSentError('epoch mismatch'))
    const h = harness()
    const { body, status } = await h.run()
    expect(status).toBe(500)
    expect(body.results[0].status).toBe('close_not_sent')
    expect(h.find('vault_weighted_epochs', 'delete')).toHaveLength(1)
  })

  it('an unknown outcome keeps the pending tree and is a failure', async () => {
    mocks.submit.mockRejectedValue(new CloseEpochOutcomeUnknownError(TX, 'timeout'))
    const h = harness()
    const { body, status } = await h.run()
    expect(status).toBe(500)
    expect(body.results[0].status).toBe('close_outcome_unknown')
    expect(h.find('vault_weighted_epochs', 'delete')).toHaveLength(0)
    expect(h.find('social_vaults', 'update')).toHaveLength(0)
  })

  it('never replaces a confirmed tree; reconciles the stale counter instead', async () => {
    const h = harness({ existingRow: { merkle_root: ROOT, tx_hash: TX } })
    const { body, status } = await h.run()
    expect(status).toBe(200)
    expect(mocks.build).not.toHaveBeenCalled()
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(h.find('vault_weighted_epochs', 'upsert')).toHaveLength(0)
    expect(body.results[0].status).toBe('already_closed_counter_reconciled')
    expect(h.find('social_vaults', 'update')[0].payload).toEqual({ current_epoch: 4 })
  })

  it('refuses to overwrite a pending tree with an unknown on-chain outcome', async () => {
    const h = harness({ existingRow: { merkle_root: ROOT, tx_hash: null } })
    const { body, status } = await h.run()
    expect(status).toBe(500)
    expect(mocks.submit).not.toHaveBeenCalled()
    expect(h.find('vault_weighted_epochs', 'upsert')).toHaveLength(0)
    expect(body.results[0].status).toBe('pending_close_unreconciled')
  })

  it('a confirmed close whose counter update fails is reported as a failure', async () => {
    const h = harness({ counterError: { message: 'db down' } })
    const { body, status } = await h.run()
    expect(status).toBe(500)
    expect(body.closed).toBe(0)
    expect(body.results[0].status).toBe('closed_counter_stale')
  })

  it('a confirmed close whose tx_hash write fails is reported as a failure', async () => {
    const h = harness({ markError: { message: 'db down' } })
    const { body, status } = await h.run()
    expect(status).toBe(500)
    expect(body.results[0].status).toBe('closed_unrecorded')
  })

  it('skips a vault whose epoch has not ended yet', async () => {
    const h = harness({ epochEndsAt: '2999-01-01' })
    const { body, status } = await h.run()
    expect(status).toBe(200)
    expect(body.results[0].status).toBe('not_due')
    expect(mocks.build).not.toHaveBeenCalled()
  })
})
