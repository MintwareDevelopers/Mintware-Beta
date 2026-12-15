import { it, expect, vi, afterEach } from 'vitest'
import { decodeFunctionData, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { snapshot, policy } from '../../../evals/agentic/ops/fixtures'
import { decide } from './decide'
import { calldata, executeDecision } from './execute'
import { decisionHash, decisionRecord, reasonCode, keeperViolation } from './keeper'
import { digest } from './store'
import * as state from './state'
const operator=privateKeyToAccount(`0x${'7'.repeat(64)}`)
const s={...snapshot,nav:String(70n*10n**18n),keeper:{address:operator.address,actionQuote:String(100n*10n**18n),periodQuote:String(200n*10n**18n),interval:60,slippageBps:200,reserveBps:2000,last:'0',rollingQuote:'0'}}
afterEach(()=>vi.restoreAllMocks())
it('canonical decision record binds snapshot, policy and reason into keeper calldata',()=>{
 const d=decide(s,policy)[0], hash=decisionHash(s,policy,d)
 expect(hash).toBe(`0x${digest(decisionRecord(s,policy,d))}`)
 expect(decisionHash(s,policy,{...d,evidence:Object.fromEntries(Object.entries(d.evidence).reverse())})).toBe(hash)
 expect(decisionHash(s,policy,{...d,reason:'different'})).not.toBe(hash)
 const decoded=decodeFunctionData({abi:state.abi,data:calldata(d,hash)})
 expect(decoded.functionName).toBe('keeperDeployLiquidity')
 expect(decoded.args?.slice(-2)).toEqual([reasonCode(d),hash])
})
it('bounds both slippage directions and zero-recall deployment of existing cash',()=>{
 for(const side of [false,true]) {
  const d={...decide(s,policy)[0],params:['0','0',side,String(10n**18n),String(98n*10n**16n-1n),'1','1']}
  expect(keeperViolation(s,policy,d)).toBe('keeper_slippage')
 }
 const raw=structuredClone(s);raw.balances[0].engine=String(101n*10n**18n)
 const d={...decide(s,policy)[0],params:['0','0',false,'0','0','0','1']}
 expect(keeperViolation(raw,policy,d)).toBe('keeper_action_limit')
})
it('matching local keeper uses keeper selector; other operators prepare owner calls',async()=>{
 const calls: unknown[]=[]
 const client={getChainId:async()=>31337,request:async()=> 'anvil/v1',getBlock:async()=>({hash:s.blockHash}),call:vi.fn(async(args)=>{calls.push(args);return {data:'0x'}})}
 vi.spyOn(state,'rpcClient').mockReturnValue(client as unknown as ReturnType<typeof state.rpcClient>)
 const d=decide(s,policy)[0]
 const match=await executeDecision(s,policy,d,{client:client as unknown as PublicClient,executeLocal:true,rpc:'http://127.0.0.1:8545',operator,now:s.timestamp*1000})
 // Stops before signing without a durable journal; simulation already proves identity and ABI routing.
 expect(match.error).toBe('durable_journal_and_operator_required')
 const call=calls[0] as {account:string,data:`0x${string}`}
 expect(call.account).toBe(operator.address)
 expect(decodeFunctionData({abi:state.abi,data:call.data}).functionName).toBe('keeperDeployLiquidity')
 const other=await executeDecision(s,policy,d,{client:client as unknown as PublicClient,executeLocal:true,rpc:'http://127.0.0.1:8545',operator:privateKeyToAccount(`0x${'8'.repeat(64)}`),now:s.timestamp*1000})
 expect(other.status).toBe('prepared')
 expect(decodeFunctionData({abi:state.abi,data:other.prepared!.data}).functionName).toBe('deployLiquidity')
 expect(other.decisionHash).toBe(decisionHash(s,policy,d))
})

it('T54 public preparation targets the active keeper without any signing capability', async () => {
 const client={getBlock:async()=>({hash:s.blockHash}),call:vi.fn(async()=>({data:'0x'}))}
 const result=await executeDecision(s,policy,decide(s,policy)[0],{
  client:client as unknown as PublicClient,executeLocal:false,prepareForReview:true,now:s.timestamp*1000,
 })
 expect(result.status).toBe('prepared')
 expect(result.prepared?.from).toBe(operator.address)
 expect(decodeFunctionData({abi:state.abi,data:result.prepared!.data}).functionName).toBe('keeperDeployLiquidity')
})
