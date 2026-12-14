import { readWrapperState, type WrapperWatch } from '../monitor/wrapper'
import { readLiquidFeeState } from '../monitor/liquid'
import { readFeePolicy } from '../ops/fee-policy'
import { readReserveState } from '../ops/reserve-policy'
import { activationTransactions } from './activation'
import {
  erc20Abi,
  parseAbi,
  keccak256,
  encodeAbiParameters,
  toEventSelector,
  type Address,
  type PublicClient,
} from 'viem'
import { readMarketEngineSnapshot } from '@/lib/gateway/marketEngine'
import { MARKET_ENGINE_ABI } from '@/lib/web3/artifacts/marketEngine'
import { readSnapshot as readOps } from '../ops/state'
import { readSnapshot as readAppraisal } from '../appraisal/state'
import { amounts, sqrtAtTick } from '../ops/math'
import { rpcClient, abi as opsAbi } from '../ops/state'
import { agenticChains } from '../chains'
import { registry, type Entry } from '../supervisor/registry'
import { OpsStore } from '../ops/store'
import { project, type Item } from '../supervisor/inbox'
import { AssetVersionSchema, type AssetVersion } from '../domain'
import { reviewFactBundle } from '../facts/extract'
import { contextForAsset } from '../facts/review'
import type { Amount, Exit, Position, Snapshot } from './types'

const eventsAbi = parseAbi(['event FeesCollected(uint256 amount0,uint256 amount1)'])
const netEventsAbi = parseAbi(['event TradingFeesCollected(uint256 gross0,uint256 gross1,uint256 fee0,uint256 fee1)'])
const yieldEventsAbi = parseAbi(['event AdapterYieldCollected(address indexed token,uint256 gross,uint256 fee)'])
const quoteAbi = parseAbi(['function quoteAsset() view returns (address)'])
export type ReadOptions = {
  /** Servicing supplies its own period totals; avoid a redundant lifetime scan. */
  skipLifetimeFees?: boolean
  credit?: import('../credit/state').Watch[]
  wrappers?: (WrapperWatch & {chainId:number})[]
  chainId?: number
  entries?: Entry[]
  clients?: Record<number, PublicClient>
  fork?: string
  inbox?: Item[]
  assets?: AssetVersion[]
}
/** Force every downstream reader, including legacy unpinned reads, to the chosen block.
 * Historical block lookups (appraisal log window search) still work. */
export function pin(
  client: PublicClient,
  block: Awaited<ReturnType<PublicClient['getBlock']>>,
): PublicClient {
  return {
    ...client,
    getBlock: (async (args?: { blockNumber?: bigint }) =>
      args?.blockNumber !== undefined ? client.getBlock(args) : block) as PublicClient['getBlock'],
    getBlockNumber: async () => block.number!,
    readContract: ((args: Parameters<PublicClient['readContract']>[0]) =>
      client.readContract({ ...args, blockNumber: block.number! })) as PublicClient['readContract'],
    getCode: ((args) =>
      client.getCode({
        address: args.address,
        blockNumber: block.number!,
      })) as PublicClient['getCode'],
    simulateContract: ((args: Parameters<PublicClient['simulateContract']>[0]) =>
      client.simulateContract({
        ...args,
        blockTag: undefined,
        blockNumber: block.number!,
      } as never)) as unknown as PublicClient['simulateContract'],
  }
}
export async function simulateExit(
  client: PublicClient,
  engine: Address,
  wallet: Address,
  shares: string,
  block: bigint,
  tokens: { token: string; decimals: number }[],
): Promise<Exit> {
  if (BigInt(shares) === 0n)
    return { status: 'empty', burned: '0', amounts: [], partial: false, reason: null }
  try {
    const {
      result: [burned, a, b],
    } = await client.simulateContract({
      address: engine,
      abi: MARKET_ENGINE_ABI,
      functionName: 'withdraw',
      args: [BigInt(shares), wallet, 0n, 0n],
      account: wallet,
      blockNumber: block,
    })
    if (!burned) throw Error('empty_exit')
    return {
      status: 'simulated',
      burned: String(burned),
      amounts: [a, b].map((v, i) => ({ ...tokens[i], amount: String(v) })),
      partial: burned < BigInt(shares),
      reason: null,
    }
  } catch {
    return {
      status: 'unavailable',
      burned: null,
      amounts: [],
      partial: false,
      reason: 'withdraw_call_failed',
    }
  }
}
/** Find creation using historical code, then exhaustively scan FeesCollected in bounded ranges.
 * Any missing history makes the total unknown, never a plausible-looking partial sum. */
