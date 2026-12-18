import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeAbiParameters, encodeFunctionData, keccak256, type Hex } from 'viem'
import { PREPARED_ACTION_ABI } from '@/lib/web3/artifacts/preparedActions'
import { agenticChains } from '../chains'
import { Q96, sqrt } from '../ops/math'
import { OpsStore } from '../ops/store'
import { approveAction, readActions } from './actions'
import { preparationPolicyViolation } from './policy-check'
import type { Preparation } from './action-model'

// AGENTIC-03: the Privy approval re-validates a journal-stored preparation against the committed policy.
const chainId = 46630
const engine = '0xc5d44829a719fc4a87bd29a32839c4d92610d8d8'
const owner = '0x18ae027cf105393bf9fe6a9f0d06a761d2a0663c'
const key = ['0x0000000000000000000000000000000000000001', '0x0000000000000000000000000000000000000002', 3000, 60,
  '0x0000000000000000000000000000000000000000'] as const
const poolId = keccak256(encodeAbiParameters(
  [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], key))
const market = agenticChains[chainId].monitorMarket!
const original = { ...market }
beforeEach(() => { (market as { poolId: string }).poolId = poolId })
afterEach(() => { Object.assign(market, original) })

type ReadClient = Parameters<typeof preparationPolicyViolation>[1]
const client = (sqrtPrice = Q96, poolKey: readonly unknown[] = key) => ({
  readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
    functionName === 'poolKey' ? poolKey : (`0x${sqrtPrice.toString(16).padStart(64, '0')}` as Hex)),
}) as unknown as ReadClient
const deploy = (o: Partial<{ zeroForOne: boolean; amountIn: bigint; minOut: bigint; limit: bigint; minLiquidity: bigint }> = {}) => {
  // Honest decide() output at price 1.0, fee 0.3%, slippage 1%.
  const amountIn = o.amountIn ?? 1_000_000n
  const minOut = o.minOut ?? (amountIn * 997_000n / 1_000_000n) * 9900n / 10000n
  const limit = o.limit ?? sqrt(Q96 * Q96 * 9900n / 10000n)
  return encodeFunctionData({ abi: PREPARED_ACTION_ABI, functionName: 'deployLiquidity',
    args: [5n, 6n, o.zeroForOne ?? true, amountIn, minOut, limit, o.minLiquidity ?? 10n] })
}
const prep = (data: Hex, change: Partial<Preparation> = {}): Preparation => ({
  chainId, to: engine, from: owner, data, value: 0, simulation: { ok: true, block: '1' },
  expiresAt: new Date(Date.now() + 600_000).toISOString(), reason: 'idle_above_exit_target', snapshotBlock: '1', ...change,
})

it('accepts a deploy whose bounds match the committed policy at the live price', async () => {
  expect(await preparationPolicyViolation(prep(deploy()), client())).toBeNull()
  // Within the tolerated drift (price moved 1% since preparation).
  expect(await preparationPolicyViolation(prep(deploy()), client(sqrt(Q96 * Q96 * 10100n / 10000n)))).toBeNull()
})
it('accepts allocateIdle with its decide() reason only', async () => {
  const idle = encodeFunctionData({ abi: PREPARED_ACTION_ABI, functionName: 'allocateIdle', args: [1n, 2n] })
  expect(await preparationPolicyViolation(prep(idle, { reason: 'retain_exit_reserve_in_adapters' }), client())).toBeNull()
  expect(await preparationPolicyViolation(prep(idle, { reason: 'operator says so' }), client())).toBe('reason_not_from_policy')
})
it('refuses an engine with no committed policy', async () => {
  expect(await preparationPolicyViolation(prep(deploy(), { to: '0x0000000000000000000000000000000000005678' }), client()))
    .toBe('policy_missing')
})
it('refuses swap bounds a journal writer chose outside the policy', async () => {
  const c = client()
  expect(await preparationPolicyViolation(prep(deploy({ minOut: 1n })), c)).toBe('min_out_below_policy')
  expect(await preparationPolicyViolation(prep(deploy({ minOut: 0n })), c)).toBe('min_out_not_positive')
  expect(await preparationPolicyViolation(prep(deploy({ limit: sqrt(Q96 * Q96 / 2n) })), c)).toBe('price_limit_beyond_policy')
  expect(await preparationPolicyViolation(prep(deploy({ minLiquidity: 0n })), c)).toBe('min_liquidity_not_positive')
  expect(await preparationPolicyViolation(prep(deploy({ amountIn: 0n })), c)).toBe('swap_bounds_without_swap')
  expect(await preparationPolicyViolation(prep(deploy({ amountIn: 0n, minOut: 0n, limit: 0n })), c)).toBeNull()
  // Honest-looking bounds become out of policy when the live price has moved away by more than the drift band.
  expect(await preparationPolicyViolation(prep(deploy()), client(sqrt(Q96 * Q96 * 11000n / 10000n)))).toBe('price_limit_beyond_policy')
  // oneForZero mirror: a limit far above the live price is refused.
  expect(await preparationPolicyViolation(prep(deploy({ zeroForOne: false, limit: sqrt(Q96 * Q96 * 2n) })), c)).toBe('price_limit_beyond_policy')
})
it('refuses when the engine is bound to a different pool than the reviewed config', async () => {
  expect(await preparationPolicyViolation(prep(deploy()), client(Q96, [key[0], key[1], 500, 10, key[4]]))).toBe('pool_binding_changed')
})
it('approveAction refuses an out-of-policy preparation before any signer is requested', async () => {
  const root = await mkdtemp(join(tmpdir(), 'policy-check-'))
  try {
    const store = new OpsStore(root)
    const transaction = prep(deploy({ minOut: 1n }))
    await store.append({ kind: 'inbox', item: { id: 'c'.repeat(64), scope: 'engine', title: 'x', type: 'prepared', state: 'open', evidence: ['e'], transaction } })
    const action = (await readActions(store)).find(a => a.itemId === 'c'.repeat(64))!
    const signer = vi.fn()
    await expect(approveAction(store, action.id, 'did:privy:operator', () => client() as never, signer as never))
      .rejects.toThrow('preparation_outside_policy:min_out_below_policy')
    expect(signer).not.toHaveBeenCalled()
  } finally { await rm(root, { recursive: true, force: true }) }
})
