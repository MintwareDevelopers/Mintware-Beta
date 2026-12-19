import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createAgenticServer } from '../mcp/server'
import { OpsStore } from '../ops/store'
import { project } from '../supervisor/inbox'
import { runOnce } from '../supervisor/run'
import { registry } from '../supervisor/registry'
import { copyAllowed } from '../capital/copy'
import { fixture, cases, entry, event, readCitation } from '@/evals/agentic/servicing/fixtures'
import { answer, ask } from './answers'
import { activity, operations, reportFacts, reportJson, reportMarkdown } from './report'
import { servicingResult } from './service'

it.each(cases)('closed question evaluation: $question', async ({question,intent}) => {
  const report = fixture(), result = answer(report,question)
  expect(result.status).toBe(intent ? 'answered':'needs_routing')
  if (result.status !== 'answered') {
    const root = await mkdtemp(join(tmpdir(),'servicing-eval-'))
    try {
      const store = new OpsStore(root)
      expect(await ask(report,question,entry,store)).toMatchObject({status:'routed',question})
      expect(project(await store.entries())).toEqual([expect.objectContaining({title:question,audience:'operations',state:'open'})])
    } finally {await rm(root,{recursive:true,force:true})}
    return
  }
  expect(result.intent).toBe(intent)
  const facts = reportFacts(report)
  for (const sentence of result.sentences) {
    expect(copyAllowed(sentence.text)).toBe(true)
    expect(facts).toContainEqual(sentence)
    expect(sentence.citations.length).toBeGreaterThan(0)
    // Every numeric token comes from a deterministic report fact, never the question.
    const source = facts.find(f => f.id === sentence.id)!
    expect(sentence.text.match(/\d+/g)).toEqual(source.text.match(/\d+/g))
  }
})
it('counts net flows exactly and avoids double-counting gross/net fee events', () => {
  const gross = event('TradingFeesCollected',{gross0:'100',gross1:'50',fee0:'10',fee1:'5'})
  const net = {...event('FeesCollected',{amount0:'90',amount1:'45'},1),citation:{...gross.citation,logIndex:1}}
  const a = activity([gross,net,event('Deposited',{amount0:'9007199254740993000',amount1:'10',shares:'1000000000000000000'},2),event('Withdrawn',{amount0:'100',amount1:'3',sharesBurned:'300000000000000000'},3)],['a','b'],[readCitation])
  expect(a.harvests.value.fees).toEqual([{token:'a',gross:'100',protocol:'10',holders:'90'},{token:'b',gross:'50',protocol:'5',holders:'45'}])
  expect(a.harvests.value.count).toBe(1)
  expect(a.net.value).toEqual({amounts:['9007199254740992900','7'],shares:'700000000000000000'})
})
it('legacy fees and adapter yield preserve unknown splits and exact holder receipts', () => {
  const a = activity([event('FeesCollected',{amount0:'11',amount1:'12'}),event('AdapterYieldCollected',{token:'a',gross:'10',fee:'1'},1)],['a','b'],[readCitation])
  expect(a.harvests.value.fees[0]).toEqual({token:'a',gross:null,protocol:null,holders:'20'})
  expect(() => activity([event('AdapterYieldCollected',{token:'unknown',gross:'10',fee:'1'})],['a','b'],[])).toThrow()
})
it('uses inclusive period journal bounds, excludes other engines and does not invent response latency', () => {
  const rows = [
    {kind:'supervisor_skill',entry:entry.id,skill:'ops',finishedAt:100,evidence:{decisions:[{routing:'escalate',reason:'paused'}]}},
    {kind:'supervisor_skill',entry:'other',skill:'ops',finishedAt:100,evidence:{decisions:[{routing:'auto',reason:'fees'}]}},
    {kind:'supervisor_skill',entry:entry.id,skill:'ops',finishedAt:201,evidence:{decisions:[{routing:'ask',reason:'deploy'}]}},
  ]
  const a = operations(entry,rows,100,200)!
  expect(a.routing.value).toEqual({auto:0,ask:0,escalate:1})
  expect(a.detectionToActionOrEscalation).toEqual([])
  expect(a.escalationReasons[0].citations[0]).toHaveProperty('entryId')
  expect(operations(entry,null,0,200)).toBeNull()
})
it('routes actual questions once without clearing other questions; confirms persistence only', async () => {
  const root = await mkdtemp(join(tmpdir(),'servicing-')), store = new OpsStore(root)
  try {
    const a = await ask(fixture(),'should I buy',entry,store,'issuer',100)
    expect(a.status).toBe('routed')
    await ask(fixture(),'should I buy',entry,store,'issuer',101)
    await ask(fixture(),'tax advice',entry,store,'issuer',102)
    expect(project(await store.entries(),102)).toHaveLength(2)
    expect(project(await store.entries(),102).every(i=>i.audience === 'issuer' && i.state === 'open')).toBe(true)
  } finally { await rm(root,{recursive:true,force:true}) }
})
it('weekly supervisor produces one issuer report per engine and skips before cadence', async () => {
  const root = await mkdtemp(join(tmpdir(),'servicing-')), store = new OpsStore(root)
  const entries = registry.filter(e=>e.skills.some(s=>s.name==='servicing')).map(e=>({...e,skills:e.skills.filter(s=>s.name==='servicing')}))
  try {
    let calls = 0
    const runner = async (e:typeof entry) => { calls++; return servicingResult(e,{...fixture(),entry:e.id,engine:e.address,chainId:e.chainId}) }
    await runOnce(entries,{}, {store,runner,now:()=>1800000000000})
    await runOnce(entries,{}, {store,runner,now:()=>1800000001000})
    expect(calls).toBe(3)
    expect(project(await store.entries()).filter(i=>i.audience==='issuer')).toHaveLength(3)
    await runOnce(entries,{}, {store,runner,now:()=>1800604800000})
    expect(calls).toBe(6)
    expect(project(await store.entries()).filter(i=>i.audience==='issuer')).toHaveLength(3)
  } finally {await rm(root,{recursive:true,force:true})}
})
it('MCP has read-only parity for reports, supported answers and honest routing requests', async () => {
  const r=fixture(),server=createAgenticServer({label:'fixtures',assets:[],chains:[],admissions:[]},{servicing:async()=>r,options:async()=>{throw Error('unused')},findings:async()=>[],close:async()=>{}})
  const client=new Client({name:'servicing',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair()
  try {
    await server.connect(a);await client.connect(b)
    expect((await client.callTool({name:'get_market_report',arguments:{entry:entry.id}})).structuredContent).toEqual(r)
    for (const question of ['market status','should I buy']) expect((await client.callTool({name:'ask_mintware',arguments:{entry:entry.id,question}})).structuredContent).toEqual(answer(r,question))
    expect((await client.listTools()).tools.filter(t=>['ask_mintware','get_market_report'].includes(t.name)).every(t=>t.annotations?.readOnlyHint)).toBe(true)
  } finally {await client.close();await server.close()}
})
it('renders deterministically, and never claims personal earnings or unsupported advice',()=>{
  const r=fixture()
  expect(reportJson(r)).toBe(reportJson(structuredClone(r)))
  expect(reportMarkdown(r)).toContain(reportJson(r))
  expect(answer(r,'show my earnings')).toMatchObject({status:'answered'})
  expect(answer({...r,capital:null},'my position').status).toBe('needs_routing')
  expect(answer({...r,operations:null},'why did the agent act').status).toBe('needs_routing')
})

it('does not attribute other markets in a chain-wide monitor run to this engine',()=>{
  const own = {dedupeKey:JSON.stringify([84532,'market_state','market',entry.address,'',entry.address]),severity:'critical',reason:'paused',subject:{market:entry.address}}
  const other = {dedupeKey:JSON.stringify([84532,'market_state','market','other','','other']),severity:'critical',reason:'paused',subject:{market:'other'}}
  const report = operations(entry,[{kind:'supervisor_skill',entry:entry.id,skill:'monitor',finishedAt:100,evidence:{checked:[own.dedupeKey,other.dedupeKey],findings:[own,other]}}],0,200)!
  expect(report.routing.value).toEqual({auto:0,ask:0,escalate:1})
  expect(report.monitoring[0].value).toEqual([own])
})
