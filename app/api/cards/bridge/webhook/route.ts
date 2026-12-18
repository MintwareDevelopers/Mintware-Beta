// Bridge card webhook — the "spend, still earning" reconciler for the Bridge rail.
//
// Unlike the Lithic ASA route, we do NOT authorize here (Bridge does, at its own pull time). This route
// only reacts to POSTED movements: a spend resyncs the cached buffer balance from chain and tops it back
// up (Gateway.refill redeeming a vault slice); a refund resyncs only. All the decision logic is in
// lib/org/bridgeReconcile.ts; verification/normalization in lib/cards/bridgeClient.ts.
//
// Replay defense (audit): verifyBridgeWebhook rejects events outside a freshness window; this route
// additionally dedupes on the event id (bridge_webhook_events) so a replay INSIDE the window is a no-op.
//
// Fail-closed: 503 when the rail/secret is unconfigured, 401 on a bad signature, 400 on a stale
// (replayed/old) timestamp. A deterministic skip (refill disabled, at target, card not live, ...) is
// acked 200 and stays skipped. OFFCHAIN-MONEY-10 (2026-12 self-audit): a TRANSIENT failure (DB/RPC read
// error, signer unavailable, a dependency throwing) used to be acked 200 AFTER the event id was already
// recorded, so Bridge's redelivery was swallowed as a replay and the buffer never topped up. Now the
// recorded id is released and the route answers 503 so Bridge retries; the id is still inserted
// BEFORE processing, so a concurrent duplicate delivery is still refused by the unique key. Refill is
// safe to re-run (sized off on-chain truth, fenced by its own lease + durable attempt ledger). Manual
// auth (Bridge signs with its own Stripe-style scheme), same category as the Lithic webhooks.

import type { NextRequest } from 'next/server'
import { createPublicClient, http, type PublicClient } from 'viem'
import { createHandler } from '@/lib/web2/routeHandler'
import { rpcForChain } from '@/lib/org/treasuryReader'
import { bridgeCardsEnabled } from '@/lib/cards/bridge'
import { bufferSweepEnabled } from '@/lib/cards/sweep'
import { normalizeBridgeEvent, verifyBridgeWebhook } from '@/lib/cards/bridgeClient'
import { reconcileBridgeEvent } from '@/lib/org/bridgeReconcile'
import { sweepBufferToVault } from '@/lib/org/bridgeSweep'
import { privySignerFromEnv } from '@/lib/org/walletSigner'
import { syncBufferBalance } from '@/lib/org/bufferMonitor'
import { refillCardBuffer } from '@/lib/org/bufferRefill'
import { readCardFundingGateway } from '@/lib/org/cardFundingReader'
import { viemChainFor } from '@/lib/web3/chains'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/** Refill failures worth a Bridge redelivery: infrastructure/read problems (5xx) — never a
 *  deterministic skip, a disabled rail, or a tx that needs operator reconciliation. */
const RETRYABLE_REFILL_REASONS = new Set(['read', 'config', 'chain', 'signer'])

