import { parseAbi, type Address, type PublicClient } from 'viem'
import { z } from 'zod'
import { amount } from '../ops/policy'

export const earnFeeAbi = parseAbi([
  'function policy() view returns (address)',
  'function feeTerms() view returns (uint256,address)',
  'function highWaterMark() view returns (uint256)',
  'function feeSharesMinted() view returns (uint256)',
  'function pendingFeeShares() view returns (uint256)',
  'function convertToAssets(uint256) view returns (uint256)',
])
export const EarnFeeSchema = z.object({
  policy: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  recipient: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  bps: z.number().int().min(0).max(2000),
  highWaterMark: amount,
  mintedShares: amount,
  pendingShares: amount,
}).strict()
export type EarnFee = z.infer<typeof EarnFeeSchema>
/** Legacy or unreadable deployments stay explicitly unknown. All reads share one block. */
export async function readEarnFee(client: PublicClient, vault: Address, blockNumber: bigint): Promise<EarnFee> {
  const read = (functionName: 'policy' | 'feeTerms' | 'highWaterMark' | 'feeSharesMinted' | 'pendingFeeShares') =>
    client.readContract({ address: vault, abi: earnFeeAbi, functionName, blockNumber })
  const [policy, terms, highWaterMark, mintedShares, pendingShares] = await Promise.all([
    read('policy'), read('feeTerms'), read('highWaterMark'), read('feeSharesMinted'), read('pendingFeeShares'),
  ])
  const [bps, recipient] = terms as readonly [bigint, Address]
  return EarnFeeSchema.parse({ policy, recipient, bps: Number(bps), highWaterMark: String(highWaterMark),
    mintedShares: String(mintedShares), pendingShares: String(pendingShares) })
}
