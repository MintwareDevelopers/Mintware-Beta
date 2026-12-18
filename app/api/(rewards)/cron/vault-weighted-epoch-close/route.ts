// POST /api/cron/vault-weighted-epoch-close
// Auth: Bearer CRON_SECRET
//
// Closes due epochs for pair vaults wired to MintwareWeightedDistributor. For each such
// vault it: loads the epoch's LP positions + referral graph + Attribution percentiles,
// runs the weighted allocation, oracle-signs the EpochRoot, submits closeEpoch on-chain
// via a keeper, and persists the Merkle tree for the claim route.
//
// FAIL-CLOSED (C9): if the Attribution score source is unavailable for a vault's epoch,
// that vault is SKIPPED (epoch left open) — never closed on a degraded snapshot.
//
// Deployment prerequisites (this route no-ops cleanly until they exist):
//   • env KEEPER_PRIVATE_KEY (gas payer; holds NO reward authority) + a chain RPC
//   • the distributor deployed and each vault wired via setWeightedDistributor()
//   • Supabase: `social_vaults` rows carry weighted_distributor_address /
//     weighted_distributor_vault_id / token0_decimals / token1_decimals / current epoch;
//     `vault_lp_positions` (wallet, liquidity_units, lock_tier, deposited_at) per vault;
//     `referral_records` (referrer, referred); `vault_weighted_epochs` sink table.

import { createHandler } from '@/lib/web2/routeHandler'
import { getAttributionPercentile } from '@/lib/rewards/vault/attributionSnapshot'
import { CHAIN_RPC } from '@/lib/constants'
import type { Hex } from 'viem'
import type { LockTier } from '@/lib/web2/vault/types'
import {
  assembleLpInputs,
  buildClaimIndex,
  submitCloseEpoch,
  CloseEpochNotSentError,
  CloseEpochRevertedError,
  CloseEpochOutcomeUnknownError,
  type RawLpPosition,
} from '@/lib/rewards/vault/weightedEpochCloser'
import {
  buildAndSignWeightedEpoch,
  ScoreSourceUnavailableError,
} from '@/lib/rewards/vault/weightedEpochOrchestrator'

export const dynamic = 'force-dynamic'

const SIG_WINDOW_SECS = 60 * 60 // keeper must submit within an hour of signing

/** The attribution-snapshot step, folded INLINE (fresh, in-process) before weights are computed —
 *  the shared core is `getAttributionPercentile` (the same read the standalone /api/vault/
 *  attribution-snapshot route uses), so no extra Vercel-Hobby cron slot is needed and the two
 *  can't drift. Best-effort per wallet: returns null (→ caller fail-closes) if the score source
 *  errors wholesale; a per-wallet miss is simply ABSENT from the map (→ assembleLpInputs marks it
 *  NaN → scoresAvailable=false → C9 skip). The engine's global token-bucket limiter
 *  (providers/etherscan.ts) keeps this batch under Etherscan's ~5 req/sec free tier. */
async function loadPercentiles(wallets: string[]): Promise<Map<string, number> | null> {
  try {
    const map = new Map<string, number>()
    await Promise.all(
      wallets.map(async (w) => {
        try {
          const pct = await getAttributionPercentile(w)
          if (Number.isFinite(pct)) map.set(w.toLowerCase(), pct)
        } catch { /* per-wallet miss → absent from map */ }
      })
    )
    return map
  } catch {
    return null // score source down → caller fail-closes
  }
}

// Per-vault outcomes that mean "something needs attention" — any of these makes the whole
// run answer non-2xx so the cron failure is visible (RWAPAY-03).
const FAILURE_STATUSES = new Set([
  'error',
  'read_failed',
  'persist_failed',
  'pending_close_unreconciled',
  'close_not_sent',
  'close_reverted',
  'close_outcome_unknown',
  'closed_unrecorded',
  'closed_counter_stale',
])

