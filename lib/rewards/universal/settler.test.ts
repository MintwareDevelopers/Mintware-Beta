import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/web2/supabase', () => ({
  createSupabaseServiceClient: vi.fn(),
}))

// The allocator (reached via settleUniversalEpochs) now reads the canonical
// in-repo Engine v2 score; mock it at the helper seam and return a uniform high
// percentile (matches the previous global-fetch stub).
vi.mock('@/lib/attribution/serverScore', () => ({
  getServerLegacyScore: vi.fn(),
}))

import { createSupabaseServiceClient } from '@/lib/web2/supabase'
import { settleUniversalEpochs } from '@/lib/rewards/universal/settler'
import { getServerLegacyScore } from '@/lib/attribution/serverScore'

type MockOptions = {
  existingEpoch?: { id: string; merkle_root: string | null; trade_count: number } | null
  existingAllocations?: { source_trade_ids: string[] }[]
  allocationsInsertError?: string | null
}

function makeSupabaseMock(signalRows: object[], options: MockOptions = {}) {
  const insertEpochSingle = vi.fn().mockResolvedValue({ data: { id: 'epoch-1' }, error: null })
  const updateTradeSignalsIn = vi.fn().mockResolvedValue({ error: null })
  const updateTradeSignals = vi.fn()

  const tradeSignalsSelect = {
    is: vi.fn().mockReturnThis(),
    lte: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: signalRows, error: null }),
  }

  const epochInsert = {
    select: vi.fn().mockReturnValue({
      single: insertEpochSingle,
    }),
  }
  const epochInsertSpy = vi.fn().mockReturnValue(epochInsert)
  const epochLookup = vi.fn().mockResolvedValue({ data: options.existingEpoch ?? null, error: null })

  const allocationsInsert = vi.fn().mockResolvedValue({
    error: options.allocationsInsertError ? { message: options.allocationsInsertError } : null,
  })
  const allocationsLookup = vi.fn().mockResolvedValue({ data: options.existingAllocations ?? [], error: null })

  const from = vi.fn((table: string) => {
    if (table === 'trade_signals') {
      return {
        select: vi.fn().mockReturnValue(tradeSignalsSelect),
        update: updateTradeSignals.mockReturnValue({ in: updateTradeSignalsIn }),
      }
    }

    if (table === 'universal_reward_epochs') {
      return {
        select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ maybeSingle: epochLookup }) }),
        insert: epochInsertSpy,
      }
    }

    if (table === 'universal_reward_allocations') {
      return {
        select: vi.fn().mockReturnValue({ eq: allocationsLookup }),
        insert: allocationsInsert,
      }
    }

    throw new Error(`Unexpected table ${table}`)
  })

  return {
    mock: { from },
    spies: {
      insertEpochSingle,
      epochInsertSpy,
      allocationsInsert,
      updateTradeSignals,
      updateTradeSignalsIn,
    },
  }
}

const matureSignal = {
  id: '8453:0xabc:1',
  chain_id: 8453,
  pool_id: '0xpool',
  tx_hash: '0xabc',
  log_index: 1,
  block_number: 100,
  swapper: '0xaaaa000000000000000000000000000000000001',
  referrer: '0xbbbb000000000000000000000000000000000002',
  amount_in_raw: '1000000',
  amount_out_raw: '100000000',
  dynamic_fee_bps: 30,
  capture_amount_raw: '0',
  tick_after: 42,
  pyth_timestamp: 1710000000,
  hook_data: '0x',
  observed_at: '2026-04-01T00:00:00.000Z',
  created_at: '2026-03-30T00:00:00.000Z',
}

