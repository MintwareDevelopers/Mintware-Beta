import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/web2/supabase', () => ({
  createSupabaseServiceClient: vi.fn(),
}))

vi.mock('@/lib/web3/onchainPublisher', () => ({
  publishDistribution: vi.fn(),
}))

import { createSupabaseServiceClient } from '@/lib/web2/supabase'
import { publishDistribution } from '@/lib/web3/onchainPublisher'
import { publishUniversalEpochToDistributor, universalCampaignId } from '@/lib/rewards/universal/distributionBridge'
import { fakeBridgeDb } from './fakeBridgeDb.testutil'

describe('universal distribution bridge', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    process.env.UNIVERSAL_SETTLEMENT_TOKEN_SYMBOL = 'USDC'
    process.env.UNIVERSAL_SETTLEMENT_TOKEN_ADDRESS = '0x1111000000000000000000000000000000000011'
    process.env.UNIVERSAL_SETTLEMENT_TOKEN_DECIMALS = '6'
    process.env.UNIVERSAL_SETTLEMENT_REWARD_CHAIN = 'evm'
    process.env.UNIVERSAL_DISTRIBUTOR_ADDRESS = '0x2222000000000000000000000000000000000022'
  })

  it('derives deterministic synthetic campaign ids', () => {
    expect(universalCampaignId(8453, '0xPOOL')).toBe('universal:8453:0xpool')
  })

  it('bridges a settled epoch into campaigns, distributions, and payout rows', async () => {
    vi.mocked(publishDistribution).mockResolvedValue({
      oracle_signature: '0xsig',
    })

    const db = fakeBridgeDb({
      epochs: [{
        id: 'epoch-1',
        chain_id: 8453,
        pool_id: '0xpool',
        trade_count: 2,
        epoch_start: '2026-04-01T00:00:00.000Z',
        epoch_end: '2026-04-02T00:00:00.000Z',
        total_allocated_usd: 12.5,
        merkle_root: '0x' + 'a'.repeat(64),
        total_usdc_wei: '12500000',
        tree_json: { format: 'standard-v1' },
        distribution_id: null,
        status: 'published',
      }],
      allocations: [
        {
          epoch_id: 'epoch-1',
          recipient: '0xaaaa000000000000000000000000000000000001',
          recipient_type: 'trader',
          amount_usd: 5,
          amount_usdc_wei: '5000000',
          merkle_proof: ['0xproof'],
          included_in_merkle: true,
        },
        {
          epoch_id: 'epoch-1',
          recipient: '0xbbbb000000000000000000000000000000000002',
          recipient_type: 'referrer',
          amount_usd: 2,
          amount_usdc_wei: '2000000',
          merkle_proof: ['0xproof2'],
          included_in_merkle: true,
        },
      ],
    })

    vi.mocked(createSupabaseServiceClient).mockReturnValue(db.client as never)

    const result = await publishUniversalEpochToDistributor('epoch-1')

    expect(result).toEqual({
      epoch_id: 'epoch-1',
      distribution_id: 'dist-1',
      campaign_id: 'universal:8453:0xpool',
      published: true,
    })
    expect(vi.mocked(publishDistribution)).toHaveBeenCalledWith(
      expect.objectContaining({
        distribution_db_id: 'dist-1',
        campaign_id_str: 'universal:8453:0xpool',
        epoch_number: 1,
      })
    )
    expect(db.tables.campaigns).toHaveLength(1)
    expect(db.tables.daily_payouts.map((r) => r.epoch_number)).toEqual([1, 1])
  })
})

