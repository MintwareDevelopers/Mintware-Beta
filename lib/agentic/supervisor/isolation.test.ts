import { it, expect } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpsStore } from '../ops/store'
import { registry, EntrySchema, type Entry } from './registry'
import { runOnce } from './run'
import { servicingProcess } from './servicing-worker'
import { project } from './inbox'
import type { Result } from './adapters'
const result: Result = {conditions:[],decisions:1,automatic:1,complete:true,evidence:{},actionsTaken:1}
const entries: Entry[] = [
  {...registry[0],skills:[{name:'servicing',cadenceSecs:604800},{name:'ops',cadenceSecs:1},{name:'credit',cadenceSecs:1}]},
  registry[3],
]
it.each(['hang','fail','late'] as const)('%s servicing cannot change urgent results, execution times or weekly cadence',async mode => {
  const root = await mkdtemp(join(tmpdir(),'servicing-isolation-'))
  try {
    const run = async (name: string, broken: boolean) => {
      const store = new OpsStore(join(root,name))
      let time = 1000
      let late: ((r: Result) => void)|undefined
      const calls:string[] = []
      const runner = async (_:Entry, skill:string) => {
        calls.push(skill)
        if (skill !== 'servicing') {time+=10;return result}
        // All urgent actions and journals must already be complete.
        expect((await store.entries()).filter(e=>e.kind==='supervisor_skill').map(e=>e.skill)).toEqual(['ops','credit','cardops'])
        if (!broken) return result
        if (mode === 'fail') throw Error('fixture_failure')
        return new Promise<Result>(resolve=>{late=resolve})
      }
      const output = await runOnce(entries,{}, {store,runner,now:()=>time,servicingBudgetMs:30})
      const records = (await store.entries()).filter(e=>e.kind==='supervisor_skill')
      const prior = await store.entries()
      if (mode === 'late') {late?.(result);await new Promise(r=>setTimeout(r,10));expect(await store.entries()).toEqual(prior)}
      expect(calls).toEqual(['ops','credit','cardops','servicing'])
      const repeat = await runOnce(entries,{}, {store,runner,now:()=>time+100,servicingBudgetMs:30})
      expect(repeat.runs.every(r=>r.status==='not_due')).toBe(true)
      return {output,records,store}
    }
    const good=await run('good',false), bad=await run('bad',true)
    const urgent = (rows:Record<string,unknown>[]) => rows.filter(e=>e.skill!=='servicing').map(({runId,...r})=>r)
    expect(urgent(bad.records)).toEqual(urgent(good.records))
    expect(bad.output.runs.slice(0,3)).toEqual(good.output.runs.slice(0,3))
    expect(bad.records.at(-1)).toMatchObject({skill:'servicing',status:mode==='fail'?'error':'progress',decisions:0,error:mode==='fail'?'Error: fixture_failure':'Error: servicing_timeout'})
    expect(project(await bad.store.entries()).filter(i=>i.type==='escalation').map(i=>i.key)).toEqual([]) // One failed background pass is a notice; timeouts escalate after three no-progress attempts.
  } finally {await rm(root,{recursive:true,force:true})}
})
it('escalates a background scan only on the second failure in a row, and other skills at once',async()=>{
  const root=await mkdtemp(join(tmpdir(),'servicing-hiccup-')), store=new OpsStore(root)
  const scan:Entry[]=[{...registry[0],skills:[{name:'servicing',cadenceSecs:604800}]}]
  const open=async()=>project(await store.entries()).filter(i=>i.state==='open'&&i.type==='escalation').map(i=>i.key)
  const pass=(time:number,broken:boolean,on=scan)=>runOnce(on,{refresh:true},{store,now:()=>time,runner:async()=>{if(broken)throw Error('hiccup');return result}})
  try {
    await pass(1000,true); expect(await open()).toEqual([])
    await pass(2000,false); await pass(3000,true); expect(await open()).toEqual([])
    await pass(4000,true); expect(await open()).toEqual(['skill-error:servicing'])
    await pass(5000,false); expect(await open()).toEqual([])
    await pass(6000,true,[{...registry[0],skills:[{name:'ops',cadenceSecs:1}]}]); expect(await open()).toEqual(['skill-error:ops'])
  } finally {await rm(root,{recursive:true,force:true})}
})
it('an active servicing lock does not lock out the next urgent pass',async()=>{
  const root=await mkdtemp(join(tmpdir(),'servicing-lock-')), store=new OpsStore(root)
  const release=await store.lock(`servicing:${entries[0].id}`)
  try {
    const calls:string[]=[]
    await runOnce(entries,{}, {store,runner:async(_,skill)=>{calls.push(skill);return result}})
    expect(calls).toEqual(['ops','credit','cardops'])
  } finally {await release();await rm(root,{recursive:true,force:true})}
})
it('kills a stuck worker process before returning, even if it ignores SIGTERM',async()=>{
  const root=await mkdtemp(join(tmpdir(),'servicing-process-')), file=join(root,'pid')
  try {
    const code=`require('node:fs').writeFileSync(${JSON.stringify(file)},String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},100)`
    await expect(servicingProcess(['-e',code],500)).rejects.toThrow('servicing_timeout')
    const pid=Number(await readFile(file,'utf8'))
    expect(()=>process.kill(pid,0)).toThrow()
  } finally {await rm(root,{recursive:true,force:true})}
})
it.each(['error', 'timeout', 'incomplete'] as const)('retries %s backfills after ten minutes, then resumes weekly cadence',async mode=>{
  const root=await mkdtemp(join(tmpdir(),'servicing-retry-')),store=new OpsStore(root)
  const weekly:Entry[]=[{...registry[0],skills:[{name:'servicing',cadenceSecs:604800}]}]
  try {
    await runOnce(weekly,{}, {store,runner:async()=>{if(mode==='incomplete') return {...result,complete:false};throw Error(mode==='timeout'?'servicing_timeout':'scan failed')},now:()=>1000})
    let calls=0
    const runner=async()=>{calls++;return result}
    await runOnce(weekly,{}, {store,runner,now:()=>600999})
    expect(calls).toBe(0)
    await runOnce(weekly,{}, {store,runner,now:()=>601000})
    expect(calls).toBe(1)
    await runOnce(weekly,{}, {store,runner,now:()=>1201000})
    expect(calls).toBe(1)
    await runOnce(weekly,{}, {store,runner,now:()=>601000+604800000})
    expect(calls).toBe(2)
  } finally {await rm(root,{recursive:true,force:true})}
})
it('records the worker failure cause instead of losing it behind the launch command',async()=>{
  await expect(servicingProcess(['-e','throw Error("fixture_worker_failure")'],1000)).rejects.toThrow('servicing_worker_failed: Error: fixture_worker_failure')
})
it('honors per-engine retry settings across restarts without changing other skill cadences',async()=>{
  const root=await mkdtemp(join(tmpdir(),'servicing-cadences-'))
  const configured:Entry[]=[
    {...registry[0],skills:[{name:'servicing',cadenceSecs:604800,retryCadenceSecs:120},{name:'ops',cadenceSecs:900}]},
    {...registry[1],skills:[{name:'servicing',cadenceSecs:604800,retryCadenceSecs:300}]},
  ]
  const calls:string[]=[]
  const runner:import('./adapters').Runner=async(entry,skill)=>{calls.push(`${entry.id}:${skill}`);return {...result,complete:skill!=='servicing'}}
  const pass=(time:number)=>runOnce(configured,{}, {store:new OpsStore(root),runner,now:()=>time})
  try {
    await pass(1000);calls.length=0
    await pass(120999);expect(calls).toEqual([])
    await pass(121000);expect(calls).toEqual(['base-engine:servicing']);calls.length=0
    await pass(301000);expect(calls).toEqual(['base-engine:servicing','robinhood-engine:servicing']);calls.length=0
    await pass(901000);expect(calls).toContain('base-engine:ops')
  } finally {await rm(root,{recursive:true,force:true})}
})
it.each([0,-1,1.5,604801])('rejects invalid retry cadence %s', retryCadenceSecs=>{
  expect(()=>EntrySchema.parse({...registry[0],skills:[{name:'servicing',cadenceSecs:604800,retryCadenceSecs}]})).toThrow()
})