export const POST = createHandler(async (_req, ctx) => {
  const keeperKey = process.env.KEEPER_PRIVATE_KEY as Hex | undefined
  if (!keeperKey) {
    return ctx.json({ skipped: true, reason: 'KEEPER_PRIVATE_KEY not set' })
  }

  // Vaults wired to the distributor with an epoch due to close.
  const { data: vaults, error: vaultsErr } = await ctx.supabase
    .from('social_vaults')
    .select('id, chain_id, weighted_distributor_address, weighted_distributor_vault_id, token0_decimals, token1_decimals, current_epoch, epoch_ends_at, fees0, fees1')
    .not('weighted_distributor_address', 'is', null)

  if (vaultsErr) {
    ctx.log.error('vault-weighted-epoch-close', 'vault read failed', { error: vaultsErr.message })
    return ctx.json({ success: false, error: 'vault_read_failed', closed: 0 }, 500)
  }
  if (!vaults?.length) return ctx.json({ closed: 0, vaults: 0 })

  const results: Array<{ vault: string; status: string; tx?: string }> = []

  // Advance the off-chain epoch counter to match the contract, which opens N+1 on close
  // (RWAPAY-05). Returns false on a Supabase error.
  const advanceEpoch = async (vaultRowId: string, closedEpoch: number): Promise<boolean> => {
    const { error } = await ctx.supabase
      .from('social_vaults')
      .update({ current_epoch: closedEpoch + 1 })
      .eq('id', vaultRowId)
    if (error) {
      ctx.log.error('vault-weighted-epoch-close', 'epoch counter update failed', { vault: vaultRowId, error: error.message })
      return false
    }
    return true
  }

  for (const v of vaults) {
    const epoch = Number(v.current_epoch)
    try {
      if (v.epoch_ends_at && Date.now() < new Date(v.epoch_ends_at).getTime()) {
        results.push({ vault: v.id, status: 'not_due' })
        continue
      }

      // 0. Never replace the proofs of an epoch that already has a persisted tree (RWAPAY-05).
      //    A confirmed row (tx_hash set) means the contract already closed this epoch and only
      //    the off-chain counter is stale; a pending row (tx_hash null) means a previous run's
      //    on-chain outcome is unknown — an operator must reconcile it against the chain.
      const { data: existing, error: existingErr } = await ctx.supabase
        .from('vault_weighted_epochs')
        .select('merkle_root, tx_hash')
        .eq('vault_id', v.id)
        .eq('epoch_number', epoch)
        .maybeSingle()
      if (existingErr) {
        ctx.log.error('vault-weighted-epoch-close', 'epoch row read failed', { vault: v.id, error: existingErr.message })
        results.push({ vault: v.id, status: 'read_failed' })
        continue
      }
      if (existing?.tx_hash) {
        const ok = await advanceEpoch(v.id, epoch)
        results.push({ vault: v.id, status: ok ? 'already_closed_counter_reconciled' : 'closed_counter_stale', tx: existing.tx_hash })
        continue
      }
      if (existing) {
        ctx.log.error('vault-weighted-epoch-close', 'pending close with unknown outcome; manual reconciliation required', { vault: v.id, epoch, root: existing.merkle_root })
        results.push({ vault: v.id, status: 'pending_close_unreconciled' })
        continue
      }

      // 1. LP positions for this vault's open epoch.
      const { data: positions, error: posErr } = await ctx.supabase
        .from('vault_lp_positions')
        .select('wallet, liquidity_units, lock_tier, deposited_at')
        .eq('vault_id', v.id)
        .eq('status', 'active')
      if (posErr) {
        ctx.log.error('vault-weighted-epoch-close', 'positions read failed', { vault: v.id, error: posErr.message })
        results.push({ vault: v.id, status: 'read_failed' })
        continue
      }

      if (!positions?.length) { results.push({ vault: v.id, status: 'no_positions' }); continue }

      const raw: RawLpPosition[] = positions.map((p: {
        wallet: string; liquidity_units: number | string; lock_tier: string; deposited_at: string
      }) => ({
        wallet: p.wallet,
        liquidityUnits: Number(p.liquidity_units),
        lockTier: p.lock_tier as LockTier,
        daysHeld: (Date.now() - new Date(p.deposited_at).getTime()) / 86_400_000,
      }))

      // 2. Referral graph (referred → referrer) for these wallets.
      const wallets = raw.map((r) => r.wallet.toLowerCase())
      const { data: refs, error: refsErr } = await ctx.supabase
        .from('referral_records')
        .select('referrer, referred')
        .in('referred', wallets)
      if (refsErr) {
        // A missing referral graph would silently drop referral rewards — fail closed.
        ctx.log.error('vault-weighted-epoch-close', 'referral read failed', { vault: v.id, error: refsErr.message })
        results.push({ vault: v.id, status: 'read_failed' })
        continue
      }
      const referrerByWallet = new Map<string, string>()
      for (const r of refs ?? []) referrerByWallet.set(r.referred.toLowerCase(), r.referrer.toLowerCase())

      // 3. Attribution percentiles (fail-closed on outage).
      const percentileByWallet = await loadPercentiles(wallets)
      const { lps, scoresAvailable } = assembleLpInputs(raw, referrerByWallet, percentileByWallet)

      // 4. Weight → tree → oracle-signed EpochRoot (throws ScoreSourceUnavailableError → skip).
      const deadline = Math.floor(Date.now() / 1000) + SIG_WINDOW_SECS
      const signed = await buildAndSignWeightedEpoch({
        vaultId: v.weighted_distributor_vault_id as `0x${string}`,
        epochNumber: epoch,
        distributorAddress: v.weighted_distributor_address as `0x${string}`,
        chainId: Number(v.chain_id),
        feesPot: { amount0: Number(v.fees0 ?? 0), amount1: Number(v.fees1 ?? 0) },
        lps,
        token0Decimals: Number(v.token0_decimals ?? 18),
        token1Decimals: Number(v.token1_decimals ?? 18),
        deadline,
        scoresAvailable,
      })

      // 5. Persist the signed tree BEFORE submitting (RWAPAY-03): a root must never land
      //    on-chain without its proofs stored. tx_hash stays null until the receipt confirms.
      const { error: persistErr } = await ctx.supabase.from('vault_weighted_epochs').upsert({
        vault_id: v.id,
        epoch_number: epoch,
        merkle_root: signed.merkleRoot,
        total0_wei: signed.total0Wei,
        total1_wei: signed.total1Wei,
        deadline,
        tx_hash: null,
        claim_index: buildClaimIndex(signed),
        tree_json: signed.treeDump,
        margin_required0: signed.marginRequired.amount0,
        margin_required1: signed.marginRequired.amount1,
      }, { onConflict: 'vault_id,epoch_number' })
      if (persistErr) {
        ctx.log.error('vault-weighted-epoch-close', 'proof persistence failed; not submitting', { vault: v.id, error: persistErr.message })
        results.push({ vault: v.id, status: 'persist_failed' })
        continue
      }

      // 6. Submit closeEpoch on-chain via the keeper; resolves only on a successful receipt.
      const rpcUrl = CHAIN_RPC[Number(v.chain_id) === 8453 ? 'base' : 'base_sepolia']
      let txHash: `0x${string}`
      try {
        txHash = await submitCloseEpoch(
          {
            distributorAddress: v.weighted_distributor_address as `0x${string}`,
            chainId: Number(v.chain_id),
            rpcUrl,
            keeperPrivateKey: keeperKey,
            expectedEpoch: epoch,
          },
          signed.closeEpochArgs
        )
      } catch (e) {
        if (e instanceof CloseEpochNotSentError || e instanceof CloseEpochRevertedError) {
          // Definitively not on-chain → drop the pending tree so a later run can re-sign.
          const { error: delErr } = await ctx.supabase
            .from('vault_weighted_epochs')
            .delete()
            .eq('vault_id', v.id)
            .eq('epoch_number', epoch)
            .is('tx_hash', null)
          if (delErr) ctx.log.error('vault-weighted-epoch-close', 'pending row cleanup failed', { vault: v.id, error: delErr.message })
          ctx.log.error('vault-weighted-epoch-close', 'close not applied on-chain', { vault: v.id, error: String(e) })
          results.push({
            vault: v.id,
            status: e instanceof CloseEpochRevertedError ? 'close_reverted' : 'close_not_sent',
            ...(e instanceof CloseEpochRevertedError ? { tx: e.txHash } : {}),
          })
          continue
        }
        if (e instanceof CloseEpochOutcomeUnknownError) {
          // Keep the pending tree: the root may be on-chain.
          ctx.log.error('vault-weighted-epoch-close', 'close outcome unknown; pending tree kept', { vault: v.id, tx: e.txHash, error: String(e) })
          results.push({ vault: v.id, status: 'close_outcome_unknown', ...(e.txHash ? { tx: e.txHash } : {}) })
          continue
        }
        throw e
      }

      // 7. Mark the persisted tree confirmed, then reconcile the epoch counter.
      const { error: markErr } = await ctx.supabase
        .from('vault_weighted_epochs')
        .update({ tx_hash: txHash })
        .eq('vault_id', v.id)
        .eq('epoch_number', epoch)
      if (markErr) {
        ctx.log.error('vault-weighted-epoch-close', 'confirmed close not recorded', { vault: v.id, tx: txHash, error: markErr.message })
        results.push({ vault: v.id, status: 'closed_unrecorded', tx: txHash })
        continue
      }
      if (!(await advanceEpoch(v.id, epoch))) {
        results.push({ vault: v.id, status: 'closed_counter_stale', tx: txHash })
        continue
      }

      ctx.log.info('vault-weighted-epoch-close', 'closed', { vault: v.id, epoch, tx: txHash })
      results.push({ vault: v.id, status: 'closed', tx: txHash })
    } catch (e) {
      if (e instanceof ScoreSourceUnavailableError) {
        ctx.log.warn('vault-weighted-epoch-close', 'skipped (scores unavailable, fail-closed)', { vault: v.id })
        results.push({ vault: v.id, status: 'skipped_scores_unavailable' })
      } else {
        ctx.log.error('vault-weighted-epoch-close', 'error', { vault: v.id, error: String(e) })
        results.push({ vault: v.id, status: 'error' })
      }
    }
  }

  const failed = results.filter((r) => FAILURE_STATUSES.has(r.status)).length
  const body = {
    success: failed === 0,
    vaults: vaults.length,
    closed: results.filter((r) => r.status === 'closed').length,
    failed,
    results,
  }
  return failed > 0 ? ctx.json(body, 500) : ctx.json(body)
}, { auth: 'bearer-token' })
