import { encodeAbiParameters, encodeEventTopics, type Address, type Hash } from 'viem'
import { chainIds, agenticChains } from '../../../lib/agentic/chains'
import { fieldNames } from '../../../lib/agentic/dossier/schema'
import { AssetVersionSchema } from '../../../lib/agentic/domain'
import { engineAbi, type JourneyClient } from '../../../lib/agentic/journey/client'
import type { JourneyInput, ReadOptions } from '../../../lib/agentic/journey/eligibility'
import type { JourneyPlan } from '../../../lib/agentic/journey/prepare'
import { journeyFixtureProvider } from '../../../lib/agentic/journey/explain'
export const now=Date.parse('2026-12-10T12:00:00Z')
export const wallet='0x1111111111111111111111111111111111111111' as Address
export const other='0x2222222222222222222222222222222222222222' as Address
export const hash=`0x${'a'.repeat(64)}` as Hash
export const model=[{fieldIds:['claim'],status:'stated',plain:'Synthetic test asset; no real backing.'}]
export const provider=()=>journeyFixtureProvider(model)
export function fixture(chainId:number=chainIds.baseSepolia) {
 const engine=agenticChains[chainId].marketTrust!.engine
 const token=agenticChains[chainId].marketTrust!.quoteAsset
 const field={status:'stated',value:'Synthetic test asset; no real backing.',citations:[],reason:'verified_quote'}
 const asset=AssetVersionSchema.parse({tenantId:'00000000-0000-4000-8000-000000000001',assetId:'synthetic-journey',version:1,status:'published',instrument:'strategy_share',token:{chainId,address:token,decimals:6},facts:Object.fromEntries(['claim','backing','eligibility','redemption'].map(k=>[k,{summary:field.value,evidenceIds:['e']}])),evidence:[{evidenceId:'e',sourceId:'s',contentHash:hash,locator:'fixture:synthetic',observedAt:new Date(now-60000).toISOString(),expiresAt:new Date(now+3600000).toISOString(),visibility:'public',review:{reviewerId:'reviewer',reviewedAt:new Date(now-30000).toISOString()}}],review:{reviewerId:'reviewer',reviewedAt:new Date(now-20000).toISOString()},dossier:Object.fromEntries(fieldNames.map(k=>[k,structuredClone(field)]))})
 const input:JourneyInput={asset,chainId,engine,wallet,intent:{kind:'deposit',amount0:'100000000',amount1:'0',slippageBps:100}}
 const state={balance:1000000000n,allowance:0n,shares:1000000000n,allowlisted:true,paused:false,simulationFails:false,block:100n}
 const reads:Record<string,unknown>[]=[]
 const client={
  getChainId:async()=>chainId,getBlockNumber:async()=>state.block,getBlock:async()=>({timestamp:BigInt(now/1000)}),getCode:async()=> '0x01',
  readContract:async(args:Record<string,unknown>)=>{
   reads.push(args)
   if(args.functionName==='allowance')return args.stateOverride?BigInt(input.intent.kind==='deposit'?input.intent.amount0:'0'):state.allowance
   if(args.functionName==='balanceOf')return String(args.address).toLowerCase()===engine.toLowerCase()?state.shares:state.balance
   if(args.functionName==='permissionsAdapter')return other
   if(args.functionName==='isAllowed')return state.allowlisted
   throw Error('unexpected read')
  },
  estimateContractGas:async(args:Record<string,unknown>)=>{reads.push(args);return 510000n},
  simulateContract:async(args:Record<string,unknown>)=>{reads.push(args);if(state.simulationFails)throw Error('revert');return {result:args.functionName==='deposit'?100000000n:[100n,200n,300n]}},
 } as unknown as JourneyClient
 const market={chainId,address:engine.toLowerCase(),currency0:token,currency1:other,paused:false,observedBlockNumber:'100',engineVersion:1}
 const options:ReadOptions={client,now:()=>now,markets:async()=>[{...market,paused:state.paused}]}
 return {input,state,client,options,market,reads}
}
export function settledClient(plan:JourneyPlan,patch:Record<string,unknown>={}):JourneyClient {
 const deposit=plan.intent.kind==='deposit'
 const topics=deposit?encodeEventTopics({abi:engineAbi,eventName:'Deposited',args:{account:plan.wallet}}):encodeEventTopics({abi:engineAbi,eventName:'Withdrawn',args:{account:plan.wallet,recipient:plan.intent.kind==='withdraw'?plan.intent.recipient:wallet}})
 const values:[bigint,bigint,bigint]=deposit?[BigInt(plan.quote.amount0),BigInt(plan.quote.amount1),BigInt(plan.quote.shares)]:[BigInt(plan.quote.shares),BigInt(plan.quote.amount0),BigInt(plan.quote.amount1)]
 const tx={hash,chainId:plan.chainId,from:plan.wallet,to:plan.engine,input:plan.transactions.at(-1)!.data,value:0n,blockHash:hash,...patch}
 return {getChainId:async()=>plan.chainId,getTransaction:async()=>tx,getBlock:async()=>({timestamp:BigInt(now/1000)}),getTransactionReceipt:async()=>({transactionHash:hash,from:plan.wallet,to:plan.engine,status:'success',blockHash:hash,blockNumber:101n,logs:[{address:plan.engine,topics,data:encodeAbiParameters([{type:'uint256'},{type:'uint256'},{type:'uint256'}],values)}]})} as unknown as JourneyClient
}