// Self-audit OFFCHAIN-MONEY-04 (2026-12): a root must never be signed under a second epoch number.
describe('universal distribution bridge — one root, one epoch number', () => {
  const root = '0x' + 'a'.repeat(64)
  const campaign = 'universal:8453:0xpool'
  const epochRow = (over: Record<string, unknown> = {}) => ({
    id: 'epoch-1', chain_id: 8453, pool_id: '0xpool', trade_count: 1, epoch_start: '2026-04-01', epoch_end: '2026-04-02',
    total_allocated_usd: 5, merkle_root: root, total_usdc_wei: '5000000', tree_json: { format: 'standard-v1' },
    distribution_id: null, status: 'settled', ...over,
  })
  const allocation = { epoch_id: 'epoch-1', recipient: '0xaaaa000000000000000000000000000000000001', recipient_type: 'trader',
    amount_usd: 5, amount_usdc_wei: '5000000', merkle_proof: ['0xproof'], included_in_merkle: true }

  let db: ReturnType<typeof fakeBridgeDb>
  const signed = () => vi.mocked(publishDistribution).mock.calls.map(([p]) => `${p.campaign_id_str}#${p.epoch_number}:${p.merkle_root}`)
  const setup = (init: Parameters<typeof fakeBridgeDb>[0]) => {
    db = fakeBridgeDb(init)
    vi.mocked(createSupabaseServiceClient).mockReturnValue(db.client as never)
    // Like the real publisher: sign, then record the signature on the distribution row.
    vi.mocked(publishDistribution).mockImplementation(async (p) => {
      const row = db.tables.distributions.find(d => d.id === p.distribution_db_id)!
      Object.assign(row, { status: 'published', oracle_signature: '0xsig' })
      return { oracle_signature: '0xsig' }
    })
  }

  beforeEach(() => {
    vi.resetAllMocks()
    process.env.UNIVERSAL_SETTLEMENT_REWARD_CHAIN = 'evm'
    process.env.UNIVERSAL_DISTRIBUTOR_ADDRESS = '0x2222000000000000000000000000000000000022'
  })

  it('a lost write after signing is retried under the same epoch number', async () => {
    setup({ epochs: [epochRow()], allocations: [allocation] })
    db.failNextUpdate((table, _op, patch) => table === 'universal_reward_epochs' && 'published_at' in patch)
    await expect(publishUniversalEpochToDistributor('epoch-1')).rejects.toThrow(/failed to update epoch bridge state/)
    const retry = await publishUniversalEpochToDistributor('epoch-1')
    expect(retry.published).toBe(true)
    expect(signed()).toEqual([`${campaign}#1:${root}`])
    expect(db.tables.distributions).toHaveLength(1)
    expect(db.tables.universal_reward_epochs[0]).toMatchObject({ distribution_id: 'dist-1', status: 'published' })
  })

  it('a failed link signs nothing, and the retry reuses the reserved distribution', async () => {
    setup({ epochs: [epochRow()], allocations: [allocation] })
    db.failNextUpdate((table, _op, patch) => table === 'universal_reward_epochs' && 'distribution_id' in patch)
    await expect(publishUniversalEpochToDistributor('epoch-1')).rejects.toThrow(/failed to link epoch/)
    expect(signed()).toEqual([])
    await publishUniversalEpochToDistributor('epoch-1')
    expect(signed()).toEqual([`${campaign}#1:${root}`])
    expect(db.tables.distributions).toHaveLength(1)
  })

  it('a signature that failed after linking is resumed under the reserved number', async () => {
    setup({ epochs: [epochRow()], allocations: [allocation] })
    vi.mocked(publishDistribution).mockRejectedValueOnce(new Error('rpc down'))
    await expect(publishUniversalEpochToDistributor('epoch-1')).rejects.toThrow(/rpc down/)
    await publishUniversalEpochToDistributor('epoch-1')
    expect(signed()).toEqual([`${campaign}#1:${root}`, `${campaign}#1:${root}`])
  })

  it('adopts an unlinked distribution a pre-fix run already signed, without signing again', async () => {
    setup({
      epochs: [epochRow()], allocations: [allocation],
      distributions: [{ id: 'dist-1', campaign_id: campaign, epoch_number: 1, merkle_root: root, status: 'published' }],
    })
    const result = await publishUniversalEpochToDistributor('epoch-1')
    expect(result).toMatchObject({ distribution_id: 'dist-1', published: true })
    expect(signed()).toEqual([])
    expect(db.tables.distributions).toHaveLength(1)
  })

  it('a different epoch with identical leaves still gets its own epoch number', async () => {
    setup({
      epochs: [epochRow({ id: 'epoch-0', distribution_id: 'dist-1', status: 'published', published_at: '2026-04-01' }), epochRow()],
      allocations: [allocation],
      distributions: [{ id: 'dist-1', campaign_id: campaign, epoch_number: 1, merkle_root: root, status: 'published' }],
    })
    await publishUniversalEpochToDistributor('epoch-1')
    expect(signed()).toEqual([`${campaign}#2:${root}`])
  })

  it('a run that loses the link race signs nothing', async () => {
    setup({ epochs: [epochRow()], allocations: [allocation] })
    // Another run links the epoch between this run's read and its guarded write.
    const realFrom = db.client.from
    let reads = 0
    db.client.from = ((table: string) => {
      const t = realFrom(table)
      if (table !== 'universal_reward_epochs') return t
      return { ...t, update: (p: Record<string, unknown>) => {
        if ('distribution_id' in p && reads++ === 0) db.tables.universal_reward_epochs[0].distribution_id = 'dist-other'
        return t.update(p)
      } }
    }) as typeof db.client.from
    await expect(publishUniversalEpochToDistributor('epoch-1')).rejects.toThrow(/linked by another run/)
    expect(signed()).toEqual([])
  })
})
