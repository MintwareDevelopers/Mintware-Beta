import { z } from 'zod/v4'
import { FieldSchema } from '../dossier/schema'
import { SourceSchema } from '../sources'
import { parseAbi, type Address, type PublicClient } from 'viem'
import type { Extraction } from '../dossier/schema'
import type { Source } from '../sources'
import type { Cited, Citation } from '../servicing/report'
import { redemptionTerms, type RedemptionTerms } from './terms'

export const redemptionAbi = parseAbi([
  'function redemptionMode() view returns (uint8)',
  'function totalPendingShares() view returns (uint256)',
  'function totalClaimableShares() view returns (uint256)',
  'function claimableReserve() view returns (uint256)',
  'function totalBacking() view returns (uint256)',
  'function underlying() view returns (address)',
  'function pendingRedeemRequest(uint256,address) view returns (uint256)',
  'function claimableRedeemRequest(uint256,address) view returns (uint256)',
  'function claimableRedeemAssets(address) view returns (uint256)',
  'function requestRedeem(uint256 shares,address controller,address owner) returns (uint256)',
  'function redeem(uint256 shares,address receiver,address owner) returns (uint256)',
  'function withdraw(uint256 assets,address receiver,address owner) returns (uint256)',
  'event RedeemRequest(address indexed controller,address indexed owner,uint256 indexed requestId,address sender,uint256 shares)',
  'event RedeemFulfilled(address indexed controller,uint256 shares,uint256 assets)',
  'event RedeemCancelled(address indexed controller,uint256 shares)',
  'event Withdraw(address indexed sender,address indexed receiver,address indexed owner,uint256 assets,uint256 shares)',
])
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(v=>v as Address)
export const RedemptionWatchSchema = z.object({
  market: address, wrapper: address, underlying: address,
  deploymentBlock: z.string().regex(/^[1-9][0-9]*$/),
  redemption: FieldSchema, sources: z.array(z.custom<Source>(v=>SourceSchema.safeParse(v).success)),
}).strict()
export type RedemptionWatch = z.infer<typeof RedemptionWatchSchema>
export type QueueSummary = Cited<{
  wrapper: Address; mode: 0 | 1; terms: RedemptionTerms
  pendingShares: string; claimableShares: string; claimableAssets: string; backing: string
  oldestPendingAgeSeconds: number | null
  ageConvention: 'oldest continuously pending controller queue; partial fulfilment does not reset age'
  fulfilments: { count: number; shares: string; assets: string }
  claims: { count: number; shares: string; assets: string }
}>
/** Entire deployment history is required for queues, while flow counts use the requested period.
 * ERC-7540 requestId=0 pools requests: no unsupported per-lot allocation is inferred.
 */
