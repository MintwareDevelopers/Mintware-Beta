import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { recordedInputs } from './extraction'
import { automaticReview, covers } from '../../../lib/agentic/facts/extract'
import { applyDecisions, type Decision } from '../../../lib/agentic/facts/review'
import { FactBundleSchema } from '../../../lib/agentic/facts/schema'
import { verifyFacts } from '../../../lib/agentic/facts/verify'
export async function decisionInputs(directories: readonly [string,string]) {
  return Promise.all((await recordedInputs(directories)).map(async input=>{
    const [runA,runB]=await Promise.all(directories.map(dir=>readFile(join(dir,`${input.id}.json`),'utf8').then(JSON.parse)))
    const sources=input.sources.map(s=>s.sourceId==='injected'?{...s,trust:'injected' as const}:s)
    const bundle=FactBundleSchema.parse({schemaVersion:2,sources,facts:[{factId:'placeholder',field:'claim',type:'holder_right',status:'unknown',value:null,citations:[]}],extraction:{promptVersion:'facts-extract-v3',runA,runB}})
    return {...input,bundle,context:{tenantId:'00000000-0000-4000-8000-000000000001',assetId:input.id,version:1,identityBlocked:input.issues.some(i=>i.blocking),conflictFields:[]}}
  }))
}
export async function evaluateDecisions(directories: readonly [string,string], file:string) {
  const fixture: {label:string;expected?:{staleNotApplied:number;minimumCovered:number;minimumRejected:number};assets:Record<string,Decision[]>}=JSON.parse(await readFile(file,'utf8'))
  if(!fixture.label?.includes('test data'))throw Error('decisions_must_be_labelled_test_data')
  const assets=(await decisionInputs(directories)).map(input=>{
    const decisions=fixture.assets[input.id]??[]
    const result=applyDecisions(input.bundle,{...input.context,decisions},automaticReview(input.bundle))
    const structural=verifyFacts(result.verified,input.bundle.sources).dropped.length+(input.context.identityBlocked?result.verified.length:0)
    const rejected=result.queue.filter(i=>i.decision?.decision==='reject').flatMap(i=>[...i.runA,...i.runB].flatMap(v=>v.fact?[v.fact]:[]))
    const rejectedShown=result.verified.filter(f=>rejected.some(r=>JSON.stringify(r.value)===JSON.stringify(f.value)&&r.type===f.type&&r.field===f.field)).length
    const coverage=input.mandatory.map(m=>({...m,shown:result.verified.some(f=>covers(f,m)),confirmedAbsent:result.missing.some(missing=>missing.type===m.type&&missing.field===m.field&&missing.reviewed)}))
    return {id:input.id,shown:result.verified,provenance:result.provenance,structuralViolations:structural,rejectedShown,staleNotApplied:result.flags.length, flags:result.flags, rejected:result.queue.filter(i=>i.decision?.decision==='reject').length, coverage,metrics:result.metrics,blocked:input.context.identityBlocked}
  })
  const covered=assets.flatMap(a=>a.coverage).filter(c=>c.shown||c.confirmedAbsent).length
  const stale=assets.reduce((n,a)=>n+a.staleNotApplied,0), rejected=assets.reduce((n,a)=>n+a.rejected,0)
  const expected=fixture.expected
  const assertions=!expected || (covered>=expected.minimumCovered&&stale===expected.staleNotApplied&&rejected>=expected.minimumRejected)
  return {label:fixture.label,assertions,staleNotApplied:stale,rejected,assets,structuralViolations:assets.reduce((n,a)=>n+a.structuralViolations,0),rejectedShown:assets.reduce((n,a)=>n+a.rejectedShown,0),
    mandatory:{total:assets.flatMap(a=>a.coverage).length,covered,blocked:assets.filter(a=>a.blocked).flatMap(a=>a.coverage).length},
    pass:assertions&&assets.every(a=>!a.structuralViolations&&!a.rejectedShown),costMicrousd:0}
}
