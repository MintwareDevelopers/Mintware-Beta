import { z } from 'zod'
import { decodeFunctionData, encodeFunctionData, type Hex } from 'viem'
import { PREPARED_ACTION_ABI } from '@/lib/web3/artifacts/preparedActions'
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
export const PreparationSchema = z.object({
  chainId: z.number().int().positive(), to: address, from: address,
  data: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(32768), value: z.literal(0),
  simulation: z.object({ ok: z.literal(true), block: z.string().regex(/^\d+$/) }).strict(),
  expiresAt: z.string().datetime(), reason: z.string().min(1), snapshotBlock: z.string().regex(/^\d+$/),
}).strict()
export type Preparation = z.infer<typeof PreparationSchema>
export type ReviewAction = {
  id: string; itemId: string; entry: string; title: string; evidence: string[]; label: string
  state: 'pending' | 'expired' | 'unavailable' | 'submitted' | 'done' | 'failed'
  transaction?: Preparation; manual: boolean; manualDetails?: unknown; txHash?: string; failure?: string
}
export const SimulationRequest = z.object({
  account: address, chainId: z.number().int().positive(), to: address,
  data: z.string().max(32768), value: z.literal(0),
}).strict()
export function decodedAction(p: Preparation) {
  const decoded = decodeFunctionData({ abi: PREPARED_ACTION_ABI, data: p.data as Hex })
  if (encodeFunctionData({ abi: PREPARED_ACTION_ABI, ...decoded } as Parameters<typeof encodeFunctionData>[0]).toLowerCase() !== p.data.toLowerCase()) throw Error('noncanonical_calldata')
  const fn = PREPARED_ACTION_ABI.find(f => f.name === decoded.functionName)!
  return { functionName: decoded.functionName, arguments: fn.inputs.map((input, i) => ({ name: input.name, type: input.type, value: String(decoded.args?.[i]) })) }
}
export function assertReview(action: ReviewAction, input: z.infer<typeof SimulationRequest>, now = Date.now()) {
  const p = action.transaction
  if (action.manual || !p || action.state !== 'pending') throw Error('action_not_pending')
  if (Date.parse(p.expiresAt) <= now) throw Error('preparation_expired')
  if (p.chainId !== input.chainId) throw Error('chain_mismatch')
  if (p.from.toLowerCase() !== input.account.toLowerCase()) throw Error('account_mismatch')
  if (p.to.toLowerCase() !== input.to.toLowerCase() || p.data.toLowerCase() !== input.data.toLowerCase() || p.value !== input.value) throw Error('preparation_changed')
  decodedAction(p)
  return p
}
export function safeOutput(p: Preparation) {
  return { chainId: String(p.chainId), transactions: [{ to: p.to, value: String(p.value), data: p.data }], meta: { description: p.reason } }
}

export function actionSummary(p: Preparation) {
  const decoded = decodedAction(p)
  const args = Object.fromEntries(decoded.arguments.map(arg => [arg.name, arg.value]))
  switch (decoded.functionName) {
    case 'postAppraisal': return `Update the approved appraisal to tick ${args.tick}.`
    case 'recenter': return `Recenter market liquidity, requiring at least ${args.minLiquidity} liquidity units.`
    case 'allocateIdle': case 'keeperAllocateIdle': return `Allocate ${args.amount0} token-0 units and ${args.amount1} token-1 units to idle reserves.`
    default: return `Deploy ${args.amount0} token-0 units and ${args.amount1} token-1 units as market liquidity, with a minimum of ${args.minLiquidity} liquidity units.`
  }
}
