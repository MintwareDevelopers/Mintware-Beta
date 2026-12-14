import { it, expect } from 'vitest'
import { venueDecisions, venueProblems, readVenueState, type VenueState } from './venues'
import { snapshot, policy } from '@/evals/agentic/ops/fixtures'
import { decide } from './decide'
import { executeDecision } from './execute'
import { normalize } from '../supervisor/adapters'
import { registry } from '../supervisor/registry'
import type { PublicClient } from 'viem'
const addr=(n:string)=>`0x${n.repeat(40)}`
export const venueFixture = (): VenueState => ({address:addr('1'),asset:addr('2'),owner:snapshot.owner,keeper:addr('3'),
  buffer:'20',totalAssets:'100',maxLentBps:9000,minBufferBps:1000,minBufferAssets:'0',maxVenueWeightBps:5000,
  venues:[{address:addr('4'),weightBps:4000,cap:'100',principal:'40',reported:'40',available:'40',trusted:true,ceiling:'48',source:'unverified'},
  {address:addr('5'),weightBps:4000,cap:'100',principal:'40',reported:'40',available:'40',trusted:true,ceiling:'48',source:'erc4626'}]})
it('proposes policy targets, rejects excess limits, and preserves the buffer',()=>{
  const s=venueFixture(), p={...policy,venueTargets:{[s.address]:{[s.venues[0].address]:4500,[s.venues[1].address]:4500}}}
  expect(venueDecisions([s],p)[0]).toMatchObject({action:'rebalance_venues',params:[s.address,'4500','4500'],evidence:{bufferRequired:'10'}})
  p.venueTargets[s.address][s.venues[0].address]=6000
  expect(venueDecisions([s],p)[0].reason).toBe('venue_policy_exceeds_caps')
  expect(venueDecisions([s],policy)).toEqual([])
})
it('escalates compromised and illiquid venues into the supervisor inbox',()=>{
  const s=venueFixture();s.venues[0].trusted=false;s.venues[0].available='0';s.venues[1].reported='999'
  expect(venueProblems(s)).toHaveLength(4)
  const result=normalize(registry[0],'ops',{snapshot:{venueAdapters:[s]}})
  expect(result.conditions).toHaveLength(4)
  expect(result.conditions.every(c=>c.type==='escalation')).toBe(true)
  expect(venueDecisions([s],policy).every(d=>d.routing==='escalate')).toBe(true)
})
it('rejects execution outside the local fork and altered targets',async()=>{
  const s=venueFixture(), p={...policy,venueTargets:{[s.address]:{[s.venues[0].address]:4500,[s.venues[1].address]:4500}}}
  const state={...snapshot,venueAdapters:[s]};const d=decide(state,p)[0]
  expect(d.action).toBe('rebalance_venues')
  await expect(executeDecision(state,p,d,{client:{} as PublicClient,executeLocal:true,rpc:'https://base-sepolia-rpc.publicnode.com'})).rejects.toThrow()
  await expect(executeDecision(state,p,{...d,params:[s.address,'10000','0']},{client:{} as PublicClient,executeLocal:false})).rejects.toThrow('decision_not_authorized')
})
it('pins recognized router reads and does not silently treat unavailable NAV as idle',async()=>{
  const reads:bigint[]=[]
  const client={readContract:async (a:{functionName:string;blockNumber:bigint})=>{reads.push(a.blockNumber);if(a.functionName==='MAX_VENUES')return 8n;throw Error('unavailable')}} as unknown as PublicClient
  await expect(readVenueState(client,addr('1') as `0x${string}`,snapshot.engine as `0x${string}`,42n)).rejects.toThrow()
  expect(reads.every(b=>b===42n)).toBe(true)
})

it('does not call an Aave one-wei index-rounding difference illiquidity',()=>{
  const s=venueFixture();s.venues[0].reported='39';s.venues[0].available='39'
  expect(venueProblems(s)).toEqual([])
  const reason='venue_illiquid:'+s.venues[1].address
  s.venues[1].available='0'
  expect(normalize(registry[0],'ops',{snapshot:{venueAdapters:[s]},decisions:[{routing:'escalate',reason}]}).conditions).toHaveLength(1)
})

it('simulates a venue decision read-only without asking for a signing account',async()=>{
  const s=venueFixture(), p={...policy,venueTargets:{[s.address]:{[s.venues[0].address]:4500,[s.venues[1].address]:4500}}}
  const state={...snapshot,venueAdapters:[s]}, d=decide(state,p)[0]
  const client={getBlock:async()=>({hash:state.blockHash}),call:async(a:{to:string;account:string})=>{
    expect(a.to).toBe(s.address);expect(a.account).toBe(s.keeper);return {data:'0x'}
  }} as unknown as PublicClient
  expect(await executeDecision(state,p,d,{client,executeLocal:false})).toMatchObject({status:'reported',simulation:{ok:true}})
})
