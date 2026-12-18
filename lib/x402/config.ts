// Env-driven x402 DIRECT facilitator assembly. The retired vault-backed settle path is unavailable;
// the standard x402 exact mode transfers payment directly to the seller's wallet.
import { DirectFacilitator } from './directFacilitator'
import { directSettler } from './directSettler'
import type { Facilitator } from './facilitator'
import { USDC_BY_NETWORK } from './networks'

export { USDC_BY_NETWORK }

export function supportedNetworks(): string[] {
  const raw = process.env.X402_SUPPORTED_NETWORKS
  const list = (raw ? raw.split(',') : ['base-sepolia']).map((s) => s.trim()).filter(Boolean)
  return list.filter((network) => network in USDC_BY_NETWORK)
}

export function defaultPayTo(): string | undefined {
  return process.env.X402_PAY_TO ?? process.env.MINTWARE_TREASURY_ADDRESS
}

/** Direct is the only active facilitator; disabled modes fail closed as unconfigured. */
export function getFacilitator(): Facilitator | null {
  if ((process.env.X402_SETTLE_PROVIDER ?? '').toLowerCase() !== 'direct') return null
  // payTo is pinned at the facilitator so no caller (incl. the public /api/x402/settle) can make the root gas
  // payer relay a transfer to anyone but the configured payee (self-audit OFFCHAIN-MONEY-03).
  const payTo = defaultPayTo()
  if (!payTo) return null
  return new DirectFacilitator({ supportedNetworks: supportedNetworks(), settler: directSettler(), payTo })
}

export function sellerReady(): boolean {
  return Boolean(getFacilitator() && defaultPayTo() && supportedNetworks().length)
}
