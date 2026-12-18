import { createSupabaseServiceClient } from '@/lib/web2/supabase'
import { publishDistribution } from '@/lib/web3/onchainPublisher'

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/

export interface UniversalDistributionBridgeResult {
  epoch_id: string
  distribution_id: string
  campaign_id: string
  published: boolean
}

export function universalCampaignId(chainId: number, poolId: string): string {
  return `universal:${chainId}:${poolId.toLowerCase()}`
}

function chainSlugFromChainId(chainId: number): string {
  switch (chainId) {
    case 8453:
      return 'base'
    case 84532:
      return 'base_sepolia'
    default:
      return `chain_${chainId}`
  }
}

function universalCampaignName(chainId: number, poolId: string): string {
  const shortPool = `${poolId.slice(0, 6)}...${poolId.slice(-4)}`
  return `Universal Pool ${chainId}:${shortPool}`
}

async function ensureUniversalCampaign(args: {
  campaignId: string
  chainId: number
  poolId: string
}) {
  const supabase = createSupabaseServiceClient()
  const chain = chainSlugFromChainId(args.chainId)
  const contractAddress = process.env.UNIVERSAL_DISTRIBUTOR_ADDRESS ?? null
  const tokenAddress = process.env.UNIVERSAL_SETTLEMENT_TOKEN_ADDRESS ?? null
  const tokenSymbol = process.env.UNIVERSAL_SETTLEMENT_TOKEN_SYMBOL ?? 'USDC'
  const rewardChain = (process.env.UNIVERSAL_SETTLEMENT_REWARD_CHAIN ?? 'evm') as 'evm' | 'solana'

  const upsertRow = {
    id: args.campaignId,
    campaign_type: 'points',
    name: universalCampaignName(args.chainId, args.poolId),
    status: 'live',
    closed: false,
    closed_at: null,
    start_date: null,
    end_date: null,
    token_contract: tokenAddress,
    token_decimals: Number(process.env.UNIVERSAL_SETTLEMENT_TOKEN_DECIMALS ?? 6),
    token_allocation_usd: null,
    buyer_reward_pct: null,
    referral_reward_pct: null,
    platform_fee_pct: 0,
    claim_duration_mins: null,
    pool_remaining_usd: null,
    pool_usd: null,
    token_symbol: tokenSymbol,
    epoch_duration_days: null,
    epoch_count: null,
    actions: null,
    min_score: 0,
    sponsorship_fee: null,
    contract_address: contractAddress,
    chain,
    reward_chain: rewardChain,
    reward_asset_type: 'erc20',
    reward_mint: tokenAddress,
    solana_program_id: null,
    solana_treasury_address: null,
    daily_wallet_cap_usd: null,
    daily_pool_cap_usd: null,
    use_score_multiplier: false,
    creator: null,
    updated_at: new Date().toISOString(),
  }

  const { error } = await supabase
    .from('campaigns')
    .upsert(upsertRow, { onConflict: 'id' })

  if (error) {
    throw new Error(`[universalDistributionBridge] failed to upsert synthetic campaign ${args.campaignId}: ${error.message}`)
  }
}

async function nextEpochNumberForCampaign(campaignId: string): Promise<number> {
  const supabase = createSupabaseServiceClient()
  const { data, error } = await supabase
    .from('distributions')
    .select('epoch_number')
    .eq('campaign_id', campaignId)
    .order('epoch_number', { ascending: false })
    .limit(1)

  if (error) {
    throw new Error(`[universalDistributionBridge] failed to determine next epoch number for ${campaignId}: ${error.message}`)
  }

  const lastEpoch = data?.[0]?.epoch_number ?? 0
  return lastEpoch + 1
}

