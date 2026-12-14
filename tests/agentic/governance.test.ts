import { describe,it,expect,vi } from 'vitest'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import type { PublicClient,Address } from 'viem'
import { loadRoles,RoleMapSchema,inspectRoles,governanceRunner,safeTransaction } from '../../scripts/agentic/governance'
import { registry } from '../../lib/agentic/supervisor/registry'
import { runOnce } from '../../lib/agentic/supervisor/run'
import { project } from '../../lib/agentic/supervisor/inbox'
import { OpsStore } from '../../lib/agentic/ops/store'
const addr=(n:number)=>`0x${n.toString(16).padStart(40,'0')}` as Address
const safe=addr(1), treasury=addr(2), keeper=addr(3), guardian=addr(4)
const entry=registry.find(e=>e.id==='base-engine')!
async function setup() {
 const map=await loadRoles()
 map.identities={governanceSafe:safe,treasurySafe:treasury,operator:keeper,pauseKey:guardian,safeThreshold:2,safeOwnerCount:3}
 let pending=0n,owner=safe,threshold=2n,fail=false
 const readContract=vi.fn(async ({functionName}:{functionName:string})=>{
  if(fail) throw Error('RPC unavailable')
  const values:Record<string,unknown>={owner,keeper,guardian,policy:addr(5),feeTerms:[1000n,treasury],getOwners:[addr(6),addr(7),addr(8)],getThreshold:threshold,nonce:9n,keeperState:[Array(6).fill(0n),[BigInt(keeper),0n,0n,0n,0n,0n],[pending,0n,0n,0n,0n,0n],0n,0n]}
  return values[functionName]
 })
 const client={getBlock:async()=>({number:100n,timestamp:1000n}),getChainId:async()=>84532,getCode:async()=> '0x1234',getStorageAt:async()=> '0x00000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c762',readContract} as unknown as PublicClient
 return {map,client,readContract,setPending:(n:bigint)=>{pending=n},setOwner:(a:Address)=>{owner=a},setThreshold:(n:bigint)=>{threshold=n},setFail:()=>{fail=true}}
}
describe('T29 governance fixture evals (no provider)',()=>{
 it('validates role separation and actual per-contract timelocks',async()=>{
  const {map}=await setup();expect(map.profiles.engine.timelocks.guardian).toBe(0)
  expect(map.profiles.policy.ownership).toBe('two-step')
  expect(map.profiles.wrapper.owner).toBe('issuer');expect(map.profiles.earn.guardian).toBeNull()
  map.identities.pauseKey=keeper;expect(()=>RoleMapSchema.parse(map)).toThrow()
 })
 it('pins role/Safe reads and detects EOA drift, unknowns and threshold changes',async()=>{
  const s=await setup();expect((await inspectRoles(s.client,entry,s.map)).blocked).toBe(false)
  expect(s.readContract.mock.calls.every(([c])=>(c as {blockNumber?:bigint}).blockNumber===100n)).toBe(true)
  s.setOwner(addr(90));expect((await inspectRoles(s.client,entry,s.map)).conditions.some(c=>c.title.includes('owner drift'))).toBe(true)
  s.setOwner(safe);s.setThreshold(1n);expect((await inspectRoles(s.client,entry,s.map)).blocked).toBe(true)
  s.setFail();expect((await inspectRoles(s.client,entry,s.map)).conditions.some(c=>c.title.includes('unavailable'))).toBe(true)
 })
 it('blocks underlying agent and persists pending keeper even after ETA until confirmation',async()=>{
  const s=await setup(),root=await mkdtemp(join(tmpdir(),'t29-'))
  const store=new OpsStore(root)
  const base=vi.fn(async()=>({conditions:[],complete:true,decisions:1,automatic:1,evidence:{}}))
  try {
   s.setPending(999n) // already elapsed
   await runOnce([entry],{root},{store,runner:governanceRunner(s.map,()=>s.client,base)})
   expect(base).not.toHaveBeenCalled()
   expect(project(await store.entries()).some(i=>i.blocking && i.title.includes('Keeper change pending'))).toBe(true)
   s.setPending(0n)
   const result=await governanceRunner(s.map,()=>s.client,base)(entry,'ops',{root})
   expect(result.complete).toBe(true);expect(base).toHaveBeenCalledOnce()
  } finally {await rm(root,{recursive:true,force:true})}
 })
 it('serializes Safe CALL and nonce and refuses unsupported owners/values',async()=>{
  const s=await setup(),tx={to:entry.address as Address,data:'0x12345678' as const,value:0}
  expect(await safeTransaction(s.client,safe,tx,100n)).toEqual({safe,...tx,value:'0',operation:0,nonce:'9'})
  await expect(safeTransaction(s.client,safe,{...tx,value:1},100n)).rejects.toThrow('invalid_owner_transaction')
  s.setThreshold(1n);await expect(safeTransaction(s.client,safe,tx,100n)).rejects.toThrow('expected_2_of_3_safe')
 })
 it('projects prepared owner actions as Safe transactions',async()=>{
  const s=await setup()
  const base=vi.fn(async()=>({conditions:[{key:'owner',audience:'owner_signer' as const,recipient:'test',type:'prepared' as const,title:'allocate',evidence:[],transaction:{from:safe,to:entry.address as Address,data:'0x12345678' as const,value:0}}],complete:true,decisions:1,automatic:0,evidence:{}}))
  const result=await governanceRunner(s.map,()=>s.client,base)(entry,'ops',{root:'/tmp/t29-fixture'})
  expect(result.conditions[0].transaction).toMatchObject({safe,operation:0,nonce:'9',value:'0'})
 })
 it('guard refuses absent key and wrong confirmation without invoking broadcast mode',()=>{
  for(const env of [{DEPLOYER_PRIVATE_KEY:''},{DEPLOYER_PRIVATE_KEY:'fixture'}]) {
   expect(()=>execFileSync('bash',['-c','source scripts/agentic/governance-handover.sh; confirm_governance_broadcast'],{env:{...process.env,...env},input:'NO\n',stdio:['pipe','pipe','pipe']})).toThrow()
  }
 })
})
