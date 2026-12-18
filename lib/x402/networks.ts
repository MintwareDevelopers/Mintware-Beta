// Dependency-free x402 network constants. Kept out of config.ts so the facilitator/settler can import them
// without a config.ts <-> directFacilitator.ts import cycle.

/** The ONLY token each network's x402 payments may settle in (canonical USDC). Settlement never calls any
 *  other contract, whatever a caller's `PaymentRequirements.asset` says (self-audit OFFCHAIN-MONEY-03). */
export const USDC_BY_NETWORK: Record<string, string> = {
  base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  'base-sepolia': '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
}

/** True when `asset` is empty (use the network default) or is exactly the canonical USDC for `network`. */
export function isPinnedAsset(network: string, asset: string | undefined): boolean {
  const usdc = USDC_BY_NETWORK[network]
  if (!usdc) return false
  return !asset || asset.toLowerCase() === usdc.toLowerCase()
}
