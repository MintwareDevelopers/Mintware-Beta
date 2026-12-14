import {
  BaseError,
  ContractFunctionRevertedError,
  encodeAbiParameters,
  erc20Abi,
  keccak256,
  toHex,
  type StateOverride,
} from 'viem'
import { engineAbi, type JourneyClient } from './client'
import type { JourneyInput, Observation } from './eligibility'
import { estimate } from './estimate'
class SimulationUnavailable extends Error {}
function unsupported(error: unknown): boolean {
  if (error instanceof SimulationUnavailable) return true
  if (error instanceof BaseError) {
    if (
      error.walk((e) => e instanceof ContractFunctionRevertedError) instanceof
      ContractFunctionRevertedError
    )
      return false
    const cause = error.walk(
      (e) =>
        typeof e === 'object' &&
        e !== null &&
        'code' in e &&
        (e.code === -32601 || e.code === -32602),
    )
    return (
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      (cause.code === -32601 || cause.code === -32602)
    )
  }
  return false
}
export type Quote = {
  method: 'simulation' | 'nav_estimate'
  shares: string
  amount0: string
  amount1: string
  minShares: string
  minAmount0: string
  minAmount1: string
}
/** Discover only a plain Solidity allowance mapping, proving it with an overridden allowance read.
 * Overrides affect eth_call only; never write storage or assume a token layout on a live chain. */
async function allowanceOverrides(
  input: JourneyInput,
  observation: Observation,
  client: JourneyClient,
): Promise<StateOverride> {
  const overrides: StateOverride = []
  if (input.intent.kind !== 'deposit') return overrides
  for (const [i, amount] of [input.intent.amount0, input.intent.amount1].entries()) {
    if (BigInt(amount) <= BigInt(observation.allowances[i])) continue
    let found = false
    for (let slot = 0; slot < 32; slot++) {
      const outer = keccak256(
        encodeAbiParameters(
          [{ type: 'address' }, { type: 'uint256' }],
          [input.wallet, BigInt(slot)],
        ),
      )
      const key = keccak256(
        encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [input.engine, outer]),
      )
      const candidate = {
        address: observation.tokens[i],
        stateDiff: [{ slot: key, value: toHex(BigInt(amount), { size: 32 }) }],
      }
      const value = await client.readContract({
        address: observation.tokens[i],
        abi: erc20Abi,
        functionName: 'allowance',
        args: [input.wallet, input.engine],
        blockNumber: BigInt(observation.block),
        stateOverride: [candidate],
      })
      if (value === BigInt(amount)) {
        overrides.push(candidate)
        found = true
        break
      }
    }
    if (!found) throw new SimulationUnavailable('allowance_layout_unavailable')
  }
  return overrides
}
export async function quote(
  input: JourneyInput,
  observation: Observation,
  client: JourneyClient,
): Promise<Quote> {
  const floor = (v: bigint) => (v * BigInt(10000 - input.intent.slippageBps)) / 10000n
  const common = {
    address: input.engine,
    abi: engineAbi,
    account: input.wallet,
    blockNumber: BigInt(observation.block),
  }
  try {
    if (input.intent.kind === 'deposit') {
      const stateOverride = await allowanceOverrides(input, observation, client)
      const args = [BigInt(input.intent.amount0), BigInt(input.intent.amount1), 1n] as const
      const { result } = await client.simulateContract({
        ...common,
        functionName: 'deposit',
        args,
        stateOverride,
      })
      const min = floor(result)
      if (min === 0n) throw Error('zero_floor')
      await client.simulateContract({
        ...common,
        functionName: 'deposit',
        args: [args[0], args[1], min],
        stateOverride,
      })
      return {
        method: 'simulation',
        shares: String(result),
        amount0: input.intent.amount0,
        amount1: input.intent.amount1,
        minShares: String(min),
        minAmount0: '0',
        minAmount1: '0',
      }
    }
    const args = [BigInt(input.intent.shares), input.intent.recipient, 0n, 0n] as const
    const {
      result: [burned, a, b],
    } = await client.simulateContract({ ...common, functionName: 'withdraw', args })
    if (burned === 0n || (a === 0n && b === 0n)) throw Error('empty_exit')
    const min0 = floor(a)
    const min1 = floor(b)
    if ((a > 0n && min0 === 0n) || (b > 0n && min1 === 0n)) throw Error('zero_floor')
    await client.simulateContract({
      ...common,
      functionName: 'withdraw',
      args: [args[0], args[1], min0, min1],
    })
    return {
      method: 'simulation',
      shares: String(burned),
      amount0: String(a),
      amount1: String(b),
      minShares: '0',
      minAmount0: String(min0),
      minAmount1: String(min1),
    }
  } catch (error) {
    if (unsupported(error))
      try {
        return await estimate(input, observation, client)
      } catch {
        /* No reliable NAV estimate. */
      }
    throw Error('quote_unavailable', { cause: error })
  }
}
