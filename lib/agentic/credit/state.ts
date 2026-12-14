import { z } from 'zod'
import { parseAbi, zeroAddress, type PublicClient, type Address } from 'viem'
import { abi, oracleAbi, factoryAbi, marketTuple, paramsTuple, MORPHO, IRM, FACTORY, marketId, accruedDebt, verifyProtocol } from './protocol'
const uint = z.string().regex(/^(0|[1-9][0-9]*)$/).refine(v => BigInt(v) < 2n**256n)
const address = z.string().regex(/^0x[0-9a-f]{40}$/i).transform(v => v.toLowerCase() as Address)
export const WatchSchema = z.object({chainId:z.literal(84532), market:z.string().regex(/^0x[0-9a-f]{64}$/i), wallet:address,
  // Zero-feed oracle allowed only for an explicitly labelled local fixture.
  localFixture:z.boolean().default(false), maxAgeSecs:z.number().int().min(1).max(172800).default(90000),
  sequencer:address.optional(), graceSecs:z.number().int().min(0).default(3600),
}).strict()
export type Watch = z.input<typeof WatchSchema>
export const SnapshotSchema = z.object({watch:WatchSchema, local:z.boolean(), observedAtMs:z.number().int().positive(), block:uint, blockHash:z.string(), timestamp:z.number().int().positive(),
  params:z.object({loanToken:address,collateralToken:address,oracle:address,irm:address,lltv:uint}).strict(),
  collateral:uint, borrowShares:uint, debt:uint, price:uint, backingBps:uint.nullable(), errors:z.array(z.string()),
}).strict()
export type Snapshot = z.infer<typeof SnapshotSchema>
const feedAbi = parseAbi(['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)'])
export async function readSnapshot(client:PublicClient, input:Watch, local=false):Promise<Snapshot> {
  const watch = WatchSchema.parse(input)
  if (await client.getChainId() !== (local ? 31337 : watch.chainId)) throw Error('credit_chain_mismatch')
  if (watch.localFixture && !local) throw Error('fixture_requires_local_fork')
  if (local && !String(await client.request({method:'web3_clientVersion'})).toLowerCase().includes('anvil')) throw Error('local_anvil_required')
  const head = await client.getBlock(), blockNumber = head.number!
  await verifyProtocol(client,84532,blockNumber)
  const p = await client.readContract({address:MORPHO,abi,functionName:'idToMarketParams',args:[watch.market as `0x${string}`],blockNumber})
  if (marketId(p).toLowerCase() !== watch.market.toLowerCase() || p.irm.toLowerCase() !== IRM.toLowerCase()) throw Error('invalid_market')
  if (!await client.readContract({address:FACTORY,abi:factoryAbi,functionName:'isMorphoChainlinkOracleV2',args:[p.oracle],blockNumber})) throw Error('unverified_oracle')
  const [position, market] = await Promise.all([
    client.readContract({address:MORPHO,abi,functionName:'position',args:[watch.market as `0x${string}`,watch.wallet],blockNumber}),
    client.readContract({address:MORPHO,abi,functionName:'market',args:[watch.market as `0x${string}`],blockNumber}),
  ])
  if (!market[4] || market[4] > head.timestamp) throw Error('invalid_market_timestamp')
  const rate = await client.readContract({address:p.irm,abi:parseAbi([`function borrowRateView(${paramsTuple},${marketTuple}) view returns (uint256)`]),functionName:'borrowRateView',
    args:[p,{totalSupplyAssets:market[0],totalSupplyShares:market[1],totalBorrowAssets:market[2],totalBorrowShares:market[3],lastUpdate:market[4],fee:market[5]}],blockNumber})
  const errors:string[] = []
  let price = 0n, backing:bigint|null = null
  try { price = await client.readContract({address:p.oracle,abi:oracleAbi,functionName:'price',blockNumber}); if (!price) errors.push('invalid_oracle') } catch { errors.push('oracle_unavailable') }
  const readOracle = (functionName:'BASE_VAULT'|'QUOTE_VAULT'|'BASE_FEED_1'|'BASE_FEED_2'|'QUOTE_FEED_1'|'QUOTE_FEED_2') => client.readContract({address:p.oracle,abi:oracleAbi,functionName,blockNumber})
  const [base,quote,...feeds] = await Promise.all(['BASE_VAULT','QUOTE_VAULT','BASE_FEED_1','BASE_FEED_2','QUOTE_FEED_1','QUOTE_FEED_2'].map(f => readOracle(f as Parameters<typeof readOracle>[0])))
  if (quote !== zeroAddress) throw Error('quote_vault_not_supported')
  if (base !== zeroAddress) {
    if (base.toLowerCase() !== p.collateralToken.toLowerCase()) throw Error('wrapper_binding')
    try { backing = await client.readContract({address:base,abi:parseAbi(['function backingRatio() view returns (uint256)']),functionName:'backingRatio',blockNumber}) } catch { errors.push('backing_unavailable') }
  }
  if (!watch.localFixture && (feeds[0] === zeroAddress || feeds[2] === zeroAddress)) errors.push('missing_price_feed')
  for (const feed of new Set(feeds.filter(f => f !== zeroAddress))) {
    try {
      const [round,answer,,updated,answered] = await client.readContract({address:feed,abi:feedAbi,functionName:'latestRoundData',blockNumber})
      if (answer <= 0n || !updated || updated > head.timestamp || answered < round || head.timestamp-updated > BigInt(watch.maxAgeSecs)) errors.push(`stale_oracle:${feed}`)
    } catch { errors.push(`oracle_unavailable:${feed}`) }
  }
  if (!watch.sequencer && !watch.localFixture) errors.push('sequencer_unavailable')
  if (watch.sequencer) {
    try {
      const [,answer,started,updated] = await client.readContract({address:watch.sequencer,abi:feedAbi,functionName:'latestRoundData',blockNumber})
      if (answer !== 0n || !started || !updated || started > head.timestamp || updated > head.timestamp || head.timestamp-started <= BigInt(watch.graceSecs)) errors.push('sequencer_down_or_grace')
    } catch { errors.push('sequencer_unavailable') }
  }
  return SnapshotSchema.parse({watch,local,observedAtMs:Date.now(),block:String(blockNumber),blockHash:head.hash,timestamp:Number(head.timestamp),params:{...p,lltv:String(p.lltv)},
    collateral:String(position[2]),borrowShares:String(position[1]),debt:String(accruedDebt(position[1],market[2],market[3],rate,head.timestamp-market[4])),price:String(price),backingBps:backing===null?null:String(backing),errors})
}
