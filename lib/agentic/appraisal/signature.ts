import { encodeFunctionData, parseAbi, type Address, type Hex, type LocalAccount } from 'viem'
import { z } from 'zod'
import { getPrivyAppraisalSigner } from '@/lib/web3/oracleSigner'

export const SIGNED_APPRAISAL_ABI = parseAbi([
  'function postAppraisal(int24 tick,uint64 observation,bytes32 reportHash,uint64 expiry,uint256 nonce,bytes signature)',
  'function sourceEpoch() view returns (uint256)',
  'function sourceProvider() view returns (address)',
  'function priceSource() view returns (uint8)',
  'function priceAtTick(int24 tick) view returns (uint256)',
])
export const appraisalTypes = { Appraisal: [
  { name: 'hook', type: 'address' }, { name: 'chainId', type: 'uint256' },
  { name: 'tick', type: 'int24' }, { name: 'priceWad', type: 'uint256' },
  { name: 'timestamp', type: 'uint64' }, { name: 'validUntil', type: 'uint64' },
  { name: 'nonce', type: 'uint256' }, { name: 'reportHash', type: 'bytes32' },
  { name: 'sourceEpoch', type: 'uint256' },
] } as const
const uint = z.string().regex(/^(0|[1-9][0-9]*)$/).refine(v => BigInt(v) < 2n ** 256n)
const time = uint.refine(v => BigInt(v) < 2n ** 64n)
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
export const SignedAppraisalSchema = z.object({
  hook: address, chainId: z.number().int().positive().safe(), appraiser: address,
  tick: z.number().int().min(-887271).max(887271), priceWad: uint,
  timestamp: time, validUntil: time, nonce: uint, sourceEpoch: uint,
  reportHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  signature: z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/),
}).strict()
export type SignedAppraisal = z.infer<typeof SignedAppraisalSchema>
export function appraisalTypedData(a: Omit<SignedAppraisal, 'signature'>) {
  return {
    domain: { name: 'MintwareRwaAppraisalHook', version: '1', chainId: a.chainId, verifyingContract: a.hook as Address },
    types: appraisalTypes, primaryType: 'Appraisal' as const,
    message: { hook: a.hook as Address, chainId: BigInt(a.chainId), tick: a.tick, priceWad: BigInt(a.priceWad),
      timestamp: BigInt(a.timestamp), validUntil: BigInt(a.validUntil), nonce: BigInt(a.nonce),
      reportHash: a.reportHash as Hex, sourceEpoch: BigInt(a.sourceEpoch) },
  }
}
/** Explicit appraiser operation only. The default signer is Privy-only, with no env-key fallback. */
export async function signAppraisal(input: Omit<SignedAppraisal, 'signature'>,
  signer: () => Promise<LocalAccount> = getPrivyAppraisalSigner): Promise<SignedAppraisal> {
  const a = SignedAppraisalSchema.parse({ ...input, signature: '0x' })
  if (BigInt(a.priceWad) === 0n || BigInt(a.validUntil) < BigInt(a.timestamp)) throw Error('invalid_appraisal')
  const account = await signer()
  if (account.address.toLowerCase() !== a.appraiser.toLowerCase()) throw Error('appraiser_signer_mismatch')
  return { ...a, signature: await account.signTypedData(appraisalTypedData(a)) }
}
/** Preparation/keeper code consumes signed material; it never resolves the appraiser's wallet. */
export function signedAppraisalData(input: unknown, expected: {
  hook: Address; chainId: number; tick: number; observation: number; reportHash: string; priceWad: bigint; now: number
}): Hex {
  const a = SignedAppraisalSchema.parse(input)
  if (a.hook.toLowerCase() !== expected.hook.toLowerCase() || a.chainId !== expected.chainId
    || a.tick !== expected.tick || BigInt(a.timestamp) !== BigInt(expected.observation)
    || a.reportHash.toLowerCase() !== expected.reportHash.toLowerCase() || BigInt(a.priceWad) !== expected.priceWad
    || BigInt(a.validUntil) < BigInt(expected.now)) throw Error('signed_appraisal_scope_mismatch')
  return encodeFunctionData({ abi: SIGNED_APPRAISAL_ABI, functionName: 'postAppraisal',
    args: [a.tick, BigInt(a.timestamp), a.reportHash as Hex, BigInt(a.validUntil), BigInt(a.nonce), a.signature as Hex] })
}
