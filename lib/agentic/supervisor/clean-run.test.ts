import { it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { registry, RegistrySchema } from './registry'
import { runOnce } from './run'
import { project } from './inbox'
import { normalize } from './adapters'
import { OpsStore } from '../ops/store'
import { servicingCacheFile } from '../servicing/service'
import { trustEnvironment } from '../appraisal/configured-read'

it('uses committed appraisal expectations without ambient trust and rejects changed registry trust', () => {
  const old = process.env.MARKET_ENGINE_QUOTE_ASSET_84532
  process.env.MARKET_ENGINE_QUOTE_ASSET_84532 = 'wrong'
  try {
    expect(trustEnvironment(registry[2].address).MARKET_ENGINE_QUOTE_ASSET_84532).toBe(registry[2].expectations!.quoteAsset)
    expect(trustEnvironment(registry[2].address,true).MARKET_ENGINE_QUOTE_ASSET_84532).toBe('wrong')
    expect(process.env.MARKET_ENGINE_QUOTE_ASSET_84532).toBe('wrong')
    expect(RegistrySchema.safeParse([{...registry[0],expectations:{...registry[0].expectations,owner:registry[0].address}}]).success).toBe(false)
  } finally { if (old === undefined) delete process.env.MARKET_ENGINE_QUOTE_ASSET_84532; else process.env.MARKET_ENGINE_QUOTE_ASSET_84532=old }
})
it('distinguishes no reserve from failed reads and escalates only the third consecutive failure', async () => {
  const root=await mkdtemp(join(tmpdir(),'t41-reserve-')),store=new OpsStore(root)
  const entry={...registry[0],skills:[{name:'ops' as const,cadenceSecs:1}]}
  const result=(status:string)=>normalize(entry,'ops',{snapshot:{reserve:null,reserveStatus:status}})
  expect(result('none').conditions[0].title).toContain('No reserve configured')
  try {
    for(let n=1;n<=3;n++) {
      await runOnce([entry],{refresh:true},{store,runner:async()=>result('failed')})
      expect(project(await store.entries()).filter(i=>i.state==='open' && i.audience==='engineer')).toHaveLength(n===3?1:0)
    }
    await runOnce([entry],{refresh:true},{store,runner:async()=>result('none')})
    expect(project(await store.entries()).filter(i=>i.state==='open' && i.audience==='engineer')).toHaveLength(0)
  } finally {await rm(root,{recursive:true,force:true})}
})
it('resets no-progress streak on persisted progress and clears an old engineering escalation',async()=>{
  const root=await mkdtemp(join(tmpdir(),'t41-progress-')),store=new OpsStore(root)
  const entry={...registry[0],skills:[{name:'servicing' as const,cadenceSecs:1}]}
  const file=servicingCacheFile(entry,root)
  try {
    for(let n=1;n<=6;n++) {
      await runOnce([entry],{refresh:true},{store,runner:async()=>{
        if(n===4 || n===5) {await mkdir(dirname(file),{recursive:true});await writeFile(file,JSON.stringify({through:String(n*2000)}))}
        throw Error('servicing_timeout')
      }})
      const active=project(await store.entries()).filter(i=>i.state==='open')
      expect(active.filter(i=>i.audience==='engineer')).toHaveLength(n===3?1:0)
      expect(active.some(i=>i.key==='servicing-report')).toBe(false)
    }
  } finally {await rm(root,{recursive:true,force:true})}
})
it('matches committed expectations to admissions and the recorded RWA runtime', async()=>{
  const {agenticChains}=await import('../chains')
  const {default:deployments}=await import('@/config/deployments.json')
  for(const entry of registry.filter(e=>e.kind==='engine')) {
    const trust=agenticChains[entry.chainId].marketTrust!
    expect(entry.expectations).toEqual({owner:trust.owner,quoteAsset:trust.quoteAsset,codeHashes:[...trust.codeHashes]})
  }
  const rwa=registry[2]
  const record=deployments.testnet['base-sepolia'].RwaOwnedPool_Engine
  expect(rwa.address).toBe(record.address)
  expect(record.note).toContain(rwa.expectations!.codeHashes[0])
  expect(rwa.expectations!.owner).toBe(agenticChains[84532].marketTrust!.owner)
  expect(rwa.expectations!.quoteAsset).toBe(agenticChains[84532].marketTrust!.quoteAsset)
})
it('states the actual appraisal exit deadline in the owner notice',()=>{
  const r=normalize(registry[2],'appraisal',{snapshot:{observedAt:1000,config:[0,0,0,0,100,0,0,0,200]},decisions:[{routing:'escalate',severity:'critical',reason:'critical_grace_expired: obtain a new signed valuation; exit valuation unavailable'}]})
  expect(r.conditions.find(c=>c.audience==='owner_signer')!.title).toContain('1970-01-01T00:21:40.000Z')
})

it('formats pool prices in the snapshot quote decimals, including six-decimal USDC',()=>{
  const r=normalize(registry[0],'ops',{snapshot:{spotQuote:'2189696162',markQuote:'2359038039',bandBps:500,quoteIndex:0,balances:[{decimals:6}]},decisions:[{routing:'escalate',reason:'pool_mark_deviation'}]})
  expect(r.conditions[0].title).toContain('Pool price 2189.696162 quote tokens')
  expect(r.conditions[0].title).toContain('approved mark 2359.038039')
})
