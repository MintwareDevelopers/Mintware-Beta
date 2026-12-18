import { encodeAbiParameters, keccak256, toHex, type Address, type PublicClient } from 'viem'
import { agenticChains } from '../chains'
import { abi } from '../ops/state'
import { policyFor } from '../ops/policy'
import { Q96, sqrt, sqrtAtTick } from '../ops/math'
import { decodedAction, type Preparation } from './action-model'

/** Reasons `decide()` emits for each owner action the console may sign with Privy. */
const REASONS: Record<string, readonly string[]> = {
  allocateIdle: ['retain_exit_reserve_in_adapters'],
  deployLiquidity: ['idle_above_exit_target', 'post_recenter_idle_excess'],
}
/** The pool may move between preparation and approval (15-minute expiry): tolerate drift up to twice the
 * policy's swap slippage from the CURRENT price, never more. */
const DRIFT_MULTIPLIER = 2n
const MIN_SQRT = sqrtAtTick(-887272)
const MAX_SQRT = sqrtAtTick(887272)

/**
 * AGENTIC-03: a Privy approval must not trust the journal-stored preparation on its own. Before signing,
 * re-validate it against the committed ops policy for that engine (`config/agentic/ops-policy.json`, the same
 * policy `decide()` uses) and against the pool's current on-chain price: the arguments must be ones `decide()`
 * could have produced — a known reason, a positive liquidity floor, and swap bounds no looser than the policy
 * slippage allows from the live price. Returns a refusal code, or null when the preparation is within policy.
 * Recall/allocation amounts are bounded by engine balances on chain and by the re-simulation, not here.
 */
export async function preparationPolicyViolation(
  p: Preparation,
  client: Pick<PublicClient, 'readContract'>,
): Promise<string | null> {
  const policy = policyFor(p.chainId, p.to)
  if (!policy) return 'policy_missing'
  let decoded: ReturnType<typeof decodedAction>
  try { decoded = decodedAction(p) } catch { return 'noncanonical_calldata' }
  const reasons = REASONS[decoded.functionName]
  if (!reasons) return 'function_not_allowed'
  if (!reasons.includes(p.reason)) return 'reason_not_from_policy'
  if (decoded.functionName !== 'deployLiquidity') return null

  const arg = (name: string) => decoded.arguments.find(a => a.name === name)!.value
  const zeroForOne = arg('zeroForOne') === 'true'
  const amountIn = BigInt(arg('amountIn')), minOut = BigInt(arg('minAmountOut'))
  const limit = BigInt(arg('sqrtPriceLimitX96')), minLiquidity = BigInt(arg('minLiquidity'))
  if (minLiquidity <= 0n) return 'min_liquidity_not_positive'
  if (amountIn === 0n) return minOut === 0n && limit === 0n ? null : 'swap_bounds_without_swap'
  if (minOut <= 0n) return 'min_out_not_positive'
  if (limit <= MIN_SQRT || limit >= MAX_SQRT) return 'price_limit_out_of_range'

  // Live price of the engine's own pool, bound to the code-reviewed chain config (never the preparation).
  const market = agenticChains[p.chainId]?.monitorMarket
  if (!market) return 'market_unconfigured'
  const engine = p.to as Address
  const key = await client.readContract({ address: engine, abi, functionName: 'poolKey' })
  const poolId = keccak256(encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], key))
  if (poolId !== market.poolId) return 'pool_binding_changed'
  const fee = BigInt(key[2])
  if (fee >= 1_000_000n) return 'dynamic_fee_unsupported'
  const slot = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n]))
  const packed = BigInt(await client.readContract({
    address: market.manager as Address, abi, functionName: 'extsload', args: [toHex(BigInt(slot), { size: 32 })] }))
  const price = packed & ((1n << 160n) - 1n)
  if (!price) return 'pool_price_unavailable'

  const band = BigInt(policy.swapSlippageBps) * DRIFT_MULTIPLIER
  if (band >= 10000n) return 'policy_slippage_invalid'
  const rate = price * price, q192 = Q96 * Q96, keep = 1_000_000n - fee
  if (zeroForOne) {
    if (limit < sqrt((rate * (10000n - band)) / 10000n)) return 'price_limit_beyond_policy'
    const expected = (amountIn * rate * keep) / q192 / 1_000_000n
    if (minOut < (expected * (10000n - band)) / 10000n) return 'min_out_below_policy'
  } else {
    if (limit > sqrt((rate * (10000n + band)) / 10000n)) return 'price_limit_beyond_policy'
    const expected = (amountIn * q192 * keep) / rate / 1_000_000n
    if (minOut < (expected * (10000n - band)) / 10000n) return 'min_out_below_policy'
  }
  return null
}
