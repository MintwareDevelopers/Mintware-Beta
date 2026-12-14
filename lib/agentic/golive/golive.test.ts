import { describe, it, expect } from 'vitest'
import { encodeFunctionData, encodeAbiParameters, parseAbi, type PublicClient, type Hex } from 'viem'
import { BundleSchema, ordered, safeBuilder, castLine, decodeRoundTrip, stepFor, type Bundle, type Step } from './model'
import { verifyBundle } from './verify'
import { requirements, environment, localInput } from '../../../scripts/agentic/golive-support'
const from='0x1111111111111111111111111111111111111111',to='0x2222222222222222222222222222222222222222'
const hash=`0x${'a'.repeat(64)}` as Hex,blockHash=`0x${'b'.repeat(64)}` as Hex
const abi=parseAbi(['function transferOwnership(address)'])
const data=encodeFunctionData({abi,functionName:'transferOwnership',args:[from]})
const bundle:Bundle={id:'handover',chainId:84532,from,to,data,value:'0',nonce:'2',decode:'transferOwnership(address)',source:'test',expected:'owner equals sender',checks:[{kind:'call',to,data:'0x8da5cb5b',expected:encodeAbiParameters([{type:'address'}],[from])}],expiresAt:Date.now()+900000}
function client(overrides:Record<string,unknown>={}) {
  return {getChainId:async()=>84532,getTransactionReceipt:async()=>({status:'success',from,to,blockNumber:10n,blockHash}),
    getTransaction:async()=>({chainId:84532,from,to,input:data,value:0n,nonce:2}),getBlock:async()=>({hash:blockHash}),
    call:async()=>({data:bundle.checks[0].kind==='call'?bundle.checks[0].expected:'0x'}),...overrides} as unknown as PublicClient
}
const step=(id:string,dependsOn:string[]=[]):Step=>({id,dependsOn,market:'base',title:id,status:'blocked',detail:'test',bundleIds:[],evidence:[]})
it('orders dependencies stably, refuses duplicate/missing/cyclic steps',()=>{
  expect(ordered([step('governance',['deploy']),step('appraisal'),step('deploy',['fund']),step('fund')]).map(s=>s.id)).toEqual(['fund','deploy','governance','appraisal'])
  expect(()=>ordered([step('a',['b'])])).toThrow('missing_dependency')
  expect(()=>ordered([step('a'),step('a')])).toThrow('duplicate_step')
  expect(()=>ordered([step('a',['b']),step('b',['a'])])).toThrow('dependency_cycle')
})
it('round trips encoded calldata, preserves chain/value/target, and never invents a CREATE Safe target',()=>{
  expect(decodeRoundTrip('transferOwnership(address)',data)).toContain(from)
  expect(()=>decodeRoundTrip('transferOwnership(address)',data+'00' as Hex)).toThrow('roundtrip')
  const safe=safeBuilder(bundle);expect(safe.supported).toBe(true)
  if(safe.supported){expect(safe.chainId).toBe('84532');expect(safe.transactions[0]).toMatchObject({to,data,value:'0'})}
  expect(safeBuilder({...bundle,to:null,createdAddress:to}).supported).toBe(false)
  expect(castLine(bundle)).toContain('--private-key $DEPLOYER_PRIVATE_KEY')
  expect(castLine({...bundle,to:null})).toContain('--create')
  expect(()=>BundleSchema.parse({...bundle,to:'$(bad)'})).toThrow()
  expect(()=>BundleSchema.parse({...bundle,value:'0;bad'})).toThrow()
})
describe('RPC receipt verification',()=>{
  it('accepts exact mined receipt and expected post-state',async()=>expect(await verifyBundle(bundle,hash,client())).toMatchObject({id:'handover',block:'10'}))
  it.each([
    ['wrong chain',{getChainId:async()=>1},'wrong_chain'],
    ['reverted',{getTransactionReceipt:async()=>({status:'reverted'})},'reverted'],
    ['wrong target',{getTransaction:async()=>({to:from})},'wrong_target'],
    ['wrong sender',{getTransaction:async()=>({to,from:to})},'wrong_sender'],
    ['wrong calldata',{getTransaction:async()=>({to,from,input:'0x',value:0n})},'wrong_calldata'],
    ['wrong value',{getTransaction:async()=>({to,from,input:data,value:1n})},'wrong_calldata'],
    ['wrong nonce',{getTransaction:async()=>({to,from,input:data,value:0n,nonce:3})},'wrong_nonce'],
    ['wrong post-state',{call:async()=>({data:'0x'})},'post_state_call'],
    ['reorg',{getBlock:async()=>({hash:'0x'})},'receipt_reorg'],
  ])('rejects %s',async(_label,overrides,error)=>await expect(verifyBundle(bundle,hash,client(overrides))).rejects.toThrow(error))
})
it('extracts exact existing-script amounts and refuses truncated logs',()=>{
  const log='block 12\nSeed USDC raw required 20000000\nSeed WETH raw required 12345678901234567\nRecommended execution ETH (2x base fee + 1 gwei) 0.022220'
  expect(requirements(log)).toEqual({block:'12',usdc:'20000000',weth:'12345678901234567',gas:'22220000000000000'})
  expect(()=>requirements('block 12')).toThrow('missing_requirement')
})
it('keeps child environment allowlisted and input confined to non-env worktree files',async()=>{
  expect(Object.keys(environment())).not.toContain('DEPLOYER_PRIVATE_KEY')
  expect(Object.keys(environment())).not.toContain('ANTHROPIC_API_KEY')
  expect(await localInput('package.json')).toContain('/package.json')
  await expect(localInput('/tmp')).rejects.toThrow('worktree_non_env_input_required')
})
it('maps owner asks to stable pack anchors',()=>{
  expect(stepFor('base-engine','new-market-funding')).toBe('fund-owner')
  expect(stepFor('rwa-engine','critical_grace_expired')).toBe('appraisal')
  expect(stepFor('robinhood-engine','rebalance_swap_exceeds_slippage')).toBe('robinhood-depth')
  expect(stepFor('any','roles:owner')).toBe('governance')
  expect(stepFor('card-fixture','fixture-only')).toBeUndefined()
})