export async function publishUniversalEpochToDistributor(epochId: string): Promise<UniversalDistributionBridgeResult> {
  const supabase = createSupabaseServiceClient()

  const { data: epoch, error: epochErr } = await supabase
    .from('universal_reward_epochs')
    .select(`
      id,
      chain_id,
      pool_id,
      trade_count,
      epoch_start,
      epoch_end,
      total_allocated_usd,
      merkle_root,
      total_usdc_wei,
      tree_json,
      distribution_id,
      status,
      published_at
    `)
    .eq('id', epochId)
    .single()

  if (epochErr || !epoch) {
    throw new Error(`[universalDistributionBridge] epoch not found: ${epochErr?.message ?? epochId}`)
  }

  const campaignId = universalCampaignId(epoch.chain_id, epoch.pool_id)
  const publishTarget = universalPublishTarget()

  // Already linked: never pick a new epoch number. Re-sign (if needed) under the RESERVED number only, so a
  // retry after a lost write can't make one root claimable under two epochs (self-audit OFFCHAIN-MONEY-04).
  if (epoch.distribution_id) {
    const dist = await loadDistribution(epoch.distribution_id)
    const published = dist.status === 'published' && epoch.published_at
      ? true
      : await signIfNeeded({ epochId: epoch.id, dist, campaignId, root: epoch.merkle_root, chainId: epoch.chain_id, publishTarget })
    return { epoch_id: epoch.id, distribution_id: dist.id, campaign_id: campaignId, published }
  }

  if (!epoch.merkle_root || !epoch.tree_json || !epoch.total_usdc_wei) {
    throw new Error('[universalDistributionBridge] epoch does not have a claimable Merkle tree yet')
  }

  await ensureUniversalCampaign({
    campaignId,
    chainId: epoch.chain_id,
    poolId: epoch.pool_id,
  })

  const { data: allocations, error: allocErr } = await supabase
    .from('universal_reward_allocations')
    .select('recipient, recipient_type, amount_usd, amount_usdc_wei, merkle_proof, included_in_merkle')
    .eq('epoch_id', epoch.id)
    .eq('included_in_merkle', true)

  if (allocErr) {
    throw new Error(`[universalDistributionBridge] failed to load allocations for epoch ${epoch.id}: ${allocErr.message}`)
  }

  const walletRows = (allocations ?? []).filter((row: { recipient: string; recipient_type: string; amount_usd: number | null; amount_usdc_wei: string | null; merkle_proof: string[] | null; included_in_merkle: boolean }) => ADDRESS_RE.test(row.recipient))
  const now = new Date().toISOString()

  // A run that died before linking (including runs of the pre-fix code, which signed first and linked last)
  // leaves an unlinked distribution carrying this root. Adopt it, never mint a second epoch number for it.
  let dist = await findUnlinkedDistributionForRoot(campaignId, epoch.merkle_root)
  if (!dist) {
    const epochNumber = await nextEpochNumberForCampaign(campaignId)
    const { data: inserted, error: distErr } = await supabase
      .from('distributions')
      .insert({
        campaign_id: campaignId,
        epoch_number: epochNumber,
        merkle_root: epoch.merkle_root,
        total_amount_usd: epoch.total_allocated_usd,
        total_amount_wei: epoch.total_usdc_wei,
        participant_count: walletRows.length,
        tree_json: epoch.tree_json,
        status: 'pending',
        settlement_chain: process.env.UNIVERSAL_SETTLEMENT_REWARD_CHAIN ?? 'evm',
        created_at: now,
      })
      .select('id, epoch_number, status')
      .single()

    if (distErr || !inserted) {
      throw new Error(`[universalDistributionBridge] failed to insert distribution for epoch ${epoch.id}: ${distErr?.message}`)
    }
    dist = inserted as DistributionRow
  }
  const reserved = dist

  if (walletRows.length > 0) {
    const tokenPriceUsd = Number(process.env.UNIVERSAL_SETTLEMENT_TOKEN_PRICE_USD ?? 1)
    const payoutRows = walletRows.map((row: { recipient: string; amount_usd: number | null; amount_usdc_wei: string | null; merkle_proof: string[] | null }) => ({
      campaign_id: campaignId,
      wallet: row.recipient.toLowerCase(),
      epoch_number: reserved.epoch_number,
      points: 0,
      multiplier: 1,
      payout_usd: row.amount_usd,
      amount_wei: row.amount_usdc_wei ?? '0',
      token_price_usd: tokenPriceUsd,
      merkle_proof: row.merkle_proof ?? [],
      distribution_id: reserved.id,
      created_at: now,
    }))

    const { error: payoutErr } = await supabase
      .from('daily_payouts')
      .upsert(payoutRows, { onConflict: 'campaign_id,wallet,epoch_number' })

    if (payoutErr) {
      throw new Error(`[universalDistributionBridge] failed to insert payout rows for epoch ${epoch.id}: ${payoutErr.message}`)
    }
  }

  // Guarded link BEFORE any signature exists: only succeeds while the epoch is still unlinked, so exactly one
  // run owns this (epoch, epoch_number) pair. A lost race or a failed write signs nothing.
  const { data: claimed, error: claimErr } = await supabase
    .from('universal_reward_epochs')
    .update({ distribution_id: reserved.id })
    .eq('id', epoch.id)
    .is('distribution_id', null)
    .select('id')

  if (claimErr) {
    throw new Error(`[universalDistributionBridge] failed to link epoch ${epoch.id} to distribution ${reserved.id}: ${claimErr.message}`)
  }
  if (!claimed?.length) {
    throw new Error(`[universalDistributionBridge] epoch ${epoch.id} was linked by another run; not signing`)
  }

  const published = await signIfNeeded({ epochId: epoch.id, dist: reserved, campaignId, root: epoch.merkle_root, chainId: epoch.chain_id, publishTarget })

  return {
    epoch_id: epoch.id,
    distribution_id: reserved.id,
    campaign_id: campaignId,
    published,
  }
}

