import { currentExecution } from '../supervisor/budget'
import { configuredRwaRead, configuredTrust } from './configured-read'
import { erc20Abi, parseAbi, type Address, type PublicClient } from 'viem'
import { readRwaUnit } from '@/lib/rwa/read'
import { RWA_HOOK_ABI } from '@/lib/web3/artifacts/marketEngine'
import { assertLocalForkRpc } from '../chains'
import { rpcClient } from '../ops/state'
import { ENGINE, HOOK } from './policy'
export const abi = parseAbi([
  'function keeper() view returns (address)',
  'function owner() view returns (address)',
  'function guardian() view returns (address)',
  'function appraisedAt() view returns (uint64)',
  'function observedAt() view returns (uint64)',
  'function hasAppraisal() view returns (bool)',
  'function pendingKeeper() view returns (address)',
  'function pendingKeeperEta() view returns (uint64)',
  'function pendingConfigEta() view returns (uint64)',
  'function quoteIsCurrency0() view returns (bool)',
  'function asset() view returns (address)',
  'function quoteAsset() view returns (address)',
  'function isFresh() view returns (bool)',
  'function postAppraisal(int24 tick,uint64 observation,bytes32 reportHash)',
  'event AppraisalPosted(int24 tick,int24 previousTick,uint64 at,address indexed by)',
])
export type Movement = { at: number; move: number }
export type AppraisalSnapshot = {
  chainId: number
  engine: Address
  hook: Address
  block: string
  blockHash: string
  timestamp: number
  config: readonly number[]
  appraisalTick: number
  appraisedAt: number
  observedAt: number
  fresh: boolean
  oracleReady: boolean
  inSpec: boolean
  band: unknown
  keeper: Address
  owner: Address
  guardian: Address
  paused: boolean
  pendingKeeper: Address
  pendingKeeperEta: number
  pendingConfigEta: number
  hasAppraisal: boolean
  quoteIsCurrency0: boolean
  assetDecimals: number
  quoteDecimals: number
  nav: string | null
  balances: unknown
  movements: Movement[]
  driftUsed: number
}
export async function readSnapshot(
  chainId: number,
  engine: Address,
  options: { fork?: string; client?: PublicClient } = {},
): Promise<AppraisalSnapshot> {
  if (chainId !== 84532 || engine.toLowerCase() !== ENGINE.toLowerCase())
    throw Error('admitted_testnet_engine_required')
  if (options.fork) assertLocalForkRpc(options.fork)
  const client =
    options.client ??
    rpcClient(
      options.fork ?? process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com',
    )
  if ((await client.getChainId()) !== (options.fork ? 31337 : chainId))
    throw Error('rpc_chain_mismatch')
  const block = await client.getBlock()
  const blockNumber = block.number
  const live = options.client
    ? await readRwaUnit({ ...client, getBlock: async () => block }, engine, undefined, currentExecution() ? configuredTrust(engine) : undefined)
    : await configuredRwaRead(engine, options.fork ?? process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com', blockNumber, !!options.fork)
  if (live.hook.address.toLowerCase() !== HOOK.toLowerCase()) throw Error('hook_binding_changed')
  const read = <
    N extends
      | 'keeper'
      | 'owner'
      | 'guardian'
      | 'appraisedAt'
      | 'observedAt'
      | 'pendingKeeper'
      | 'pendingKeeperEta'
      | 'pendingConfigEta'
      | 'hasAppraisal'
      | 'quoteIsCurrency0'
      | 'asset'
      | 'quoteAsset'
      | 'isFresh',
  >(
    functionName: N,
  ) => client.readContract({ address: HOOK, abi, functionName, blockNumber })
  const [
    keeper,
    owner,
    guardian,
    appraisedAt,
    observedAt,
    pendingKeeper,
    pendingKeeperEta,
    pendingConfigEta,
    hasAppraisal,
    quoteIsCurrency0,
    asset,
    quote,
    fresh,
    config,
  ] = await Promise.all([
    read('keeper'),
    read('owner'),
    read('guardian'),
    read('appraisedAt'),
    read('observedAt'),
    read('pendingKeeper'),
    read('pendingKeeperEta'),
    read('pendingConfigEta'),
    read('hasAppraisal'),
    read('quoteIsCurrency0'),
    read('asset'),
    read('quoteAsset'),
    read('isFresh'),
    client.readContract({ address: HOOK, abi: RWA_HOOK_ABI, functionName: 'config', blockNumber }),
  ])
  const [assetDecimals, quoteDecimals] = await Promise.all(
    [asset, quote].map((address) =>
      client.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber }),
    ),
  )
  // Private drift checkpoints have no getter. Reconstruct exactly from pinned AppraisalPosted logs
  // in (timestamp-86400, timestamp]; movements at the cutoff have expired in the contract.
  const cutoff = block.timestamp - 86400n
  const movements: Movement[] = []
  if (appraisedAt > cutoff) {
    let span = 50000n
    let low = blockNumber > span ? blockNumber - span : 0n
    let high = blockNumber
    while (low > 0n && (await client.getBlock({ blockNumber: low })).timestamp > cutoff) {
      span *= 2n
      low = blockNumber > span ? blockNumber - span : 0n
    }
    while (low < high) {
      const mid = (low + high) / 2n
      const b = await client.getBlock({ blockNumber: mid })
      if (b.timestamp <= cutoff) low = mid + 1n
      else high = mid
    }
    for (let start = low; start <= blockNumber; start += 50000n) {
      const end = start + 49999n < blockNumber ? start + 49999n : blockNumber
      const logs = await client.getContractEvents({
        address: HOOK,
        abi,
        eventName: 'AppraisalPosted',
        fromBlock: start,
        toBlock: end,
        strict: true,
      })
      for (const log of logs)
        if (log.args.at > cutoff)
          movements.push({
            at: Number(log.args.at),
            move: Math.abs(log.args.tick - log.args.previousTick),
          })
    }
  }
  if ((await client.getBlock({ blockNumber })).hash !== block.hash) throw Error('snapshot_reorg')
  return {
    chainId,
    engine,
    hook: HOOK,
    block: String(blockNumber),
    blockHash: block.hash,
    timestamp: Number(block.timestamp),
    config,
    appraisalTick: live.hook.appraisalTick,
    appraisedAt: Number(appraisedAt),
    observedAt: Number(observedAt),
    fresh,
    oracleReady: live.hook.oracleReady,
    inSpec: live.hook.inSpec,
    band: live.hook,
    keeper,
    owner,
    guardian,
    paused: live.hook.paused,
    pendingKeeper,
    pendingKeeperEta: Number(pendingKeeperEta),
    pendingConfigEta: Number(pendingConfigEta),
    hasAppraisal,
    quoteIsCurrency0,
    assetDecimals,
    quoteDecimals,
    nav: live.engine.nav,
    balances: live.engine.balances,
    movements,
    driftUsed: movements.reduce((n, m) => n + m.move, 0),
  }
}
