// Recorder for the unified org-treasury spend ledger (`treasury_spend_events`, migration
// 20260829000001). Every spend rail writes here so a team can see + report on every dollar that
// moved. Mirrors the two proven patterns:
//   • card_swipe_events (the retired card settlement path) — an AWAITED lifecycle row whose `settled` flag is
//     durable and gated on receipt.status === 'success'; and
//   • settleLog.ts — a fire-and-forget mirror that must never block a settle path.
//
// Recording must never break a payment: the awaited helpers catch + log and return a soft signal
// (empty ids / void) rather than throwing. Reads go through a server route on the service-role
// client (deny-all RLS), never the browser.

import { getServiceClient } from '@/lib/web2/supabase'
import { log } from '@/lib/logger'

export type SpendType = 'vendor_pay' | 'payroll' | 'card_swipe' | 'x402' | 'deposit' | 'withdraw'
export type SpendStatus = 'recorded' | 'settled' | 'failed'

export interface SpendRow {
  orgId: string
  spendType: SpendType
  toWallet: string
  amountAtomicUsdc: string
  provider?: string | null
  providerEventRef?: string | null
  batchId?: string | null
  initiatedBy?: string | null
  initiatorRole?: string | null
  fromWallet?: string | null
  asset?: string
  chainId?: number | null
  category?: string | null
  memo?: string | null
  status?: SpendStatus
  settled?: boolean
  settleTx?: string | null
}

function toDbRow(r: SpendRow) {
  return {
    org_id: r.orgId,
    spend_type: r.spendType,
    provider: r.provider ?? null,
    provider_event_ref: r.providerEventRef ?? null,
    batch_id: r.batchId ?? null,
    initiated_by: r.initiatedBy?.toLowerCase() ?? null,
    initiator_role: r.initiatorRole ?? null,
    from_wallet: r.fromWallet?.toLowerCase() ?? null,
    to_wallet: r.toWallet.toLowerCase(),
    amount_atomic_usdc: r.amountAtomicUsdc,
    asset: r.asset ?? 'USDC',
    chain_id: r.chainId ?? null,
    category: r.category ?? null,
    memo: r.memo ?? null,
    status: r.status ?? 'recorded',
    settled: r.settled ?? false,
    settle_tx: r.settleTx ?? null,
  }
}

/** Record N spend rows (awaited). Returns the inserted row ids in order, or [] on failure — never
 *  throws, because a recording failure must not break the pay flow (it is surfaced via the logger). */
export async function recordSpendEvents(rows: SpendRow[]): Promise<string[]> {
  if (rows.length === 0) return []
  try {
    const supabase = getServiceClient()
    const { data, error } = await supabase
      .from('treasury_spend_events')
      .insert(rows.map(toDbRow))
      .select('id')
    if (error) {
      log.error('treasury-spend-log', 'Insert failed', { message: error.message })
      return []
    }
    return (data ?? []).map((d: { id: string }) => d.id)
  } catch (err) {
    log.error('treasury-spend-log', 'Threw synchronously', { err: err instanceof Error ? err.message : String(err) })
    return []
  }
}

/** Mark a recorded spend settled — call ONLY after the tx mined with receipt.status === 'success'
 *  (mirrors the retired card settlement reconciliation rule; a reverted tx must never be recorded settled). */
export async function markSpendSettled(
  id: string,
  fields: { settleTx: string; sharesBurned?: string | null },
): Promise<void> {
  try {
    const supabase = getServiceClient()
    const { error } = await supabase
      .from('treasury_spend_events')
      .update({
        status: 'settled',
        settled: true,
        settle_tx: fields.settleTx,
        receipt_status: 'success',
        shares_burned: fields.sharesBurned ?? null,
        settled_at: new Date().toISOString(),
      })
      .eq('id', id)
    if (error) log.error('treasury-spend-log', 'Settle-mark failed', { id, message: error.message })
  } catch (err) {
    log.error('treasury-spend-log', 'Settle-mark threw', { id, err: err instanceof Error ? err.message : String(err) })
  }
}

/** Mark a recorded spend failed (settle reverted or errored). */
export async function markSpendFailed(id: string, reason: string): Promise<void> {
  try {
    const supabase = getServiceClient()
    const { error } = await supabase
      .from('treasury_spend_events')
      .update({ status: 'failed', error_reason: reason })
      .eq('id', id)
    if (error) log.error('treasury-spend-log', 'Fail-mark failed', { id, message: error.message })
  } catch (err) {
    log.error('treasury-spend-log', 'Fail-mark threw', { id, err: err instanceof Error ? err.message : String(err) })
  }
}

