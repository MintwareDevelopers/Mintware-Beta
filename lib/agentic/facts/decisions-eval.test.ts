import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import {renderFact} from './render'
import {factGroups,buildQueue} from './review'
import {decisionInputs} from '../../../evals/agentic/facts/decisions'
import {evaluateDecisions} from '../../../evals/agentic/facts/decisions'
it('replays v3 reviewer test data with structural, reject, stale and honest coverage assertions',async()=>{
 const dir='evals/agentic/facts/recorded/2026-12-11-extraction-v3'
 const report=await evaluateDecisions([`${dir}/run-a`,`${dir}/run-b`],`${dir}/decisions.json`)
 expect(report.pass).toBe(true);expect(report.structuralViolations).toBe(0);expect(report.rejectedShown).toBe(0)
 expect(report.staleNotApplied).toBe(1);expect(report.rejected).toBeGreaterThanOrEqual(2)
 expect(report.mandatory).toEqual({total:77,covered:70,blocked:7})
 expect(report.assets.find(a=>a.id==='rh-gold-lookalike')?.shown).toEqual([])
 expect(report.assets.reduce((n,a)=>n+a.shown.length,0)).toBe(57)
 const conflict=report.assets.find(a=>a.id==='paxg-conflict')!
 expect(conflict.shown.some(f=>f.type==='minimum'&&f.status==='stated')).toBe(false)
 expect(report.assets.filter(a=>a.id!=='rh-gold-lookalike').flatMap(a=>a.coverage.filter(c=>!c.shown&&!c.confirmedAbsent).map(c=>`${a.id}:${c.type}`))).toEqual([])
 const inputs=await decisionInputs([`${dir}/run-a`,`${dir}/run-b`])
 const sentences:Record<string,string[]>={}
 for(const asset of report.assets){
  const input=inputs.find(i=>i.id===asset.id)!
  const group=factGroups(buildQueue(input.bundle,input.context),asset.shown)
  expect(new Set(asset.shown.map(group)).size).toBe(asset.shown.length)
  sentences[asset.id]=asset.shown.map(f=>renderFact(f).text)
  for(const f of asset.shown){
   const text=renderFact(f).text
   const sides=f.status==='conflicting'?f.sides:[f]
   for(const side of sides){
    const value=side.value
    if(value?.condition)expect(text).toContain(`Condition stated in the documents: “${value.condition.replace(/\s+/g,' ').trim()}”.`)
    if(f.type!=='price_source'&&value&&'appliesTo' in value&&value.appliesTo){
     const scope=value.appliesTo.replace(/\s+/g,' ').trim()
     const scopeIndex=text.toLowerCase().indexOf(scope.toLowerCase())
     expect(scopeIndex).toBeGreaterThanOrEqual(0)
     for(const key of ['amount','rate','within','schedule','hours'] as const){
      if(key in value&&value[key as keyof typeof value]){
       expect(text.indexOf(String(value[key as keyof typeof value]))).toBeGreaterThan(scopeIndex)
      }
     }
    }
   }
   expect(text).not.toMatch(/[\r\n]/)
   expect(text.replace(/“[^”]*”/g,'')).not.toMatch(/; (?!payout:|another says|redemption is)/)
  }
 }
 expect(sentences).toMatchSnapshot('every corrected v3 investor sentence')
},60000)
