// Direct x402 facilitator — the STANDARD "exact" scheme with no YPN vault in the loop. `verify` is a pure
// signature + structural check (recipient == payTo, amount, window, valid EIP-3009 signature); there is NO
// NAV hold, because the payer isn't parking capital in a vault — they just pay. `settle` submits the signed
// transfer straight to the seller's wallet (lib/x402/directSettler.ts). This is the safer/simpler model when
// the seller only wants the fee. Select with X402_SETTLE_PROVIDER=direct.

import { PaymentRequirements, PaymentPayload, VerifyResult, SettleResult } from './types'
import { checkPayloadAgainst } from './protocol'
import { verifyEip3009Authorization } from './verifyAuthorization'
import { Facilitator, Settler } from './facilitator'
import { logSettleEvent } from './settleLog'
import { isPinnedAsset } from './networks'

export class DirectFacilitator implements Facilitator {
  /**
   * `payTo` — the ONLY recipient this facilitator will relay a transfer to. `getFacilitator()` always sets it
   * to the configured payee; it is optional only so unit tests can build a facilitator without one.
   */
  constructor(private readonly cfg: { supportedNetworks: string[]; settler: Settler; payTo?: string }) {}

  /**
   * Requirements arrive from callers (the public /api/x402/verify + /settle routes take them from the request
   * body), so never trust them: the network must be one we advertise, the asset must be that network's
   * canonical USDC, and the recipient must be our configured payee. Checked before any chain call
   * (self-audit OFFCHAIN-MONEY-03 / API-AUTH-01).
   */
  private pinned(reqs: PaymentRequirements): string | null {
    if (!reqs || typeof reqs.network !== 'string') return 'missing_requirements'
    if (!this.cfg.supportedNetworks.includes(reqs.network)) return 'unsupported_network'
    if (!isPinnedAsset(reqs.network, reqs.asset)) return 'unsupported_asset'
    if (this.cfg.payTo && String(reqs.payTo ?? '').toLowerCase() !== this.cfg.payTo.toLowerCase()) {
      return 'payee_not_allowed'
    }
    return null
  }

  async verify(reqs: PaymentRequirements, payload: PaymentPayload, now: number): Promise<VerifyResult> {
    const pin = this.pinned(reqs)
    if (pin) return { isValid: false, invalidReason: pin }
    const pre = checkPayloadAgainst(reqs, payload, now)
    if (!pre.ok) return { isValid: false, invalidReason: pre.reason }
    const auth = payload.payload.authorization
    const sigOk = await verifyEip3009Authorization({
      network: reqs.network,
      asset: reqs.asset,
      authorization: auth,
      signature: payload.payload.signature,
    })
    if (!sigOk) return { isValid: false, invalidReason: 'invalid_payment_signature', payer: auth.from }
    // No NAV hold in the direct model — the signed transfer IS the authorization. maxSettleable = the signed amount.
    return { isValid: true, payer: auth.from, maxSettleable: auth.value }
  }

  async settle(reqs: PaymentRequirements, payload: PaymentPayload): Promise<SettleResult> {
    // Same pins as verify — /api/x402/settle can be called directly, without a prior verify.
    const pin = this.pinned(reqs)
    if (pin) return { success: false, network: reqs?.network, errorReason: pin }
    // Direct settlement uses only the payer's EIP-3009 payment authorization.
    const res = await this.cfg.settler.settle({ payload, reqs })
    const result = { success: res.success, txHash: res.txHash, network: reqs.network, errorReason: res.errorReason }
    logSettleEvent(reqs, payload, result, 'direct')
    return result
  }

  async supported() {
    return { schemes: ['exact'], networks: this.cfg.supportedNetworks }
  }
}