export async function readRedemption(client: PublicClient, watch: RedemptionWatch, fromBlock: bigint, throughBlock: bigint): Promise<QueueSummary> {
  watch = RedemptionWatchSchema.parse(watch)
  const terms = redemptionTerms(watch.redemption, watch.sources)
  const deployment = BigInt(watch.deploymentBlock)
  if (deployment < 1n || deployment > throughBlock || fromBlock < 0n || fromBlock > throughBlock) throw Error('invalid_redemption_window')
  const head = await client.getBlock({blockNumber:throughBlock})
  if (!head.hash) throw Error('redemption_head_unavailable')
  const priorCode = await client.getCode({address:watch.wrapper,blockNumber:deployment-1n})
  if (priorCode && priorCode !== '0x') throw Error('redemption_history_incomplete')
  const common = {address:watch.wrapper,abi:redemptionAbi,blockNumber:throughBlock}
  const [mode,underlying,pending,claimable,reserve,backing] = await Promise.all([
    client.readContract({...common,functionName:'redemptionMode'}),
    client.readContract({...common,functionName:'underlying'}),
    client.readContract({...common,functionName:'totalPendingShares'}),
    client.readContract({...common,functionName:'totalClaimableShares'}),
    client.readContract({...common,functionName:'claimableReserve'}),
    client.readContract({...common,functionName:'totalBacking'}),
  ])
  if (mode !== terms.mode || underlying.toLowerCase() !== watch.underlying.toLowerCase()) throw Error('redemption_binding_mismatch')
  const citations: Citation[] = [
    {kind:'coverage',address:watch.wrapper,fromBlock:String(deployment),throughBlock:String(throughBlock),blockHash:head.hash},
    {kind:'read',address:watch.wrapper,block:String(throughBlock),blockHash:head.hash,method:'redemptionMode, underlying, totalPendingShares, totalClaimableShares, claimableReserve, totalBacking'},
    ...terms.citations.map(c => ({kind:'document' as const,sourceHash:c.contentHash,sourceUrl:watch.sources.find(s=>s.sourceId===c.sourceId)!.url,reviewer:'not human-reviewed; exact cited field grammar',quote:c.quote,page:c.page,sourceId:c.sourceId})),
  ]
  const queues = new Map<string,{pending:bigint;shares:bigint;assets:bigint;since:number|null}>()
  const flows = {fulfilments:{count:0,shares:0n,assets:0n},claims:{count:0,shares:0n,assets:0n}}
  const seen = new Set<string>()
  for (let start = deployment; start <= throughBlock; start += 2000n) {
    const logs = await client.getContractEvents({address:watch.wrapper,abi:redemptionAbi,fromBlock:start,toBlock:start+1999n < throughBlock ? start+1999n : throughBlock,strict:true})
    logs.sort((a,b)=>a.blockNumber === b.blockNumber ? a.logIndex-b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1)
    for (const log of logs) {
      const key = `${log.blockNumber}:${log.blockHash}:${log.logIndex}`
      if (log.removed || !log.blockHash || !log.transactionHash || log.logIndex === null || log.blockNumber < start || log.blockNumber > throughBlock || seen.has(key)) throw Error('redemption_log_invalid')
      seen.add(key)
      const block = await client.getBlock({blockNumber:log.blockNumber})
      if (block.hash !== log.blockHash) throw Error('redemption_reorg')
      citations.push({kind:'event',address:watch.wrapper,block:String(log.blockNumber),blockHash:log.blockHash,txHash:log.transactionHash,logIndex:log.logIndex})
      if (mode === 0) continue
      const controller = (log.eventName === 'Withdraw' ? log.args.owner : log.args.controller).toLowerCase()
      const q = queues.get(controller) ?? {pending:0n,shares:0n,assets:0n,since:null}
      const shares = log.args.shares
      if (shares <= 0n) throw Error('redemption_log_invalid')
      if (log.eventName === 'RedeemRequest') {
        if (log.args.requestId !== 0n) throw Error('unknown_request_id')
        if (q.pending === 0n) q.since = Number(block.timestamp)
        q.pending += shares
      } else if (log.eventName === 'RedeemCancelled') q.pending -= shares
      else if (log.eventName === 'RedeemFulfilled') {
        q.pending -= shares; q.shares += shares; q.assets += log.args.assets
        if (log.blockNumber >= fromBlock) { flows.fulfilments.count++; flows.fulfilments.shares += shares; flows.fulfilments.assets += log.args.assets }
      } else {
        if (shares > q.shares || log.args.assets > q.assets) throw Error('redemption_history_incomplete')
        q.shares -= shares; q.assets -= log.args.assets
        if (q.shares === 0n) q.assets = 0n // Contract releases withdraw-rounding dust.
        if (log.blockNumber >= fromBlock) { flows.claims.count++; flows.claims.shares += shares; flows.claims.assets += log.args.assets }
      }
      if (q.pending < 0n || q.shares < 0n || q.assets < 0n) throw Error('redemption_history_incomplete')
      if (q.pending === 0n) q.since = null
      queues.set(controller,q)
    }
  }
  const all = [...queues.values()]
  if (all.reduce((n,q)=>n+q.pending,0n) !== pending || all.reduce((n,q)=>n+q.shares,0n) !== claimable || all.reduce((n,q)=>n+q.assets,0n) !== reserve) throw Error('redemption_reconciliation_failed')
  if ((await client.getBlock({blockNumber:throughBlock})).hash !== head.hash) throw Error('redemption_reorg')
  const ages = all.filter(q=>q.since !== null).map(q=>Number(head.timestamp)-q.since!)
  if (ages.some(n=>!Number.isSafeInteger(n) || n<0)) throw Error('redemption_timestamp_invalid')
  const flow = (f:typeof flows.claims)=>({count:f.count,shares:String(f.shares),assets:String(f.assets)})
  return {value:{wrapper:watch.wrapper,mode,terms,pendingShares:String(pending),claimableShares:String(claimable),claimableAssets:String(reserve),backing:String(backing),oldestPendingAgeSeconds:ages.length ? Math.max(...ages) : null,ageConvention:'oldest continuously pending controller queue; partial fulfilment does not reset age',fulfilments:flow(flows.fulfilments),claims:flow(flows.claims)},citations}
}