export const POST = createHandler(async (req: NextRequest, ctx) => {
  if (!bridgeCardsEnabled()) return ctx.json({ error: 'bridge_rail_disabled' }, 503)

  const rawBody = await req.text()
  const headers: Record<string, string> = {}
  req.headers.forEach((v, k) => { headers[k] = v })

  const verified = verifyBridgeWebhook(rawBody, headers)
  if (!verified.ok) {
    if (verified.reason === 'unconfigured') return ctx.json({ error: 'bridge_webhook_unconfigured' }, 503)
    if (verified.reason === 'malformed') return ctx.json({ ok: true, ignored: true }, 200)
    if (verified.reason === 'stale') return ctx.json({ error: 'stale_event' }, 400) // replay / too old
    ctx.log.warn('cards.bridge', 'webhook signature verification failed')
    return ctx.json({ error: 'invalid_signature' }, 401)
  }

  const parsed = normalizeBridgeEvent(verified.event)
  if (parsed.kind === 'ignore' || !parsed.providerCardId) {
    return ctx.json({ ok: true, ignored: true }, 200)
  }

  // Set when processing hit a transient failure Bridge should redeliver (see header).
  let retryable = false
  let recordedEventId: string | null = null

  const releaseForRetry = async (why: string) => {
    if (recordedEventId) {
      const { error: delErr } = await ctx.supabase.from('bridge_webhook_events').delete().eq('event_id', recordedEventId)
      if (delErr) {
        // The id stays recorded, so Bridge's retry will be treated as a replay — surface it loudly.
        ctx.log.error('cards.bridge', 'could not release event id for retry; redelivery will be ignored', {
          eventId: recordedEventId, code: (delErr as { code?: string }).code,
        })
      }
    }
    ctx.log.warn('cards.bridge', 'transient processing failure — asking Bridge to retry', { why, eventId: parsed.eventId })
    return ctx.json({ ok: false, error: 'retry', reason: why }, 503)
  }

  try {
    // Idempotency: record the event id first; a duplicate (or concurrent) delivery short-circuits as a
    // no-op. The id is released again below only when processing failed transiently.
    if (parsed.eventId) {
      const { error: dupErr } = await ctx.supabase.from('bridge_webhook_events').insert({ event_id: parsed.eventId })
      if (dupErr) {
        if ((dupErr as { code?: string }).code === '23505') {
          return ctx.json({ ok: true, ignored: true, reason: 'replay' }, 200)
        }
        // a non-duplicate insert error (infra) — log and proceed; the reconcile is still safe to run.
        ctx.log.warn('cards.bridge', 'event dedup insert failed (proceeding)', { code: (dupErr as { code?: string }).code })
      } else {
        recordedEventId = parsed.eventId
      }
    }

    // Resolve the Bridge card id back to one of our cards.
    const { data: card, error: cardErr } = await ctx.supabase
      .from('org_cards')
      .select('id, org_id')
      .eq('bridge_card_id', parsed.providerCardId)
      .maybeSingle()
    if (cardErr) return await releaseForRetry('card_lookup_failed')
    if (!card) {
      ctx.log.info('cards.bridge', 'event for an unknown card — ignored', { providerCardId: parsed.providerCardId })
      return ctx.json({ ok: true, ignored: true, reason: 'unknown_card' }, 200)
    }

    const result = await reconcileBridgeEvent(
      { kind: parsed.kind, orgCardId: card.id, amountAtomic: parsed.amountAtomic, eventId: parsed.eventId },
      {
        syncBuffer: async (orgCardId) => {
          const s = await syncBufferBalance({ supabase: ctx.supabase, orgId: card.org_id, orgCardId, log: ctx.log })
          return { ok: s.ok }
        },
        refill: async (orgCardId) => {
          const r = await refillCardBuffer({ supabase: ctx.supabase, orgId: card.org_id, orgCardId, trigger: 'reactive', log: ctx.log })
          if (!r.ok && r.reason === 'disabled') {
            // rail is on but refill is off: the buffer will drain and never top up → eventual silent
            // declines. Surface it loudly so the misconfiguration is visible.
            ctx.log.warn('cards.bridge', 'Bridge spend but refill DISABLED — buffer will not top up', { orgCardId })
          }
          if (!r.ok && r.status >= 500 && RETRYABLE_REFILL_REASONS.has(r.reason)) retryable = true
          return r.ok ? { ok: true } : { ok: false, reason: r.reason }
        },
        // Deploy-gated: skims a refund's surplus back into the org's CARD FUNDING vault (the
        // single-asset vault refills redeem from — OFFCHAIN-MONEY-05), never the Treasury vault. Any
        // missing piece (flag off, no Privy signer, funding vault unset/invalid) is a clean, logged skip
        // — the surplus just stays in the buffer (the pre-sweep behavior). Never retried: a throw after
        // a deposit was broadcast must not re-sweep off a stale cached balance.
        sweep: async (orgCardId) => {
          if (!bufferSweepEnabled()) return { ok: false, reason: 'disabled' }
          try {
            const usdcAddress = process.env.BRIDGE_USDC_ADDRESS
            if (!usdcAddress) return { ok: false, reason: 'no_usdc' }
            const [{ data: c }, { data: o }, { data: b }] = await Promise.all([
              ctx.supabase.from('org_cards').select('member_wallet').eq('id', orgCardId).maybeSingle(),
              ctx.supabase.from('orgs')
                .select('card_funding_vault_address, card_funding_chain_id, treasury_vault_address')
                .eq('id', card.org_id).maybeSingle(),
              ctx.supabase.from('card_spend_buffers')
                .select('buffer_balance_atomic, reserved_atomic, buffer_target_atomic, privy_wallet_id')
                .eq('org_card_id', orgCardId).maybeSingle(),
            ])
            const fundingVault = o?.card_funding_vault_address as string | null | undefined
            const fundingChainId = o?.card_funding_chain_id as number | null | undefined
            if (!fundingVault || !fundingChainId) {
              ctx.log.warn('cards.bridge', 'refund sweep skipped: card funding vault not configured', { orgCardId })
              return { ok: false, reason: 'no_funding_vault' }
            }
            if (!c?.member_wallet || !b?.privy_wallet_id) return { ok: false, reason: 'unconfigured' }
            const rpcUrl = rpcForChain(fundingChainId)
            const chain = viemChainFor(fundingChainId)
            if (!rpcUrl || !chain) {
              ctx.log.warn('cards.bridge', 'refund sweep skipped: funding chain unsupported', { orgCardId, fundingChainId })
              return { ok: false, reason: 'chain' }
            }
            const publicClient = createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient
            // Same validation the refill applies: separate from the Treasury, single-asset vault,
            // asset == BRIDGE_USDC, bound Gateway. Refuse to deposit anywhere else.
            try {
              await readCardFundingGateway(publicClient, fundingVault as `0x${string}`, o?.treasury_vault_address as string | null | undefined)
            } catch (e) {
              ctx.log.warn('cards.bridge', 'refund sweep skipped: card funding vault failed validation', {
                orgCardId, error: e instanceof Error ? e.message : String(e),
              })
              return { ok: false, reason: 'funding_vault_invalid' }
            }
            const signer = privySignerFromEnv(b.privy_wallet_id, fundingChainId)
            if (!signer) return { ok: false, reason: 'signer' }
            const available = (() => { try { return BigInt(b.buffer_balance_atomic) - BigInt(b.reserved_atomic ?? 0) } catch { return 0n } })()
            const target = (() => { try { return BigInt(b.buffer_target_atomic) } catch { return 0n } })()
            const res = await sweepBufferToVault({
              usdcAddress,
              vaultAddress: fundingVault,
              member: c.member_wallet,
              availableAtomic: available,
              targetAtomic: target,
              signer,
              confirm: async (hash) => ({ success: (await publicClient.waitForTransactionReceipt({ hash })).status === 'success' }),
            })
            return res.ok ? { ok: true } : { ok: false, reason: res.reason }
          } catch (e) {
            ctx.log.error('cards.bridge', 'refund sweep threw', { orgCardId, error: e instanceof Error ? e.message : String(e) })
            return { ok: false, reason: 'error' }
          }
        },
        log: (m, meta) => ctx.log.info('cards.bridge', m, meta),
      },
    )
    // sync_failed = the on-chain resync read failed; error = a dependency threw. Both transient.
    if (result.action === 'sync_failed' || result.action === 'error' || retryable) {
      return await releaseForRetry(result.action === 'refill_skipped' ? `refill_${result.reason ?? 'failed'}` : result.action)
    }
    return ctx.json({ ok: true, ...result }, 200)
  } catch (e) {
    ctx.log.error('cards.bridge', 'webhook processing failed', {
      error: e instanceof Error ? e.message : String(e),
    })
    return await releaseForRetry('processing_failed')
  }
})