/** Sum a member's already-recorded (non-failed) spend for the current UTC day, atomic 6dp USDC.
 *  Powers the CUMULATIVE daily cap pre-check in the pay route.
 *
 *  OFFCHAIN-MONEY-07 (2026-12 self-audit): a ledger read error used to return 0n ("nothing spent"),
 *  which let a capped role pass the cap whenever the read failed. It now returns `null` (unknown) and
 *  the caller must REFUSE the payment. The authoritative check is the atomic
 *  `recordSpendEventsWithinCap` below; this read only gives an early, informative rejection. */
export async function spentTodayAtomic(orgId: string, memberWallet: string): Promise<bigint | null> {
  try {
    const supabase = getServiceClient()
    const start = new Date()
    start.setUTCHours(0, 0, 0, 0)
    const { data, error } = await supabase
      .from('treasury_spend_events')
      .select('amount_atomic_usdc')
      .eq('org_id', orgId)
      .eq('initiated_by', memberWallet.toLowerCase())
      .neq('status', 'failed')
      .gte('created_at', start.toISOString())
    if (error) {
      log.error('treasury-spend-log', 'spentToday query failed; refusing (fail closed)', { message: error.message })
      return null
    }
    return (data ?? []).reduce((acc: bigint, r: { amount_atomic_usdc: string }) => {
      try { return acc + BigInt(r.amount_atomic_usdc) } catch { return acc }
    }, 0n)
  } catch (err) {
    log.error('treasury-spend-log', 'spentToday threw; refusing (fail closed)', { err: err instanceof Error ? err.message : String(err) })
    return null
  }
}

export type CappedRecordResult =
  | { ok: true; ids: string[]; spentToday: bigint }
  | { ok: false; reason: 'over_cap'; spentToday: bigint }
  | { ok: false; reason: 'ledger_unavailable' }

/**
 * OFFCHAIN-MONEY-07: check the member's cumulative daily cap AND record the legs in one transaction
 * (`record_treasury_spend_within_cap`, migration 20261218000027 — per-org advisory lock), so two
 * concurrent pays can't both pass a check-then-insert. `capAtomic` null = uncapped (owner). Every row
 * must belong to `orgId` and be initiated by `memberWallet`. Unlike `recordSpendEvents`, a failure here
 * is NOT soft: the caller must refuse the payment (`ledger_unavailable`) — the cap can't be proven.
 */
export async function recordSpendEventsWithinCap(opts: {
  orgId: string
  memberWallet: string
  capAtomic: bigint | null
  rows: SpendRow[]
}): Promise<CappedRecordResult> {
  const member = opts.memberWallet.toLowerCase()
  if (opts.rows.length === 0) return { ok: true, ids: [], spentToday: 0n }
  if (opts.rows.some((r) => r.orgId !== opts.orgId || r.initiatedBy?.toLowerCase() !== member)) {
    throw new Error('recordSpendEventsWithinCap: every row must match orgId and memberWallet')
  }
  try {
    const supabase = getServiceClient()
    const { data, error } = await supabase.rpc('record_treasury_spend_within_cap', {
      p_org_id: opts.orgId,
      p_initiated_by: member,
      p_cap_atomic: opts.capAtomic === null ? null : opts.capAtomic.toString(),
      p_rows: opts.rows.map(toDbRow),
    })
    if (error || !data || typeof data !== 'object') {
      log.error('treasury-spend-log', 'capped record failed; refusing (fail closed)', { message: error?.message })
      return { ok: false, reason: 'ledger_unavailable' }
    }
    const res = data as { ok?: boolean; reason?: string; ids?: string[]; spent_today?: string }
    let spentToday: bigint
    try { spentToday = BigInt(res.spent_today ?? '') } catch {
      log.error('treasury-spend-log', 'capped record returned a malformed spent_today; refusing')
      return { ok: false, reason: 'ledger_unavailable' }
    }
    if (res.ok === true && Array.isArray(res.ids)) return { ok: true, ids: res.ids.map(String), spentToday }
    if (res.ok === false && res.reason === 'over_cap') return { ok: false, reason: 'over_cap', spentToday }
    log.error('treasury-spend-log', 'capped record returned an unexpected shape; refusing')
    return { ok: false, reason: 'ledger_unavailable' }
  } catch (err) {
    log.error('treasury-spend-log', 'capped record threw; refusing (fail closed)', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, reason: 'ledger_unavailable' }
  }
}
