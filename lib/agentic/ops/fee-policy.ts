import { parseAbi, keccak256, type Address, type PublicClient } from 'viem'
import { z } from 'zod'
import { amount } from './policy'

export const feePolicyAbi = parseAbi([
  'function lifecycleModule() view returns (address)',
  'function policy() view returns (address)',
  'function feesOwed0() view returns (uint256)',
  'function feesOwed1() view returns (uint256)',
  'function FEE_CEILING_BPS() view returns (uint16)',
  'function feeTerms(address) view returns (uint256,address)',
  'function settings(address,uint8) view returns (uint256,uint256,uint256)',
])
export const FeePolicySchema = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  feeBps: amount,
  effectiveBps: z.number().int().min(0).max(2000),
  recipient: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  adapterYieldFee: z.literal(true).optional(),
  owed: z.tuple([amount, amount]),
  pending: z.array(z.object({ param: z.union([z.literal(0), z.literal(1)]), value: amount, eta: amount }).strict()),
}).strict()
export type FeePolicy = z.infer<typeof FeePolicySchema>

/** All reads use the snapshot block. Absence means unavailable/legacy, never an inferred 0% fee. */
export async function readFeePolicy(client: PublicClient, engine: Address, blockNumber: bigint): Promise<FeePolicy> {
  const readEngine = (functionName: 'policy' | 'feesOwed0' | 'feesOwed1' | 'FEE_CEILING_BPS') =>
    client.readContract({ address: engine, abi: feePolicyAbi, functionName, blockNumber })
  const [policy, owed0, owed1, ceiling] = await Promise.all([
    readEngine('policy'), readEngine('feesOwed0'), readEngine('feesOwed1'), readEngine('FEE_CEILING_BPS'),
  ])
  const address = policy as Address
  const [terms, fee, recipient] = await Promise.all([
    client.readContract({ address, abi: feePolicyAbi, functionName: 'feeTerms', args: [engine], blockNumber }),
    client.readContract({ address, abi: feePolicyAbi, functionName: 'settings', args: [engine, 0], blockNumber }),
    client.readContract({ address, abi: feePolicyAbi, functionName: 'settings', args: [engine, 1], blockNumber }),
  ])
  let adapterYieldFee: true | undefined
  try {
    const lifecycleModule = await client.readContract({address: engine, abi: feePolicyAbi, functionName: 'lifecycleModule', blockNumber})
    const code = await client.getCode({address: lifecycleModule, blockNumber})
    // The historical deployed module and current T11b source both charge adapter-yield fees.
    if (code && [
      '0x28815e2fe14cdfdbb34859daa3d34dcb34f1e09ab48c8ab6f9449c5c10e42172',
      '0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1',
    ].includes(keccak256(code))) adapterYieldFee = true
  } catch { /* Unknown module versions do not imply adapter-yield fees. */ }
  return FeePolicySchema.parse({
    adapterYieldFee,
    address, feeBps: String(terms[0]), recipient: terms[1],
    effectiveBps: terms[0] <= BigInt(ceiling) && BigInt(terms[1]) !== 0n ? Number(terms[0]) : 0,
    owed: [String(owed0), String(owed1)],
    pending: [fee, recipient].flatMap((s, param) => s[2] ? [{ param, value: String(s[1]), eta: String(s[2]) }] : []),
  })
}
