import { z } from 'zod'
import { keccak256, parseAbi, parseAbiItem, type PublicClient, type Address } from 'viem'
import deployments from '@/config/deployments.json'
import config from '@/config/agentic/wrapped-market.json'
import { readRwaUnit } from '@/lib/rwa/read'
import { computePoolId } from '@/lib/gateway/registry'
import { AppraiserSchema } from './appraisal/policy'
import type { MarketAdmission } from './admissions'

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(s => !/^0x0{40}$/.test(s)).transform(s => s as Address)
const hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/).refine(s => !/^0x0{64}$/.test(s)).transform(s => s as `0x${string}`)
export const WrappedMarketRecord = z.object({
  address, wrapper:address, hook:address, permissionsAdapter:address, factory:address,
  lifecycleModule:address, idle0:address, idle1:address,
  chainId:z.literal(84532), status:z.literal('testnet'), label:z.literal('wX TEST / USDC (testnet)'),
  owner:z.literal('0x9c646C48a302f4725450669f1218d3FDb3e933AD'),
  quoteAsset:z.literal('0x036CbD53842c5426634e7929541eC2318f3dCF7e'),
  poolId:hash, runtimeCodeHash:hash, hookCodeHash:hash, deployTx:hash,
  deployBlock:z.number().int().positive().safe(), admittedBy:z.string().min(1), admittedAt:z.string().datetime(),
})
export function wrappedMarketRecord(raw:unknown = deployments.testnet['base-sepolia'].MintwareWrappedMarket, wrapper = deployments.testnet['base-sepolia'].MintwareTestRwaWrapper) {
  if ((raw as {status?:string})?.status === 'pending-broadcast') return null
  const d = WrappedMarketRecord.parse(raw)
  if (wrapper.status !== 'testnet' || String(wrapper.address).toLowerCase() !== d.wrapper.toLowerCase()) throw Error('wrapped_market_T57_binding')
  return d
}
export const wrappedMarket = wrappedMarketRecord()
/** Dedicated owned-pool admission; hookless ops must never inherit this engine. */
export const wrappedMarketAdmissions: readonly MarketAdmission[] = wrappedMarket ? [{
  ...config.admission,kind:'owned_pool',engine:wrappedMarket.address,
  admittedBy:wrappedMarket.admittedBy,admittedAt:wrappedMarket.admittedAt,
}] : []
export const wrappedMarketOperations = wrappedMarket ? [{
  ...config.operation,address:wrappedMarket.address,hook:wrappedMarket.hook,
  expectations:{owner:wrappedMarket.owner,quoteAsset:wrappedMarket.quoteAsset,codeHashes:[wrappedMarket.runtimeCodeHash]},
}] : []
const abi = parseAbi(['function poolKey() view returns (address,address,uint24,int24,address)',
  'function token0() view returns (address)','function token1() view returns (address)'])
/** Read-only daily/agent evidence, pinned to one block and the explicitly reviewed owned engine. */
export async function runWrappedMarketDaily(client:PublicClient, options: {journey?:boolean} = {}) {
  const d = wrappedMarket
  if (!d) return {status:'pending-broadcast' as const,reports:[]}
  if (await client.getChainId() !== 84532) throw Error('wrapped_market_chain_mismatch')
  const head = await client.getBlock()
  for (const [address,expected] of [[d.address,d.runtimeCodeHash],[d.hook,d.hookCodeHash]] as const) {
    const code = await client.getCode({address,blockNumber:head.number})
    if (!code || keccak256(code).toLowerCase() !== expected.toLowerCase()) throw Error('wrapped_market_code_mismatch')
  }
  const read = (functionName:'poolKey'|'token0'|'token1') => client.readContract({address:d.address,abi,functionName,blockNumber:head.number})
  const [key,t0,t1] = await Promise.all([read('poolKey'),read('token0'),read('token1')])
  if (!Array.isArray(key)) throw Error('wrapped_market_pool_missing')
  if (computePoolId({currency0:key[0],currency1:key[1],fee:key[2],tickSpacing:key[3],hooks:key[4]}).toLowerCase() !== d.poolId.toLowerCase() ||
    ![t0,t1].some(t => String(t).toLowerCase() === d.wrapper.toLowerCase())) throw Error('wrapped_market_binding_changed')
  const live = await readRwaUnit({...client,getBlock:async () => head},d.address,undefined,{
    expectedQuote:d.quoteAsset,expectedOwner:d.owner,allowedCodeHashes:[],allowedOwnedCodeHashes:[d.runtimeCodeHash],
  })
  if (live.hook.address.toLowerCase() !== d.hook.toLowerCase() || live.hook.adapter.toLowerCase() !== d.permissionsAdapter.toLowerCase()) throw Error('wrapped_market_hook_changed')
  // Bound the daily scan to the most recent 43,200 Base blocks (~24h), in RPC-sized chunks.
  const deposits: {transactionHash:string;account:string;shares:string}[] = []
  const withdrawals: {transactionHash:string;account:string;shares:string}[] = []
  const fromBlock = BigInt(d.deployBlock) > head.number-43200n ? BigInt(d.deployBlock) : head.number-43200n
  for (let from = fromBlock; options.journey !== false && from <= head.number; from += 2000n) {
    const toBlock = from+1999n < head.number ? from+1999n : head.number
    const common = {address:d.address,fromBlock:from,toBlock,strict:true as const}
    const incoming = await client.getLogs({...common,event:parseAbiItem('event Deposited(address indexed account,uint256 amount0,uint256 amount1,uint256 shares)')})
    const outgoing = await client.getLogs({...common,event:parseAbiItem('event Withdrawn(address indexed account,address indexed recipient,uint256 sharesBurned,uint256 amount0,uint256 amount1)')})
    deposits.push(...incoming.map(e => ({transactionHash:e.transactionHash,account:e.args.account,shares:String(e.args.shares)})))
    withdrawals.push(...outgoing.map(e => ({transactionHash:e.transactionHash,account:e.args.account,shares:String(e.args.sharesBurned)})))
  }
  if ((await client.getBlock({blockNumber:head.number})).hash !== head.hash) throw Error('wrapped_market_reorg')
  const alerts = []
  if (!live.engine.activated) alerts.push('engine_inactive')
  if (live.engine.nav === null) alerts.push('nav_unavailable')
  if (!live.hook.fresh) alerts.push('appraisal_stale')
  else if (live.hook.observedAt+live.hook.maxAgeSecs-Number(head.timestamp) <= config.appraisal.warnWindowSecs) alerts.push('appraisal_due')
  if (!live.hook.inSpec) alerts.push('pool_out_of_band')
  if (!live.hook.permissions.engineLiquidity || !live.hook.permissions.engineWrapper) alerts.push('engine_permission_removed')
  if (live.hook.paused) alerts.push('trading_paused')
  if (!z.array(AppraiserSchema).parse(config.appraisal.appraisers).length) alerts.push('trusted_appraiser_registration_required')
  return {status:'observed' as const,reports:[{label:d.label,engine:d.address,block:String(head.number),alerts,live,journey:{fromBlock:String(fromBlock),deposits,withdrawals}}]}
}
