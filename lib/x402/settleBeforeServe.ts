// Settle-then-serve for x402 sellers (self-audit OFFCHAIN-MONEY-01 / API-AUTH-02).
//
// `require402` only proves a payload is well-formed and correctly signed — it cannot prove the payer holds the
// USDC or that the EIP-3009 nonce is unused. So a seller must not serve on a verify alone: it settles first and
// serves only once the transfer has mined successfully. A failed settle (unfunded wallet, replayed / already
// used authorization, reverted transfer, RPC failure) gets the same 402 challenge as an unpaid request.

import type { Facilitator } from './facilitator'
import type { Paid, Unpaid } from './require402'
import type { PaymentRequirements } from './types'
import { encodePaymentRequired } from './protocol'

export type SettledPayment = { settled: true; txHash?: string; network?: string }

/** Settle `paid` and return the receipt, or a 402 `Unpaid` the route returns verbatim (serve nothing). */
export async function settleBeforeServe(
  paid: Paid,
  facilitator: Facilitator,
  onFailure?: (reason: string) => void,
): Promise<SettledPayment | Unpaid> {
  let reason: string
  try {
    const res = await facilitator.settle(paid.requirements, paid.payload)
    if (res?.success) return { settled: true, txHash: res.txHash, network: res.network }
    reason = res?.errorReason ?? 'settlement_failed'
  } catch (e) {
    reason = String(e instanceof Error ? e.message : e)
  }
  onFailure?.(reason)
  // Detail (which may carry RPC/provider text) goes to the server log only; the payer gets a generic reason.
  return settlementChallenge(paid.requirements)
}

function settlementChallenge(reqs: PaymentRequirements): Unpaid {
  const accepts = [reqs]
  const error = 'settlement_failed'
  return {
    paid: false,
    status: 402,
    headers: { 'PAYMENT-REQUIRED': encodePaymentRequired(accepts, error) },
    body: { x402Version: 2, accepts, error },
  }
}
