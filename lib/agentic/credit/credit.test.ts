import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeFunctionData, type PublicClient } from 'viem'
import { fixture, scenarios } from '@/evals/agentic/credit/fixtures'
import { decide, health, prepare } from './decide'
import { accruedDebt, abi, SCALE, WAD } from './protocol'
import { cycle } from './cycle'
import { creditResult } from './supervisor'
import { OpsStore } from '../ops/store'
import { registry } from '../supervisor/registry'
import { reconcile, project } from '../supervisor/inbox'
import { capitalFacts } from '../capital/facts'
import { assertLocalForkRpc } from '../chains'
for(const scenario of scenarios) it(scenario.name,()=>{
 const d=decide({...fixture(),...scenario.patch})
 expect(d.routing).toBe(scenario.routing);expect(d.reasons).toContain(scenario.reason)
})
for(const rpc of ['https://base-rpc.publicnode.com','https://base-sepolia-rpc.publicnode.com','http://localhost:8545','http://127.0.0.1.evil.test:8545']) it(`public sends refused: ${rpc}`,()=>{expect(()=>assertLocalForkRpc(rpc)).toThrow()})
it('unsigned repay and collateral alternatives use exact Morpho calldata and local chain',()=>{
 const s={...fixture(),debt:'700000000'}
 for(const k of ['repay','add_collateral'] as const){
  const tx=prepare(s,k), decoded=decodeFunctionData({abi,data:tx.data})
  expect(tx.chainId).toBe(31337);expect(tx.from).toBe(s.watch.wallet);expect(tx.value).toBe('0')
  expect(decoded.functionName).toBe(k==='repay'?'repay':'supplyCollateral')
  expect(tx.amount).toBe(k==='repay'?'200000000':'400000000')
  expect(decoded.args?.[1]).toBe(BigInt(tx.amount))
  expect(tx.approval.to).toBe(k==='repay'?s.params.loanToken:s.params.collateralToken)
 }
})
it('no prepared recovery from stale reads, unhealthy backing, healthy state or expired snapshot',()=>{
 for(const patch of [{errors:['stale_oracle']},{backingBps:'9999'},{debt:'500000000'}]) expect(()=>prepare({...fixture(),debt:'700000000',...patch},'repay')).toThrow()
 const s={...fixture(),debt:'700000000'}
 expect(()=>prepare(s,'repay',s.observedAtMs+60001)).toThrow('snapshot_expired')
})
it('debt accrual includes virtual shares, rounding up and interest',()=>{
 expect(accruedDebt(1000000n,100n,1000000n,0n,0n)).toBe(51n)
 expect(accruedDebt(1000000n,100n,1000000n,10n**15n,1000n)).toBe(134n)
})
it('liquidation boundary matches Morpho integer order',()=>{
 const s={...fixture(),collateral:'3',debt:'2',price:String(SCALE)}
 const p=BigInt(health(s).liquidationPrice!)
 expect((3n*p/SCALE)*BigInt(s.params.lltv)/WAD).toBeGreaterThanOrEqual(2n)
 expect((3n*(p-1n)/SCALE)*BigInt(s.params.lltv)/WAD).toBeLessThan(2n)
})
it('strict validation and invalid policy fail closed',()=>{
 expect(decide({...fixture(),debt:'-1'}).routing).toBe('escalate')
 expect(decide(fixture(),{version:'credit-v1',warnBps:4000,targetBps:5000}).routing).toBe('escalate')
 expect(decide({...fixture(),params:{...fixture().params,lltv:'500000000000000000'}}).routing).toBe('escalate')
})
it('supervisor routes to user signer and org admin, expires packages and clears recovered warnings',async()=>{
 const root=await mkdtemp(join(tmpdir(),'t30-eval-'))
 try{
  const store=new OpsStore(root),s={...fixture(),debt:'700000000'},entry=registry[0]
  const raw=await cycle({client:{} as PublicClient,watch:s.watch,store},s)
  const result=creditResult(entry,raw)
  expect(result.conditions.filter(c=>c.audience==='owner_signer').every(c=>c.recipient===s.watch.wallet)).toBe(true)
  await reconcile(store,`${entry.id}:credit`,result.conditions,Date.now(),result.complete)
  expect(project(await store.entries()).filter(i=>i.type==='escalation').map(i=>i.audience).sort()).toEqual(['org_admin','owner_signer'])
  expect(project(await store.entries(),Date.now()+400000).filter(i=>i.type==='prepared').every(i=>i.state==='expired')).toBe(true)
  await reconcile(store,`${entry.id}:credit`,[],Date.now()+1,false)
  expect(project(await store.entries()).some(i=>i.type==='escalation'&&i.blocking)).toBe(true)
  await reconcile(store,`${entry.id}:credit`,[],Date.now()+2,true)
  expect(project(await store.entries()).every(i=>!i.blocking)).toBe(true)
 }finally{await rm(root,{recursive:true,force:true})}
})
it('capital view discloses debt, health and liquidation units',()=>{
 const facts=capitalFacts({label:'Testnet only',wallet:fixture().watch.wallet,blocks:{},positions:[],unavailable:[],excluded:[],credit:[fixture()]})
 expect(facts.some(f=>f.text.includes('Borrowed 500000000')&&f.text.includes('Health')&&f.text.includes('Liquidation at price')&&f.text.includes('1e36'))).toBe(true)
})

it('fork time travel does not expire a freshly observed unsigned package',()=>{
 const s={...fixture(),debt:'700000000',timestamp:Math.floor(Date.now()/1000)+172800}
 expect(prepare(s,'repay').chainId).toBe(31337)
})
