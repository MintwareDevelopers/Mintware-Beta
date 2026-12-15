import { agentRpcTransport, singleRpcTransport, type RpcOptions } from '../rpc'
import { deadlineClient } from '../supervisor/budget'
import { VenuesSchema, readEngineVenues } from './venues'
import { FeePolicySchema, readFeePolicy } from './fee-policy'
import { ReserveSchema, readReserveState } from './reserve-policy'
import { z } from 'zod'
import {
  createPublicClient,
  parseAbi,
  keccak256,
  encodeAbiParameters,
  toHex,
  type Address,
  type PublicClient,
} from 'viem'
import { readMarketEngineSnapshot } from '@/lib/gateway/marketEngine'
import { readAdmittedMarketsWithReport } from '../markets'
import { agenticChains, assertLocalForkRpc } from '../chains'
import { marketAdmissions } from '../admissions'
import { check, impacts, type StoredFinding } from '../monitor/checks'
import { amount } from './policy'
import { Q96, quoteValue } from './math'
export const abi = parseAbi([
  'function keeperState() view returns (uint256[6],uint256[6],uint256[6],uint256,uint256)',
  'function keeperConfigure(uint8,uint256,uint8)',
  'function keeperAllocateIdle(uint256,uint256,bytes32,bytes32)',
  'function keeperDeployLiquidity(uint256,uint256,bool,uint256,uint256,uint160,uint128,bytes32,bytes32) returns (uint128,uint256,uint256)',
  'function owner() view returns (address)',
  'function paused() view returns (bool)',
  'function poolKey() view returns (address,address,uint24,int24,address)',
  'function poolManager() view returns (address)',
  'function quoteAsset() view returns (address)',
  'function readPricesForExit() view returns (uint256,uint256)',
  'function recenterEdgeTicks() view returns (int24)',
  'function maxRecenterTickMove() view returns (int24)',
  'function lastRecenterAt() view returns (uint256)',
  'function recenterCooldown() view returns (uint64)',
  'function extsload(bytes32) view returns (bytes32)',
  'function harvest() returns (uint256,uint256)',
  'function recallIdle(uint256,uint256) returns (uint256,uint256)',
  'function allocateIdle(uint256,uint256)',
  'function recenter(uint128)',
  'function deployLiquidity(uint256,uint256,bool,uint256,uint256,uint160,uint128) returns (uint128,uint256,uint256)',
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
])
const integer = z.number().int().safe()
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
const token = z
  .object({ token: address, decimals: integer.min(0).max(18), engine: amount, idle: amount })
  .strict()
export const SnapshotSchema = z
  .object({
    chainId: integer.positive(),
    engine: address,
    block: amount,
    blockHash: z.string(),
    timestamp: integer.positive(),
    codeHash: z.string(),
    owner: address,
    keeper: z.object({ address, actionQuote: amount, periodQuote: amount,
      interval: integer.nonnegative(), slippageBps: integer.min(0).max(1000),
      reserveBps: integer.min(0).max(10000), last: amount, rollingQuote: amount,
    }).strict().optional(),
    feePolicy: FeePolicySchema.optional(),
    venueAdapters: z.array(VenuesSchema.nullable()).max(2).optional(),
    reserveStatus: z.enum(['none','ok','failed']).optional(),
    reserve: ReserveSchema.nullable().optional(),
    admitted: z.boolean(),
    activated: z.boolean(),
    paused: z.boolean(),
    errors: z.array(z.string()),
    marks: z.tuple([amount, amount]).nullable(),
    sequencerHealthy: z.boolean(),
    quoteIndex: z.union([z.literal(0), z.literal(1)]),
    balances: z.tuple([token, token]),
    nav: amount.nullable(),
    poolLiquidity: amount.optional(),
    sqrtPriceX96: amount,
    tick: integer.min(-887272).max(887272),
    tickLower: integer.min(-887272).max(887272),
    tickUpper: integer.min(-887272).max(887272),
    tickSpacing: integer.positive(),
    fee: integer.min(0).max(999999),
    edgeTicks: integer.nonnegative(),
    maxRecenterTickMove: integer.positive(),
    lastRecenterAt: amount,
    cooldown: amount,
    liquidity: amount,
    fees: z.tuple([amount, amount]).nullable(),
    spotQuote: amount,
    markQuote: amount,
    bandBps: integer.min(1).max(10000),
    criticalAlerts: z.array(z.string()),
    withdrawalsPending: z.boolean(),
  })
  .strict()
  .refine(
    (s) =>
      s.tickLower < s.tickUpper &&
      /^\d+$/.test(s.sqrtPriceX96) &&
      BigInt(s.sqrtPriceX96) > 4295128739n &&
      BigInt(s.sqrtPriceX96) < 1461446703485210103287273052203988822378723970342n,
    'invalid_pool_bounds',
  )