export async function collectedFees(
  client: PublicClient,
  engine: Address,
  block: bigint,
  tokens: { token: string; decimals: number }[],
  netOfProtocolFee = false,
  adapterYieldFee = false,
): Promise<Position['fees']> {
  try {
    let lo = 0n
    let hi = block
    const activation = activationTransactions[engine.toLowerCase()]
    if (activation) {
      const receipt = await client.getTransactionReceipt({ hash: activation })
      if (
        receipt.status !== 'success' ||
        receipt.blockNumber > block ||
        !receipt.logs.some(
          (log) =>
            log.address.toLowerCase() === engine.toLowerCase() &&
            log.topics[0] === toEventSelector('EngineActivated(address,address,address)'),
        )
      )
        throw Error('activation_not_verified')
      lo = receipt.blockNumber
      hi = lo
    }
    while (lo < hi) {
      const mid = (lo + hi) / 2n
      const code = await client.getCode({ address: engine, blockNumber: mid })
      if (code && code !== '0x') hi = mid
      else lo = mid + 1n
    }
    const total = [0n, 0n]
    for (let start = lo; start <= block; start += 50000n) {
      const range = { address: engine, fromBlock: start,
        toBlock: start + 49999n < block ? start + 49999n : block, strict: true as const }
      if (adapterYieldFee) {
        const logs = await client.getContractEvents({...range, abi: yieldEventsAbi, eventName: 'AdapterYieldCollected'})
        for (const log of logs) {
          const i = tokens.findIndex(t => t.token.toLowerCase() === log.args.token.toLowerCase())
          if (i < 0) throw Error('unknown_yield_token')
          total[i] += log.args.gross - log.args.fee
        }
      }
      if (netOfProtocolFee) {
        const logs = await client.getContractEvents({ ...range, abi: netEventsAbi, eventName: 'TradingFeesCollected' })
        for (const log of logs) {
          total[0] += log.args.gross0 - log.args.fee0
          total[1] += log.args.gross1 - log.args.fee1
        }
      } else {
        const logs = await client.getContractEvents({ ...range, abi: eventsAbi, eventName: 'FeesCollected' })
        for (const log of logs) {
          total[0] += log.args.amount0
          total[1] += log.args.amount1
        }
      }
    }
    return {
      netOfProtocolFee,
      amounts: total.map((v, i) => ({ ...tokens[i], amount: String(v) })),
      fromBlock: String(lo),
      throughBlock: String(block),
      scope: 'engine_lifetime',
      reason: null,
    }
  } catch {
    return {
      amounts: null,
      fromBlock: null,
      throughBlock: String(block),
      scope: 'engine_lifetime',
      reason: 'historical_logs_unavailable',
    }
  }
}
export function blankPosition(
  id: string,
  chainId: number,
  address: string,
  block: string,
): Position {
  return {
    id,
    chainId,
    address,
    block,
    kind: 'wallet',
    shares: '0',
    value: null,
    transferable: true,
    activity: 'wallet',
    source: 'none',
    balances: [],
    range: null,
    fees: {
      amounts: null,
      fromBlock: null,
      throughBlock: block,
      scope: 'engine_lifetime',
      reason: 'not_applicable',
    },
    appraisal: null,
    liquidity: null,
    target: null,
    exit: {
      status: 'unavailable',
      burned: null,
      amounts: [],
      partial: false,
      reason: 'journey_not_supported',
    },
    blockers: [],
    monitoring: 'unavailable',
    dossier: null,
    prepareHref: null,
  }
}
export async function readEngine(
  entry: Entry,
  wallet: Address,
  raw: PublicClient,
  head: Awaited<ReturnType<PublicClient['getBlock']>>,
  options: ReadOptions = {},
): Promise<Position> {
  const client = pin(raw, head)
  const address = entry.address as Address
  const block = head.number!
  const base = await readMarketEngineSnapshot(client, address, block, wallet)
  const position = blankPosition(entry.id, entry.chainId, address, String(block))
  position.kind = entry.kind === 'rwa' ? 'rwa' : 'market'
  position.shares = base.shares!
  position.transferable = position.kind !== 'rwa'
  const quote = await client.readContract({ address, abi: quoteAbi, functionName: 'quoteAsset' })
  const quoteToken = base.balances.find((b) => b.token.toLowerCase() === quote.toLowerCase())!
  if (base.nav !== null && BigInt(base.supply))
    position.value = {
      token: quote,
      decimals: quoteToken.decimals,
      amount: String((BigInt(base.nav) * BigInt(position.shares)) / BigInt(base.supply)),
    }
  position.balances = base.balances.map((b) => ({
    token: b.token,
    decimals: b.decimals,
    cash: b.engine,
    idle: b.idle,
    deployed: null,
  }))
  position.activity = 'idle'
  if (position.kind === 'market') {
    const ops = await readOps(entry.chainId, address, { client, fork: options.fork })
    const key = await client.readContract({ address, abi: opsAbi, functionName: 'poolKey', blockNumber: block })
    if (!/^0x0{40}$/i.test(key[4])) position.liquidFee = await readLiquidFeeState(client, key[4], block, block).catch(() => null)
    position.venueAdapters = ops.venueAdapters
    if (!ops.admitted) throw Error('engine_not_admitted')
    const deployed = amounts(
      BigInt(ops.sqrtPriceX96),
      sqrtAtTick(ops.tickLower),
      sqrtAtTick(ops.tickUpper),
      BigInt(ops.liquidity),
    )
    position.balances.forEach((b, i) => {
      b.deployed = String(deployed[i])
    })
    position.range = { lower: ops.tickLower, upper: ops.tickUpper, tick: ops.tick }
    const spot = BigInt(ops.spotQuote)
    const mark = BigInt(ops.markQuote)
    const offMark =
      mark > 0n && (spot > mark ? spot - mark : mark - spot) * 10000n > mark * BigInt(ops.bandBps)
    position.activity = ops.paused
      ? 'paused'
      : offMark
      ? 'price_stopped'
      : BigInt(ops.liquidity) > 0n
      ? ops.tick >= ops.tickLower && ops.tick < ops.tickUpper
        ? 'deployed'
        : 'out_of_range'
      : 'idle'
    position.source =
      BigInt(ops.liquidity) > 0n && ops.tick >= ops.tickLower && ops.tick < ops.tickUpper
        ? 'trading_fees'
        : 'none'
  } else {
    // Appraisal reader reuses readRwaUnit and its owned-engine verification.
    const a = await readAppraisal(entry.chainId, address, { client, fork: options.fork })
    position.appraisal = {
      fresh: a.fresh,
      ready: a.oracleReady,
      observedAt: a.observedAt,
      exitDeadline: a.observedAt + a.config[4] + a.config[8],
    }
    const [key, manager] = await Promise.all([
      client.readContract({ address, abi: opsAbi, functionName: 'poolKey' }),
      client.readContract({ address, abi: opsAbi, functionName: 'poolManager' }),
    ])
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
    const slot = keccak256(
      encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n]),
    )
    const packed = BigInt(
      await client.readContract({
        address: manager,
        abi: opsAbi,
        functionName: 'extsload',
        args: [slot],
      }),
    )
    const sqrt = packed & ((1n << 160n) - 1n)
    const tickBits = Number((packed >> 160n) & 0xffffffn)
    position.range = {
      lower: base.position.tickLower,
      upper: base.position.tickUpper,
      tick: tickBits >= 0x800000 ? tickBits - 0x1000000 : tickBits,
    }
    const deployed = amounts(
      sqrt,
      sqrtAtTick(position.range.lower),
      sqrtAtTick(position.range.upper),
      BigInt(base.position.liquidity),
    )
    position.balances.forEach((b, i) => {
      b.deployed = String(deployed[i])
    })
    const band = a.band as { permissions: { swappingEnabled: boolean } }
    const hasLiquidity = BigInt(base.position.liquidity) > 0n
    position.activity = a.paused
      ? 'paused'
      : hasLiquidity
      ? band.permissions.swappingEnabled
        ? 'deployed'
        : 'trading_disabled'
      : 'idle'
    position.source =
      hasLiquidity && band.permissions.swappingEnabled && !a.paused ? 'trading_fees' : 'none'
  }
  position.exit = await simulateExit(client, address, wallet, position.shares, block, base.balances)
  position.feePolicy = await readFeePolicy(client, address, block).catch(() => undefined)
  position.reserve = await readReserveState(client, address, block).catch(() => null)
  if (!options.skipLifetimeFees) position.fees = await collectedFees(raw, address, block, base.balances, !!position.feePolicy, !!position.feePolicy?.adapterYieldFee)
  if (position.feePolicy) position.balances.forEach((b, i) => {
    b.cash = String(BigInt(b.cash) - BigInt(position.feePolicy!.owed[i]))
  })
  position.monitoring = options.inbox ? 'available' : 'unavailable'
  position.blockers = (options.inbox ?? []).filter(
    (b) =>
      b.scope.split(':')[0] === entry.id &&
      ['open', 'acknowledged'].includes(b.state) &&
      b.blocking &&
      !/funding|task:/.test(b.key),
  )
  const asset = options.assets
    ?.filter(
      (a) =>
        a.status === 'published' &&
        a.token.chainId === entry.chainId &&
        base.balances.some(
          (b) =>
            b.token.toLowerCase() !== quote.toLowerCase() &&
            b.token.toLowerCase() === a.token.address.toLowerCase(),
        ),
    )
    .sort((a, b) => b.version - a.version)[0]
  if (asset?.typedFacts) {
    AssetVersionSchema.parse(asset)
    position.dossier = {
      assetId: asset.assetId,
      version: asset.version,
      facts: reviewFactBundle(asset.typedFacts, contextForAsset(asset)).verified,
    }
  }
  // A real prepare entry route, sharing the existing journey's prepare() function.
  position.prepareHref = `/app/agentic/journey/prepare?${new URLSearchParams({
    address: wallet,
    chainId: String(entry.chainId),
    engine: address,
  })}`
  return position
}
export async function readCapital(wallet: Address, options: ReadOptions = {}): Promise<Snapshot> {
  if (!/^0x[0-9a-f]{40}$/i.test(wallet)) throw Error('invalid_wallet')
  if (options.chainId !== undefined && agenticChains[options.chainId]?.kind !== 'testnet')
    throw Error('testnet_required')
  const entries = options.entries ?? registry
  if (options.wrappers?.some(w => agenticChains[w.chainId]?.kind !== 'testnet')) throw Error('testnet_required')
  if (entries.some((e) => agenticChains[e.chainId]?.kind !== 'testnet'))
    throw Error('testnet_required')
  const snapshot: Snapshot = {
    label: 'Testnet only',
    wallet: wallet.toLowerCase(),
    blocks: {},
    positions: [],
    unavailable: [],
    excluded: [],
  }
  let inbox = options.inbox
  if (!inbox) {
    try {
      const rows = await new OpsStore(
        process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor',
      ).entries()
      if (rows.some((r) => r.kind === 'supervisor_skill')) inbox = project(rows)
    } catch {
      /* Explicit unknown per position. */
    }
  }
  for (const chainId of [...new Set([...entries.map((e) => e.chainId), ...(options.wrappers ?? []).map(w => w.chainId), ...(options.credit ?? []).map(w => w.chainId)])].filter(
    (c) => options.chainId === undefined || c === options.chainId,
  )) {
    const selected = entries.filter((e) => e.chainId === chainId)
    const chain = agenticChains[chainId]
    const raw =
      options.clients?.[chainId] ?? rpcClient(process.env[chain.rpcEnvVar] ?? chain.rpcUrl)
    try {
      if ((await raw.getChainId()) !== (options.fork ? 31337 : chainId))
        throw Error('rpc_chain_mismatch')
      const head = await raw.getBlock()
      const client = pin(raw, head)
      snapshot.blocks[chainId] = {
        number: String(head.number),
        hash: head.hash!,
        timestamp: Number(head.timestamp),
      }
      for (const watch of (options.credit ?? []).filter(w => w.chainId === chainId && w.wallet.toLowerCase() === wallet.toLowerCase())) {
        try {
          const { readSnapshot } = await import('../credit/state')
          ;(snapshot.credit ??= []).push(await readSnapshot(client,watch,!!options.fork))
        } catch (error) { snapshot.unavailable.push({id:`credit:${watch.market}`,reason:`Credit state unavailable: ${String(error).split('\n')[0]}`}) }
      }
      const positions: Position[] = []
      for (const watch of (options.wrappers ?? []).filter(w => w.chainId === chainId)) {
        try {
          const wrapper = await readWrapperState(raw, {...watch, accounts:[...new Set([...watch.accounts, wallet])]}, head.number!)
          const shares = await client.readContract({address:watch.wrapper, abi:erc20Abi, functionName:'balanceOf', args:[wallet]})
          if (shares > 0n) positions.push({...blankPosition(`wrapper:${watch.wrapper}`, chainId, watch.wrapper, String(head.number)), kind:'wrapper', shares:String(shares), wrapper, transferable: !wrapper.accounts.find(a => a.address === wallet)?.frozen, monitoring:'available'})
        } catch (error) { snapshot.unavailable.push({id:watch.wrapper, reason:`Wrapper state unavailable: ${String(error).split('\n')[0]}`}) }
      }
      const quotes = new Map<string, Amount>()
      for (const e of selected) {
        if (e.kind === 'card_fixture') {
          snapshot.excluded.push(`${e.id}: recorded fixture, no live gateway or Earn admission`)
          continue
        }
        try {
          const position = await readEngine(e, wallet, raw, head, { ...options, inbox })
          if (BigInt(position.shares) > 0n) positions.push(position)
          const token = await client.readContract({
            address: e.address as Address,
            abi: quoteAbi,
            functionName: 'quoteAsset',
          })
          const decimals = await client.readContract({
            address: token,
            abi: erc20Abi,
            functionName: 'decimals',
          })
          const balance = await client.readContract({
            address: token,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [wallet],
          })
          quotes.set(token.toLowerCase(), { token, decimals, amount: String(balance) })
        } catch {
          snapshot.unavailable.push({ id: e.id, reason: 'verified_read_unavailable' })
        }
      }
      // Quote assets remain visible even when an engine's trust/read fails.
      const quote = chain.marketTrust?.quoteAsset
      if (quote && !quotes.has(quote.toLowerCase())) {
        try {
          quotes.set(quote.toLowerCase(), {
            token: quote,
            decimals: await client.readContract({
              address: quote,
              abi: erc20Abi,
              functionName: 'decimals',
            }),
            amount: String(
              await client.readContract({
                address: quote,
                abi: erc20Abi,
                functionName: 'balanceOf',
                args: [wallet],
              }),
            ),
          })
        } catch {
          snapshot.unavailable.push({
            id: `${chainId}:wallet`,
            reason: 'quote_balance_unavailable',
          })
        }
      }
      if ((await raw.getBlock({ blockNumber: head.number! })).hash !== head.hash)
        throw Error('snapshot_reorg')
      for (const value of quotes.values())
        if (BigInt(value.amount) > 0n)
          positions.push({
            ...blankPosition(
              `${chainId}:${value.token}`,
              chainId,
              value.token,
              String(head.number),
            ),
            value,
            monitoring: 'available',
          })
      snapshot.positions.push(...positions)
    } catch {
      delete snapshot.blocks[chainId]
      snapshot.unavailable.push({ id: String(chainId), reason: 'chain_snapshot_unavailable' })
    }
  }
  return snapshot
}