type DistributionRow = { id: string; epoch_number: number; status: string | null }

/** Contract address when this deployment publishes roots on an EVM distributor, else null. */
export function universalPublishTarget(): `0x${string}` | null {
  const address = process.env.UNIVERSAL_DISTRIBUTOR_ADDRESS
  if (!address || process.env.UNIVERSAL_SETTLEMENT_REWARD_CHAIN === 'solana') return null
  if (!ADDRESS_RE.test(address)) {
    throw new Error('[universalDistributionBridge] UNIVERSAL_DISTRIBUTOR_ADDRESS must be a valid address when set')
  }
  return address as `0x${string}`
}

async function loadDistribution(id: string): Promise<DistributionRow> {
  const { data, error } = await createSupabaseServiceClient()
    .from('distributions')
    .select('id, epoch_number, status')
    .eq('id', id)
    .single()
  if (error || !data) {
    throw new Error(`[universalDistributionBridge] linked distribution ${id} not found: ${error?.message ?? 'missing'}`)
  }
  return data as DistributionRow
}

async function findUnlinkedDistributionForRoot(campaignId: string, root: string): Promise<DistributionRow | null> {
  const supabase = createSupabaseServiceClient()
  const { data, error } = await supabase
    .from('distributions')
    .select('id, epoch_number, status')
    .eq('campaign_id', campaignId)
    .eq('merkle_root', root)
    .order('epoch_number', { ascending: false })
  if (error) {
    throw new Error(`[universalDistributionBridge] failed to look up distributions for ${campaignId}: ${error.message}`)
  }
  for (const row of (data ?? []) as DistributionRow[]) {
    // A distribution owned by another epoch is a genuinely separate epoch that happens to share leaves.
    const { data: owner, error: ownerErr } = await supabase
      .from('universal_reward_epochs')
      .select('id')
      .eq('distribution_id', row.id)
      .limit(1)
    if (ownerErr) {
      throw new Error(`[universalDistributionBridge] failed to check owner of distribution ${row.id}: ${ownerErr.message}`)
    }
    if (!owner?.length) return row
  }
  return null
}

async function signIfNeeded(args: {
  epochId: string
  dist: DistributionRow
  campaignId: string
  root: string
  chainId: number
  publishTarget: `0x${string}` | null
}): Promise<boolean> {
  if (!args.publishTarget) return args.dist.status === 'published'
  if (args.dist.status !== 'published') {
    // Same (campaign, epoch_number, root) on every attempt: a re-sign only refreshes the deadline.
    await publishDistribution({
      distribution_db_id: args.dist.id,
      campaign_id_str: args.campaignId,
      epoch_number: args.dist.epoch_number,
      merkle_root: args.root,
      contract_address: args.publishTarget,
      chain: chainSlugFromChainId(args.chainId),
    })
  }
  const { error } = await createSupabaseServiceClient()
    .from('universal_reward_epochs')
    .update({ status: 'published', published_at: new Date().toISOString() })
    .eq('id', args.epochId)
  if (error) {
    throw new Error(`[universalDistributionBridge] failed to update epoch bridge state for ${args.epochId}: ${error.message}`)
  }
  return true
}
