import { erc20Abi, parseAbi, type Address, type PublicClient } from 'viem'
import { z } from 'zod'
import { amount } from './policy'

export const reservePolicyAbi = parseAbi([
  'function policy() view returns (address)',
  'function reserveAddress() view returns (address)',
  'function quoteAsset() view returns (address)',
  'function totalNav() view returns (uint256)',
  'function reserveTerms(address) view returns (address,uint256,uint256)',
  'function reserveState(address) view returns (uint256,uint256,uint256,uint256,uint256)',
])
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
export const ReserveSchema = z.object({
  policy: address,
  address,
  reserveShares: amount,
  otherShares: amount,
  ratioBps: z.number().int().min(0).max(10000),
  absoluteCap: amount,
  headroom: amount,
  value: amount,
  quoteAsset: address,
  quoteDecimals: z.number().int().min(0).max(18),
}).strict()
export type ReserveState = z.infer<typeof ReserveSchema>

/** Pinned, read-only. A failed or legacy read must stay unavailable, never a fabricated zero. */
export async function readReserveState(client: PublicClient, engine: Address, blockNumber: bigint): Promise<ReserveState> {
  const read = (functionName: 'policy' | 'reserveAddress' | 'quoteAsset' | 'totalNav') =>
    client.readContract({ address: engine, abi: reservePolicyAbi, functionName, blockNumber })
  const [policy, cached, quote, nav] = await Promise.all([
    read('policy'), read('reserveAddress'), read('quoteAsset'), read('totalNav'),
  ])
  const [terms, state, decimals] = await Promise.all([
    client.readContract({ address: policy as Address, abi: reservePolicyAbi, functionName: 'reserveTerms', args: [engine], blockNumber }),
    client.readContract({ address: policy as Address, abi: reservePolicyAbi, functionName: 'reserveState', args: [engine], blockNumber }),
    client.readContract({ address: quote as Address, abi: erc20Abi, functionName: 'decimals', blockNumber }),
  ])
  if (String(cached).toLowerCase() !== terms[0].toLowerCase() || terms[1] !== state[2] || terms[2] !== state[3])
    throw Error('reserve_policy_mismatch')
  const supply = state[0] + state[1]
  return ReserveSchema.parse({
    policy, address: terms[0], reserveShares: String(state[0]), otherShares: String(state[1]),
    ratioBps: Number(state[2]), absoluteCap: String(state[3]), headroom: String(state[4]),
    value: String(supply ? state[0] * BigInt(nav) / supply : 0n),
    quoteAsset: quote, quoteDecimals: decimals,
  })
}