export type OpsSnapshot = z.infer<typeof SnapshotSchema>
export function rpcClient(chain: number | string, options: RpcOptions = {}) {
  return deadlineClient(createPublicClient({
    transport: typeof chain === 'number' ? agentRpcTransport(chain, options) : singleRpcTransport(chain),
    cacheTime: 0,
  }))
}
export async function readSnapshot(
  chainId: number,
  engine: Address,
  options: {
    client?: PublicClient
    fork?: string
    findings?: StoredFinding[]
    withdrawalsPending?: boolean
  } = {},
): Promise<OpsSnapshot> {
  const chain = agenticChains[chainId]
  const admission = marketAdmissions[chainId]?.find(
    (a) => a.engine.toLowerCase() === engine.toLowerCase() && a.kind === 'hookless',
  )
  if (
    !chain ||
    chain.kind !== 'testnet' ||
    !admission ||
    !chain.marketTrust ||
    !chain.monitorMarket
  )
    throw Error('admitted_testnet_engine_required')
  if (options.fork) assertLocalForkRpc(options.fork)
  const client =
    options.client ?? rpcClient(chainId, { fork: options.fork })
  const actualChain = await client.getChainId()
  if (actualChain !== (options.fork ? 31337 : chainId)) throw Error('rpc_chain_mismatch')
  const block = await client.getBlock()
  const blockNumber = block.number
  const pinned = {
    ...client,
    getBlockNumber: async () => blockNumber,
    getChainId: async () => chainId,
  }
  // Configured admission reader shares the gateway verifier's checks without mutating its quote env.
  const admitted = await readAdmittedMarketsWithReport(chainId, {
    client: pinned,
    admissions: { [chainId]: [admission] },
  })
  const base = await readMarketEngineSnapshot(client, engine, blockNumber)
  const read = <
    N extends
      | 'owner'
      | 'paused'
      | 'poolKey'
      | 'poolManager'
      | 'quoteAsset'
      | 'recenterEdgeTicks'
      | 'maxRecenterTickMove'
      | 'lastRecenterAt'
      | 'recenterCooldown',
  >(
    functionName: N,
  ) => client.readContract({ address: engine, abi, functionName, blockNumber })
  const [owner, paused, key, manager, quote, edgeTicks, maxRecenterTickMove, last, cooldown, code] =
    await Promise.all([
      read('owner'),
      read('paused'),
      read('poolKey'),
      read('poolManager'),
      read('quoteAsset'),
      read('recenterEdgeTicks'),
      read('maxRecenterTickMove'),
      read('lastRecenterAt'),
      read('recenterCooldown'),
      client.getCode({ address: engine, blockNumber }),
    ])
  let keeper: OpsSnapshot['keeper']
  try {
    const [limits,,,last,rolling] = await client.readContract({address: engine, abi, functionName: 'keeperState', blockNumber})
    keeper = {address: toHex(limits[0], {size:20}), actionQuote: String(limits[1]), periodQuote: String(limits[2]),
      interval:Number(limits[3]), slippageBps:Number(limits[4]), reserveBps:Number(limits[5]), last:String(last), rollingQuote:String(rolling)}
  } catch { /* Legacy immutable engines have no keeper ABI; owner preparation remains available. */ }
  const feePolicy = await readFeePolicy(client, engine, blockNumber).catch(() => undefined)
  // These immutable pre-T25 deployments have no reserve feature (reviewed runtime hashes).
  const legacy = ['0xf5528888715bf1c5bf524fca3f3bd2037548f45b5449591cb45fe8c678770f02', '0x12265465f22990958531313653ca15a6cc4e355d4bafbfc6ad9117f4abafa5d6'].includes(code ? keccak256(code) : '')
  const reserve = legacy ? null : await readReserveState(client, engine, blockNumber).catch(() => null)
  const reserveStatus = legacy || reserve?.address.toLowerCase() === `0x${'0'.repeat(40)}` ? 'none' : reserve ? 'ok' : 'failed'
  const errors = admitted.rejected.map((r) => r.reason)
  const poolId = keccak256(
    encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'address' },
        { type: 'uint24' },
        { type: 'int24' },
        { type: 'address' },
      ],
      key,
    ),
  )
  if (
    poolId !== chain.monitorMarket.poolId ||
    manager.toLowerCase() !== chain.monitorMarket.manager
  )
    errors.push('pool_binding_changed')
  const slot = keccak256(
    encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n]),
  )
  const packed = BigInt(
    await client.readContract({
      address: manager,
      abi,
      functionName: 'extsload',
      args: [slot],
      blockNumber,
    }),
  )
  const sqrtPriceX96 = packed & ((1n << 160n) - 1n)
  const rawTick = Number((packed >> 160n) & 0xffffffn)
  const tick = rawTick >= 0x800000 ? rawTick - 0x1000000 : rawTick
  const poolLiquidity =
    BigInt(
      await client.readContract({
        address: manager,
        abi,
        functionName: 'extsload',
        args: [toHex(BigInt(slot) + 3n, { size: 32 })],
        blockNumber,
      }),
    ) &
    ((1n << 128n) - 1n)
  let marks: readonly [bigint, bigint] | null = null
  let fees: readonly [bigint, bigint] | null = null
  try {
    marks = await client.readContract({
      address: engine,
      abi,
      functionName: 'readPricesForExit',
      account: engine,
      stateOverride: [{ address: engine, balance: 10n ** 18n }],
      blockNumber,
    })
  } catch {
    errors.push('mark_stale_or_unreadable')
  }
  try {
    fees = (
      await client.simulateContract({ address: engine, abi, functionName: 'harvest', blockNumber })
    ).result
  } catch {
    /* ask if needed */
  }
  let sequencerHealthy = true
  if (chain.sequencerUptimeFeed) {
    try {
      const [, answer, startedAt] = await client.readContract({
        address: chain.sequencerUptimeFeed,
        abi,
        functionName: 'latestRoundData',
        blockNumber,
      })
      sequencerHealthy = answer === 0n && startedAt > 0n && block.timestamp > startedAt + 3600n
    } catch {
      sequencerHealthy = false
    }
  }
  const q = quote.toLowerCase() === key[0].toLowerCase() ? 0 : 1
  const balances = base.balances.map(({ wallet: _wallet, ...b }, i) => ({
    ...b, engine: feePolicy ? String(BigInt(b.engine) - BigInt(feePolicy.owed[i])) : b.engine,
  }))
  const unit = 10n ** BigInt(balances[1 - q].decimals)
  const numerator = q === 0 ? Q96 : sqrtPriceX96
  const denominator = q === 0 ? sqrtPriceX96 : Q96
  const spotQuote = denominator
    ? (((unit * numerator) / denominator) * numerator) / denominator
    : 0n
  const markQuote = marks
    ? quoteValue(unit, balances[1 - q].decimals, balances[q].decimals, marks[1 - q])
    : 0n
  const criticalAlerts = impacts(options.findings ?? [], { chainId, engine, assetId: '' })
    .filter((f) => f.severity === 'critical')
    .map((f) => f.reason)
  if (spotQuote && markQuote)
    criticalAlerts.push(
      ...check({
        kind: 'pool_band',
        chainId,
        blockNumber: String(blockNumber),
        observedAt: Number(block.timestamp),
        subject: { type: 'market', id: engine, market: engine },
        values: {
          spot: String(spotQuote),
          mark: String(markQuote),
          bandBps: chain.monitorMarket.bandBps,
        },
      })
        .filter((f) => f.severity === 'critical')
        .map((f) => f.reason),
    )
  const venueAdapters = await readEngineVenues(client, engine, blockNumber).catch(() => { errors.push('venue_state_unavailable'); return undefined })
  return SnapshotSchema.parse({
    venueAdapters,
    chainId,
    engine: engine.toLowerCase(),
    block: String(blockNumber),
    blockHash: block.hash,
    timestamp: Number(block.timestamp),
    codeHash: code ? keccak256(code) : '0x',
    owner,
    keeper,
    feePolicy,
    reserve,
    reserveStatus,
    admitted: admitted.markets.length === 1,
    activated: base.activated,
    paused,
    errors,
    marks: marks?.map(String) ?? null,
    sequencerHealthy,
    quoteIndex: q,
    balances,
    nav: base.nav,
    poolLiquidity: String(poolLiquidity),
    sqrtPriceX96: String(sqrtPriceX96),
    tick,
    tickLower: base.position.tickLower,
    tickUpper: base.position.tickUpper,
    tickSpacing: key[3],
    fee: key[2],
    edgeTicks,
    maxRecenterTickMove,
    lastRecenterAt: String(last),
    cooldown: String(cooldown),
    liquidity: base.position.liquidity,
    fees: fees?.map(String) ?? null,
    spotQuote: String(spotQuote),
    markQuote: String(markQuote),
    bandBps: chain.monitorMarket.bandBps,
    criticalAlerts,
    withdrawalsPending: options.withdrawalsPending ?? false,
  })
}