describe('universal epoch settler', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(getServerLegacyScore).mockImplementation(
      async () => ({ percentile: 80 }) as Awaited<ReturnType<typeof getServerLegacyScore>>,
    )
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ percentile: 80 }),
    })))

    process.env.MINTWARE_TREASURY_ADDRESS = '0x9999000000000000000000000000000000000009'
    process.env.UNIVERSAL_SETTLE_DELAY_MINS = '10'
    process.env.UNIVERSAL_EPOCH_DURATION_HOURS = '24'
    process.env.UNIVERSAL_SETTLEMENT_DECIMALS = '6'
    process.env.UNIVERSAL_LP_SHARE_BPS = '7000'
    process.env.UNIVERSAL_REFERRER_SHARE_BPS = '1500'
    process.env.UNIVERSAL_TRADER_REBATE_BPS = '1000'
    process.env.UNIVERSAL_TREASURY_SHARE_BPS = '500'
    process.env.UNIVERSAL_MIN_REBATE_BAND = 'mid'
  })

  it('returns an empty report when no unsettled signals are eligible', async () => {
    vi.mocked(createSupabaseServiceClient).mockReturnValue({
      from: vi.fn(() => ({
        select: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnThis(),
          lte: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue({ data: [], error: null }),
        }),
      })),
    } as never)

    const result = await settleUniversalEpochs()

    expect(result).toEqual({
      epochs_settled: 0,
      signals_settled: 0,
      results: [],
    })
  })

  it('writes epoch, allocation, and settled cursor rows for mature signals', async () => {
    const signals = [
      {
        id: '8453:0xabc:1',
        chain_id: 8453,
        pool_id: '0xpool',
        tx_hash: '0xabc',
        log_index: 1,
        block_number: 100,
        swapper: '0xaaaa000000000000000000000000000000000001',
        referrer: '0xbbbb000000000000000000000000000000000002',
        amount_in_raw: '1000000',
        amount_out_raw: '100000000',
        dynamic_fee_bps: 30,
        capture_amount_raw: '0',
        tick_after: 42,
        pyth_timestamp: 1710000000,
        hook_data: '0x',
        observed_at: '2026-04-01T00:00:00.000Z',
        created_at: '2026-03-30T00:00:00.000Z',
      },
    ]

    const { mock, spies } = makeSupabaseMock(signals)
    vi.mocked(createSupabaseServiceClient).mockReturnValue(mock as never)

    const result = await settleUniversalEpochs()

    expect(result.epochs_settled).toBe(1)
    expect(result.signals_settled).toBe(1)
    expect(result.results[0].wallets_included).toBeGreaterThan(0)
    expect(spies.insertEpochSingle).toHaveBeenCalled()
    expect(spies.allocationsInsert).toHaveBeenCalledTimes(1)
    expect(spies.updateTradeSignalsIn).toHaveBeenCalledWith('id', ['8453:0xabc:1'])

    const allocationRows = spies.allocationsInsert.mock.calls[0][0] as Array<Record<string, unknown>>
    expect(allocationRows.some((row) => row.recipient_type === 'trader')).toBe(true)
    expect(allocationRows.some((row) => row.recipient_type === 'referrer')).toBe(true)
    expect(allocationRows.some((row) => row.recipient_type === 'treasury')).toBe(true)
    expect(allocationRows.some((row) => row.recipient_type === 'lp_pool')).toBe(true)
    expect(allocationRows.every((row) => Array.isArray(row.source_trade_ids))).toBe(true)
  })

  describe('resume after a mid-way failure (OFFCHAIN-MONEY-09)', () => {
    it('a failed allocation insert leaves the epoch, and the rerun completes it without a duplicate insert', async () => {
      const first = makeSupabaseMock([matureSignal], { allocationsInsertError: 'connection reset' })
      vi.mocked(createSupabaseServiceClient).mockReturnValue(first.mock as never)
      await expect(settleUniversalEpochs()).rejects.toThrow('Failed to insert allocations')
      expect(first.spies.updateTradeSignalsIn).not.toHaveBeenCalled()

      // The epoch row now exists with the root from the first run but no allocations.
      const firstEpoch = first.spies.epochInsertSpy.mock.calls[0][0] as { merkle_root: string; trade_count: number }
      const rerun = makeSupabaseMock([matureSignal], {
        existingEpoch: { id: 'epoch-1', merkle_root: firstEpoch.merkle_root, trade_count: firstEpoch.trade_count },
        existingAllocations: [],
      })
      vi.mocked(createSupabaseServiceClient).mockReturnValue(rerun.mock as never)

      const result = await settleUniversalEpochs()

      expect(rerun.spies.epochInsertSpy).not.toHaveBeenCalled()
      expect(rerun.spies.allocationsInsert).toHaveBeenCalledTimes(1)
      const rows = rerun.spies.allocationsInsert.mock.calls[0][0] as Array<Record<string, unknown>>
      expect(rows.every((row) => row.epoch_id === 'epoch-1')).toBe(true)
      expect(rerun.spies.updateTradeSignals).toHaveBeenCalledWith({ settled_epoch_id: 'epoch-1' })
      expect(rerun.spies.updateTradeSignalsIn).toHaveBeenCalledWith('id', ['8453:0xabc:1'])
      expect(result.epochs_settled).toBe(1)
      expect(result.skipped).toBeUndefined()
    })

    it('a failed signal mark is completed on rerun without re-inserting the epoch or allocations', async () => {
      const rerun = makeSupabaseMock([matureSignal], {
        existingEpoch: { id: 'epoch-1', merkle_root: '0xroot', trade_count: 1 },
        existingAllocations: [{ source_trade_ids: ['8453:0xabc:1'] }],
      })
      vi.mocked(createSupabaseServiceClient).mockReturnValue(rerun.mock as never)

      const result = await settleUniversalEpochs()

      expect(rerun.spies.epochInsertSpy).not.toHaveBeenCalled()
      expect(rerun.spies.allocationsInsert).not.toHaveBeenCalled()
      expect(rerun.spies.updateTradeSignalsIn).toHaveBeenCalledWith('id', ['8453:0xabc:1'])
      expect(result.signals_settled).toBe(1)
    })

    it('never attaches a recomputed result to a different published root; it skips instead of throwing', async () => {
      const rerun = makeSupabaseMock([matureSignal], {
        existingEpoch: { id: 'epoch-1', merkle_root: '0xdifferent', trade_count: 1 },
        existingAllocations: [],
      })
      vi.mocked(createSupabaseServiceClient).mockReturnValue(rerun.mock as never)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const result = await settleUniversalEpochs()

      expect(rerun.spies.allocationsInsert).not.toHaveBeenCalled()
      expect(rerun.spies.updateTradeSignalsIn).not.toHaveBeenCalled()
      expect(result.epochs_settled).toBe(0)
      expect(result.skipped).toEqual([{ epoch_key: expect.any(String), reason: 'resume_root_mismatch' }])
      warn.mockRestore()
    })

    it('leaves a late signal outside the published allocations unsettled and reports it', async () => {
      const late = { ...matureSignal, id: '8453:0xdef:2', tx_hash: '0xdef', log_index: 2 }
      const rerun = makeSupabaseMock([matureSignal, late], {
        existingEpoch: { id: 'epoch-1', merkle_root: '0xroot', trade_count: 1 },
        existingAllocations: [{ source_trade_ids: ['8453:0xabc:1'] }],
      })
      vi.mocked(createSupabaseServiceClient).mockReturnValue(rerun.mock as never)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const result = await settleUniversalEpochs()

      expect(rerun.spies.updateTradeSignalsIn).toHaveBeenCalledWith('id', ['8453:0xabc:1'])
      expect(result.signals_settled).toBe(1)
      expect(result.skipped?.[0].reason).toBe('signals_outside_published_epoch:1')
      warn.mockRestore()
    })
  })
})
