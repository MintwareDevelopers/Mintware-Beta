// Buffer → vault SWEEP — the mirror of the refill. Refill redeems vault shares INTO the buffer to
// cover a deficit up to target; the sweep deposits surplus USDC (e.g. a card refund that pushed the
// buffer above target) back INTO the vault as senior shares. Together they pin the buffer AT target
// and keep everything above it earning — closing the "a refund strands idle USDC" drift.
//
// Pure decision + calldata here; the signing/broadcast orchestration is lib/org/bridgeSweep.ts. The
// deposit is signed by the member's OWN funding (Privy) wallet and credited to the member's OWN share
// position — it never leaves the member's control. Dark-launched behind CARD_BUFFER_SWEEP_ENABLED.
//
// Target vault (OFFCHAIN-MONEY-05, 2026-12 self-audit): the sweep returns surplus to the org's CARD
// FUNDING vault (orgs.card_funding_vault_address — the single-asset MintwareYieldVault the refill
// redeems from), never the Treasury vault. The calldata is encoded from that vault's own ABI
// (`deposit(uint256 assets_, address receiver)`), so the selector is guaranteed to exist on it. The
// previous `depositUSDC(uint256,uint256,address)` selector exists only on the Treasury vault.

import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from 'viem'
import { YIELD_VAULT_ABI } from '@/lib/web3/artifacts/mintwareYieldVault'

/**
 * Master runtime gate for the buffer→vault sweep. Fail-CLOSED (exact 'true' only), same posture as the
 * refill gate — moving the member's buffer surplus back on-chain is a deliberate ops act.
 */
export function bufferSweepEnabled(): boolean {
  return process.env.CARD_BUFFER_SWEEP_ENABLED === 'true'
}

/**
 * The amount (atomic USDC) to sweep from the buffer back into the vault: the surplus ABOVE target, but
 * only when it clears `minSweepAtomic` (so a few cents of drift don't trigger a gas-costly redeposit).
 * Returns 0 when at/below target or the surplus is too small. Leaves the buffer exactly at target.
 */
export function computeSweepAtomic(opts: {
  availableAtomic: bigint
  targetAtomic: bigint
  minSweepAtomic?: bigint
}): bigint {
  if (opts.availableAtomic <= opts.targetAtomic) return 0n
  const excess = opts.availableAtomic - opts.targetAtomic
  const min = opts.minSweepAtomic ?? 0n
  return excess >= min ? excess : 0n
}

/**
 * Encoded MintwareYieldVault `deposit(assets, receiver)` call for the funding wallet to sign (pure).
 * The single-asset vault has no on-chain minShares argument, so a non-zero `minShares` is refused
 * rather than silently dropped (it would otherwise read as a slippage floor that is not enforced).
 */
export function buildDepositCall(args: {
  vaultAddress: string
  assetsAtomic: bigint
  minShares?: bigint
  to: string
}): { to: Address; data: Hex; value: '0x0' } {
  if (!isAddress(args.vaultAddress)) throw new Error('invalid vaultAddress')
  if (!isAddress(args.to)) throw new Error('invalid to')
  if (args.assetsAtomic <= 0n) throw new Error('assetsAtomic must be > 0')
  const minShares = args.minShares ?? 0n
  if (minShares < 0n) throw new Error('minShares must be >= 0')
  if (minShares > 0n) throw new Error('minShares is not enforceable on the card funding vault deposit')
  const data = encodeFunctionData({
    abi: YIELD_VAULT_ABI,
    functionName: 'deposit',
    args: [args.assetsAtomic, getAddress(args.to)],
  })
  return { to: getAddress(args.vaultAddress), data, value: '0x0' }
}
