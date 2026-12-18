// =============================================================================
// twoTokenMerkleBuilder.ts — Merkle tree for two-token weighted distributions
//
// Slice 3 of the oracle migration. Turns the per-wallet (amount0, amount1)
// allocation from weightedDistribution.ts into the tree whose root the oracle
// signs and MintwareWeightedDistributor verifies.
//
// Leaf encoding MUST match the contract (MintwareWeightedDistributor.claim):
//   keccak256(bytes.concat(keccak256(abi.encode(wallet, amount0, amount1))))
// which is exactly OpenZeppelin StandardMerkleTree with leaf types
//   ['address', 'uint256', 'uint256'].
//
// Amounts are converted to raw integer units per token decimals. Wallets whose
// (amount0, amount1) are both zero are dropped — the contract rejects a zero
// claim, and they carry no value.
// =============================================================================

import { StandardMerkleTree } from '@openzeppelin/merkle-tree'
import type { WeightedEntry } from './weightedDistribution'

export interface TwoTokenLeaf {
  wallet: string
  amount0Wei: string  // bigint as string
  amount1Wei: string  // bigint as string
  proof: string[]
}

export interface TwoTokenMerkleResult {
  root: string
  leaves: TwoTokenLeaf[]
  total0Wei: string   // Σ amount0Wei — the total0 the oracle signs (must be ≤ funded pot0)
  total1Wei: string   // Σ amount1Wei — the total1 the oracle signs (must be ≤ funded pot1)
  tree_dump: object
  walletsIncluded: number
  walletsDroppedZero: number
}

/** Convert a nominal token amount to raw integer units for `decimals`. */
export function toWei(amount: number, decimals: number): bigint {
  if (!(amount > 0)) return 0n
  // Scale then round DOWN (RWAPAY-04, self-audit 2026-12): Math.round could round several
  // leaves up and push Σ leaves above the funded pot, which the distributor rejects
  // (OverAllocated) and which would over-promise claimants. Flooring can only leave dust
  // unallocated, never over-allocate. Never emit a negative.
  const scaled = Math.floor(amount * 10 ** decimals)
  return scaled > 0 ? BigInt(scaled) : 0n
}

/**
 * Largest-remainder conversion of nominal amounts to integer units (RWAPAY-04).
 * Each leaf gets floor(amount × 10^decimals); the leftover units up to
 * floor(Σ amount × 10^decimals) go one each to the largest fractional remainders.
 * Σ result therefore never exceeds the floored scaled total (never over-allocates the
 * pot by rounding), while small pots split across many LPs are not floored to nothing.
 */
export function allocateUnits(amounts: number[], decimals: number): bigint[] {
  const scale = 10 ** decimals
  const scaled = amounts.map((a) => (a > 0 ? a * scale : 0))
  const base = scaled.map((x) => Math.floor(x))
  const target = Math.floor(scaled.reduce((s, x) => s + x, 0))
  let leftover = target - base.reduce((s, x) => s + x, 0)
  if (leftover > 0) {
    const order = scaled
      .map((x, i) => ({ i, rem: x - base[i] }))
      .filter((r) => r.rem > 0)
      .sort((a, b) => b.rem - a.rem || a.i - b.i)
    for (const { i } of order) {
      if (leftover <= 0) break
      base[i] += 1
      leftover -= 1
    }
  }
  return base.map((x) => (x > 0 ? BigInt(x) : 0n))
}

/**
 * Build the two-token Merkle tree.
 *
 * @param entries          per-wallet allocation from computeWeightedDistribution
 * @param token0Decimals   decimals of token0 (e.g. 18)
 * @param token1Decimals   decimals of token1 (e.g. 6 for USDC)
 */
export function buildTwoTokenMerkleTree(
  entries: WeightedEntry[],
  token0Decimals: number,
  token1Decimals: number
): TwoTokenMerkleResult {
  const amounts0 = allocateUnits(entries.map((e) => e.amount0), token0Decimals)
  const amounts1 = allocateUnits(entries.map((e) => e.amount1), token1Decimals)
  const rows = entries
    .map((e, i) => ({
      wallet: e.wallet.toLowerCase(),
      amount0Wei: amounts0[i],
      amount1Wei: amounts1[i],
    }))
    .filter((r) => r.amount0Wei > 0n || r.amount1Wei > 0n)

  const walletsDroppedZero = entries.length - rows.length

  if (rows.length === 0) {
    throw new Error('[twoTokenMerkleBuilder] Cannot build a tree with 0 non-zero entries')
  }

  const tree = StandardMerkleTree.of(
    rows.map((r) => [r.wallet, r.amount0Wei.toString(), r.amount1Wei.toString()]),
    ['address', 'uint256', 'uint256']
  )

  const proofByWallet = new Map<string, string[]>()
  for (const [i, [wallet]] of tree.entries()) {
    proofByWallet.set((wallet as string).toLowerCase(), tree.getProof(i))
  }

  const leaves: TwoTokenLeaf[] = rows.map((r) => ({
    wallet: r.wallet,
    amount0Wei: r.amount0Wei.toString(),
    amount1Wei: r.amount1Wei.toString(),
    proof: proofByWallet.get(r.wallet) ?? [],
  }))

  const total0Wei = rows.reduce((s, r) => s + r.amount0Wei, 0n)
  const total1Wei = rows.reduce((s, r) => s + r.amount1Wei, 0n)

  return {
    root: tree.root,
    leaves,
    total0Wei: total0Wei.toString(),
    total1Wei: total1Wei.toString(),
    tree_dump: tree.dump(),
    walletsIncluded: rows.length,
    walletsDroppedZero,
  }
}
