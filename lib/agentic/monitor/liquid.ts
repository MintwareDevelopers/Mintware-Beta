import { parseAbi, type Address, type PublicClient } from 'viem'

export const liquidHookAbi = parseAbi([
  'function mode() view returns (uint8)',
  'function poolId() view returns (bytes32)',
  'function poolManager() view returns (address)',
  'function liquidMark() view returns (address)',
  'function liquidConfig() view returns (uint24,uint24,uint24,uint24,uint24,uint24,uint32,bool,bool,uint24,uint24)',
  'function liquidFeeState(bool) view returns (uint24,bool,bool)',
  'function pendingLiquidConfigEta() view returns (uint64)',
  'function tradingPaused() view returns (bool)',
  'event LiquidMarkUnavailable(bytes32 indexed poolId,uint24 feePips)',
])
export type LiquidFeeState = {
  hook: Address; fresh: boolean; paused: boolean; fees: [number, number]; blocked: [boolean, boolean]
  maxFeePips: number; maxMarkAge: number; mevPipsPerGwei: number; mevCapPips: number
  pendingEta: string; unavailableEvents: number; fromBlock: string; throughBlock: string
}
/** Caller verifies engine/pool binding. Both quotes and the complete requested log window pin one head.
 * eth_call quotes use zero priority fee; the configured tax is reported separately. */
export async function readLiquidFeeState(client: PublicClient, hook: Address, block: bigint, from: bigint): Promise<LiquidFeeState> {
  if (from < 0n || from > block) throw Error('invalid_liquid_log_window')
  const common = { address: hook, abi: liquidHookAbi, blockNumber: block }
  if (await client.readContract({ ...common, functionName: 'mode' }) !== 1) throw Error('not_liquid_hook')
  const [c, a, b, eta, paused] = await Promise.all([
    client.readContract({ ...common, functionName: 'liquidConfig' }),
    client.readContract({ ...common, functionName: 'liquidFeeState', args: [true] }),
    client.readContract({ ...common, functionName: 'liquidFeeState', args: [false] }),
    client.readContract({ ...common, functionName: 'pendingLiquidConfigEta' }),
    client.readContract({ ...common, functionName: 'tradingPaused' }),
  ])
  let unavailableEvents = 0
  for (let start = from; start <= block; start += 5000n) {
    const logs = await client.getContractEvents({ address: hook, abi: liquidHookAbi,
      eventName: 'LiquidMarkUnavailable', fromBlock: start,
      toBlock: start + 4999n < block ? start + 4999n : block, strict: true })
    unavailableEvents += logs.length
  }
  return { hook, fresh: a[1] && b[1], paused, fees: [a[0], b[0]], blocked: [a[2], b[2]],
    maxFeePips: c[5], maxMarkAge: c[6], mevPipsPerGwei: c[9], mevCapPips: c[10],
    pendingEta: String(eta), unavailableEvents, fromBlock: String(from), throughBlock: String(block) }
}
