import { sourceDescribe as describe, sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { buildQueue, validateDecision, applyDecisions, type Decision, type ReviewContext } from './review'
import { automaticReview, factKey } from './extract'
import { FactSchema, type FactBundle } from './schema'
import { sha256 } from '../sources'
const context: ReviewContext = { tenantId:'00000000-0000-4000-8000-000000000001', assetId:'gold', version:1 }
const text = 'Example Trust is the issuer of this token. Only verified customers may buy tokens from Example Trust.'
const fact = FactSchema.parse({ factId:'issuer',type:'party',field:'issuer',status:'stated',value:{role:'custodian',name:'Example Trust'},citations:[{sourceId:'doc',page:1,quote:'Example Trust is the issuer of this token.'}] })
const bundle: FactBundle = { schemaVersion:2, sources:[{sourceId:'doc',url:'https://example.test/doc',contentHash:sha256(text),fetchedAt:'2026-12-11T00:00:00Z',sections:[{page:1,text}]}],facts:[fact],extraction:{promptVersion:'facts-extract-v3',runA:{facts:[fact]},runB:{facts:[]}} }
const item = (b=bundle,c=context) => buildQueue(b,c).find(i=>i.runA.length)!
function decision(input: unknown, b=bundle, c=context): Decision {
  return {tenantId:c.tenantId,assetId:c.assetId,version:c.version,...validateDecision(b,c,input),reviewer:`0x${'a'.repeat(40)}`,createdAt:'2026-12-11T01:00:00Z',timeToDecisionMs:1000} as Decision
}
const render = (decisions:Decision[],b=bundle,c=context) => applyDecisions(b,{...c,decisions},automaticReview(b))
it('approves a held cue, records provenance and metrics, and keeps automatic verification unchanged',()=>{
  const d=decision({fingerprint:item().fingerprint,decision:'approve'})
  const result=render([d]);expect(result.verified).toHaveLength(1);expect(Object.values(result.provenance)).toContainEqual({kind:'reviewer',reviewer:d.reviewer,createdAt:d.createdAt})
  expect(result.metrics.find(m=>m.reason==='enum_cue_missing')).toMatchObject({count:1,approveRate:1,timeToDecisionMs:[1000]})
  expect(automaticReview(bundle).verified).toEqual([])
})
it('latest reject then approve retains history and restores display',()=>{
  const reject=decision({fingerprint:item().fingerprint,decision:'reject',reason:'Not supported'})
  const approve=decision({fingerprint:item().fingerprint,decision:'approve'})
  expect(render([approve,reject]).verified).toEqual([]);expect(render([reject,approve]).verified).toHaveLength(1)
  expect(render([reject,approve]).history).toHaveLength(2)
})
it('supports edit, missing fact add, absent and both disagreement versions',()=>{
  const corrected={...fact,value:{role:'issuer',name:'Example Trust'}}
  const edit=decision({fingerprint:item().fingerprint,decision:'edit',reason:'The source names the issuer.',value:corrected})
  expect(render([edit]).verified[0].value).toEqual(corrected.value)
  const missing=buildQueue(bundle,context).find(i=>i.missing?.type==='party')!
  const add=decision({fingerprint:missing.fingerprint,decision:'add',reason:'Issuer stated in saved passage.',value:corrected})
  expect(render([add]).coverage.shown).toBe(1)
  const absent=buildQueue(bundle,context).find(i=>i.missing?.type==='jurisdiction')!
  const d=decision({fingerprint:absent.fingerprint,decision:'confirm_absent',reason:'No jurisdiction in the saved text.'})
  expect(render([d]).missing.find(m=>m.type==='jurisdiction')).toMatchObject({reviewed:true,text:'Not stated in the documents: the issuer’s jurisdiction.'})
  const other={...fact,factId:'other',value:{role:'issuer',name:'Example Trust'}}
  const b={...bundle,extraction:{...bundle.extraction!,runA:{facts:[other]},runB:{facts:[]}}}
  const pick=decision({fingerprint:item(b).fingerprint,decision:'pick',choice:{run:'A',index:0}},b)
  expect(render([pick],b).verified).toHaveLength(1)
})
describe('adversarial decisions',()=>{
  const attacks = [
    ['literal absent in original',()=>{const b={...bundle,extraction:undefined,facts:[{...fact,value:{role:'issuer',name:'Invented'}} as typeof fact]};return validateDecision(b,context,{fingerprint:item(b).fingerprint,decision:'approve'})}],
    ['edit literal absent from quote',()=>validateDecision(bundle,context,{fingerprint:item().fingerprint,decision:'edit',reason:'change',value:{...fact,value:{role:'issuer',name:'Invented'}}})],
    ['identity blocked',()=>validateDecision(bundle,{...context,identityBlocked:true},{fingerprint:item(bundle,{...context,identityBlocked:true}).fingerprint,decision:'approve'})],
    ['collapse dossier conflict',()=>validateDecision(bundle,{...context,conflictFields:['issuer']},{fingerprint:item(bundle,{...context,conflictFields:['issuer']}).fingerprint,decision:'approve'})],
    ['stale fingerprint',()=>validateDecision(bundle,context,{fingerprint:sha256('old'),decision:'approve'})],
    ['oversized reason',()=>validateDecision(bundle,context,{fingerprint:item().fingerprint,decision:'approve',reason:'x'.repeat(281)})],
    ['reason required',()=>validateDecision(bundle,context,{fingerprint:item().fingerprint,decision:'reject'})],
    ['injected source',()=>{const b={...bundle,sources:[{...bundle.sources[0],trust:'injected' as const}]};return validateDecision(b,context,{fingerprint:item(b).fingerprint,decision:'approve'})}],
    ['untrusted source',()=>{const b={...bundle,sources:[{...bundle.sources[0],trust:'untrusted' as const}]};return validateDecision(b,context,{fingerprint:item(b).fingerprint,decision:'approve'})}],
    ['fabricated citation',()=>{const b={...bundle,extraction:undefined,facts:[{...fact,citations:[{sourceId:'doc',page:1,quote:'Invented source passage with enough words to appear valid.'}]}]};return validateDecision(b,context,{fingerprint:item(b).fingerprint,decision:'approve'})}],
    ['schema malformed',()=>{const b={...bundle,extraction:{...bundle.extraction!,runA:{facts:[{...fact,value:{role:'nope'}}]}}};return validateDecision(b,context,{fingerprint:item(b).fingerprint,decision:'approve'})}],
    ['another asset replay',()=>validateDecision(bundle,{...context,assetId:'other'},{fingerprint:item().fingerprint,decision:'approve'})],
    ['quote moved outside passage',()=>validateDecision(bundle,context,{fingerprint:item().fingerprint,decision:'edit',reason:'move',value:{...fact,citations:[{sourceId:'doc',page:1,quote:'Only verified customers may buy tokens from Example Trust.'}]}})],
    ['add wrong mandatory type',()=>validateDecision(bundle,context,{fingerprint:buildQueue(bundle,context).find(i=>i.missing?.type==='jurisdiction')!.fingerprint,decision:'add',reason:'wrong',value:fact})],
  ] as const
  it.each(attacks)('rejects %s',(_name,attack)=>expect(attack).toThrow())
})
it('read-time re-verification drops changed sources, runs, versions, and tenant/asset replays',()=>{
  const d=decision({fingerprint:item().fingerprint,decision:'approve'})
  for(const [b,c] of [
    [{...bundle,sources:[{...bundle.sources[0],contentHash:sha256('changed')}]},context],
    [{...bundle,extraction:{...bundle.extraction!,runB:{facts:[fact]}}},context],
    [bundle,{...context,version:2}],[bundle,{...context,tenantId:'00000000-0000-4000-8000-000000000002'}],[bundle,{...context,assetId:'other'}],
  ] as [FactBundle, ReviewContext][]){const result=render([d],b,c);expect(result.flags.length).toBeGreaterThan(0);expect(Object.values(result.provenance).some(p=>p.kind==='reviewer')).toBe(false)}
})
it('rejects auto facts and does not resurrect through another identical candidate',()=>{
  const good={...fact,value:{role:'issuer',name:'Example Trust'}}
  const b={...bundle,extraction:{...bundle.extraction!,runA:{facts:[good]},runB:{facts:[good]}}} as FactBundle
  const d=decision({fingerprint:item(b).fingerprint,decision:'reject',reason:'Reviewer rejected.'},b)
  expect(render([d],b).verified.map(factKey)).not.toContain(factKey(FactSchema.parse(good)))
})
it('permits a new span within the original sentence and rejects conflict collapse from extraction',()=>{
 const quote='Trust is the issuer of this token.'
 const edited={...fact,value:{role:'issuer',name:'Trust'},citations:[{sourceId:'doc',page:1,quote}]}
 const d=decision({fingerprint:item().fingerprint,decision:'edit',value:edited,reason:'Narrow the quote in the same saved passage.'})
 expect(render([d]).verified[0].citations[0].quote).toBe(quote)
 const conflicting=FactSchema.parse({...fact,status:'conflicting',value:null,sides:[{value:{role:'issuer',name:'Example Trust'},citations:fact.citations},{value:{role:'custodian',name:'Example Trust'},citations:[{sourceId:'doc',page:1,quote:'Only verified customers may buy tokens from Example Trust.'}]}]})
 const b={...bundle,extraction:{...bundle.extraction!,runA:{facts:[conflicting]},runB:{facts:[]}}}
 const candidate=item(b)
 expect(()=>validateDecision(b,context,{fingerprint:candidate.fingerprint,decision:'edit',value:fact,reason:'Collapse conflict'})).toThrow('conflict_not_preserved')
})
it('drops and flags a stored edit that no longer has literal support',()=>{
 const d=decision({fingerprint:item().fingerprint,decision:'edit',value:fact,reason:'Confirm source role.'})
 d.value=FactSchema.parse({...fact,value:{role:'issuer',name:'Invented'}})
 const result=render([d]);expect(result.verified).toEqual([]);expect(result.flags[0].reason).toContain('literal_not_in_quote')
})
it('investor explanation consumes approved facts and provenance without badge text',async()=>{
 const {inputs}=await import('../../../evals/agentic/facts/inputs')
 const {explain,journeyFixtureProvider}=await import('../journey/explain')
 const {contextForAsset}=await import('./review')
 const asset=(await inputs())[0].asset
 const b={...asset.typedFacts!,extraction:{promptVersion:'facts-extract-v3' as const,runA:{facts:[asset.typedFacts!.facts[0]]},runB:{facts:[]}}}
 const a={...asset,tenantId:context.tenantId,typedFacts:b},c=contextForAsset(a),entry=buildQueue(b,c).find(i=>i.runA.length)!
 const d=decision({fingerprint:entry.fingerprint,decision:'pick',choice:{run:'A',index:0}},b,c)
 const shown=await explain({...a,factDecisions:[d]},false,journeyFixtureProvider({sections:[]}))
 expect(shown.statements).toHaveLength(1);expect('factProvenance' in shown ? shown.factProvenance : null).toMatchObject({[shown.statements[0].factId!]:{kind:'reviewer'}})
 expect(shown.statements[0].text).not.toMatch(/reviewer|approved/i)
})

it('refuses a second overlapping approval, marks it superseded, and permits replacement after rejection', () => {
  const other = FactSchema.parse({ ...fact, factId: 'short', value: { role: 'custodian', name: 'Trust' } })
  const b = { ...bundle, extraction: undefined, facts: [fact, other] }
  const rows = buildQueue(b, context).filter(i => i.runA.length)
  const approve = decision({ fingerprint: rows[0].fingerprint, decision: 'approve' }, b)
  const second = { fingerprint: rows[1].fingerprint, decision: 'approve' }
  expect(() => validateDecision(b, { ...context, decisions: [approve] }, second)).toThrow('fact_group_already_approved')
  expect(render([approve], b).queue.find(i => i.fingerprint === rows[1].fingerprint)?.superseded).toBe(true)
  const duplicate = decision(second, b)
  expect(render([approve, duplicate], b).verified).toHaveLength(1)
  expect(render([approve, duplicate], b).flags[0].reason).toContain('fact_group_already_approved')
  const reject = decision({ fingerprint: rows[0].fingerprint, decision: 'reject', reason: 'Use the other wording.' }, b)
  expect(() => validateDecision(b, { ...context, decisions: [approve, reject] }, second)).not.toThrow()
  expect(render([approve, reject, duplicate], b).verified).toHaveLength(1)
})
it('deduplicates automatic overlaps but keeps different roles and disjoint evidence', () => {
  const issuer = FactSchema.parse({ ...fact, factId: 'good-issuer', value: { role: 'issuer', name: 'Example Trust' } })
  const shorter = FactSchema.parse({ ...issuer, factId: 'short', value: { role: 'issuer', name: 'Trust' } })
  const b = { ...bundle, extraction: undefined, facts: [issuer, shorter, fact] }
  expect(render([], b).verified).toHaveLength(1)
  const d = decision({ fingerprint: item(b).fingerprint, decision: 'approve' }, b)
  expect(render([d], b).verified).toHaveLength(1)
  const custody = buildQueue(b, context).find(i => i.reason.startsWith('enum_'))!
  expect(() => validateDecision(b, { ...context, decisions: [d] }, { fingerprint: custody.fingerprint, decision: 'approve' })).not.toThrow()
})
it('disagreement buckets refuse another choice even with different enums or nonoverlapping citations', () => {
  const first = { ...fact, value: { role: 'issuer', name: 'Example Trust' } }
  const second = { ...first, factId: 'second', value: { role: 'issuer', name: 'Trust' } }
  const b = { ...bundle, extraction: { ...bundle.extraction!, runA: { facts: [first, second] }, runB: { facts: [] } } }
  const row = item(b)
  const d = decision({ fingerprint: row.fingerprint, decision: 'pick', choice: { run: 'A', index: 0 } }, b)
  expect(() => validateDecision(b, { ...context, decisions: [d] }, { fingerprint: row.fingerprint, decision: 'pick', choice: { run: 'A', index: 1 } })).toThrow('fact_group_already_approved')
})
it('keeps separate same-type facts with disjoint evidence and prevents edited enums from bypassing a group', () => {
  const first=FactSchema.parse({...fact,factId:'first',value:{role:'issuer',name:'Example Trust'}})
  const quote='Second Trust is the issuer of another token series.'
  const second=FactSchema.parse({...first,factId:'second',value:{role:'issuer',name:'Second Trust'},citations:[{sourceId:'doc',page:1,quote}]})
  const b={...bundle,extraction:undefined,sources:[{...bundle.sources[0],sections:[{page:1,text:`${text} ${quote}`}]}],facts:[first,second]}
  const rows=buildQueue(b,context).filter(i=>i.reason==='automatic')
  const d=decision({fingerprint:rows[0].fingerprint,decision:'approve'},b)
  expect(()=>validateDecision(b,{...context,decisions:[d]},{fingerprint:rows[1].fingerprint,decision:'approve'})).not.toThrow()
  expect(render([d],b).verified).toHaveLength(2)
  const shorter=FactSchema.parse({...first,factId:'short',value:{role:'issuer',name:'Trust'}})
  const overlapping={...b,facts:[first,shorter]}
  const entries=buildQueue(overlapping,context).filter(i=>i.reason==='automatic')
  const edit=decision({fingerprint:entries[0].fingerprint,decision:'edit',reason:'Reviewer selects custodian.',value:{...first,value:{role:'custodian',name:'Example Trust'}}},overlapping)
  expect(()=>validateDecision(overlapping,{...context,decisions:[edit]},{fingerprint:entries[1].fingerprint,decision:'approve'})).toThrow('fact_group_already_approved')
  expect(render([edit],overlapping).verified).toHaveLength(1)
})
it('can replace a rejected approval with identical wording from another overlapping quote', () => {
 const other=FactSchema.parse({...fact,factId:'other',citations:[{sourceId:'doc',page:1,quote:text}]})
 const b={...bundle,extraction:undefined,facts:[fact,other]}
 const rows=buildQueue(b,context).filter(i=>i.runA.length)
 expect(rows).toHaveLength(2)
 const first=decision({fingerprint:rows[0].fingerprint,decision:'approve'},b)
 const reject=decision({fingerprint:rows[0].fingerprint,decision:'reject',reason:'Use fuller evidence.'},b)
 const replacement=decision({fingerprint:rows[1].fingerprint,decision:'approve'},b,{...context,decisions:[first,reject]})
 expect(render([first,reject,replacement],b).verified).toHaveLength(1)
})