it('accepts nullable Forge call names but validates the whole plan before replay',async()=>{
  const {marketBundles}=await import('../../../scripts/agentic/golive-preflight')
  const owner='0x9c646C48a302f4725450669f1218d3FDb3e933AD'
  const plan={transactions:[{contractName:null,function:'transferOwnership(address)',transaction:{from:owner,to,input:data,value:'0x0',nonce:'0x2'}}]}
  const result=await marketBundles(plan,84532,Date.now()+900000)
  expect(result[0].contractName).toBeUndefined()
  expect(result[0].nonce).toBe('2')
  await expect(marketBundles({transactions:[...plan.transactions,{transaction:{from:to}}]},84532,Date.now()+900000)).rejects.toThrow('unexpected_market_sender')
})

it('completes launched prerequisites with engine and receipt evidence, without bundles',async()=>{
  const {launchedMarketSteps, markdown}=await import('./model')
  const {registry}=await import('../supervisor/registry')
  const base=registry.find(e=>e.id==='base-engine')!
  const steps=launchedMarketSteps(base)
  expect(steps.map(s=>s.id)).toEqual(['fund-owner','wrap','new-market'])
  for(const step of steps) {
    expect(step.status).toBe('satisfied')
    expect(step.bundleIds).toEqual([])
    expect(step.detail).toContain(base.address)
    if(base.newMarket?.status==='launched') expect(step.detail).toContain(base.newMarket.deployTx)
    expect(step.evidence).toHaveLength(2)
  }
  expect(ordered(steps)).toEqual(steps)
  expect(launchedMarketSteps({...base,newMarket:{status:'pending'}})).toEqual([])
  expect(markdown({version:1,createdAt:new Date().toISOString(),mode:'public-read-only',steps,bundles:[],inbox:[],funding:null,errors:[]})).toContain('Market launched; no launch funding required.')
})
