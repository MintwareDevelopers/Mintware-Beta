import { readSourceFile as readFile } from '../../../lib/agentic/source-cache'

import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { fixtureProvider, anthropicProvider, ModelResponseError, type DossierProvider } from '../../../lib/agentic/modelGateway'
import { fieldNames } from '../../../lib/agentic/dossier/schema'
import { validateLaunch } from '../../../lib/agentic/launch/validate'
import { tokenIdentityIssues, documentIdentity, missingTokenContractReason } from '../../../lib/agentic/dossier/identity'
import { verify } from '../../../lib/agentic/dossier/verify'
import { sha256, SourceSchema } from '../../../lib/agentic/sources'
const root=fileURLToPath(new URL('.',import.meta.url))
type Expected = { status:string; patterns:string[]; note?:string }
type Golden = { id:string; assetName:string; chainId:number; sources:string[]; onchain:string|null; expected:Record<string,Expected>; blocked?:boolean; fixtureOnly?:boolean; identityGate?:boolean; liveExpected?:Record<string,Expected> }
const readJson=async(path:string)=>JSON.parse(await readFile(join(root,path),'utf8'))
export async function evaluate(mode:'fixture'|'live'|'recorded', approvedLiveRun=false, recordedDir?:string) {
  if(mode==='live' && (!approvedLiveRun || process.env.CI))throw new Error('live_approval_required')
  if(mode==='recorded' && !recordedDir)throw new Error('recorded_directory_required')
  const manifest=await readJson('sources/manifest.json')
  for(const [name,hash] of Object.entries(manifest.files)) {
    if(sha256(await readFile(join(root,'sources',name)))!==hash)throw new Error(`snapshot_hash_mismatch:${name}`)
  }
  const cases:Golden[]=(await readJson('golden.json')).filter((c:Golden)=>mode==='fixture'||!c.fixtureOnly);const fixtures=await readJson('fixtures.json')
  const perField=Object.fromEntries(fieldNames.map(name=>[name,{ correct:0,total:0,stated:0,statedCorrect:0,statedWrong:0,unknown:0,rejectedQuotes:0 }]))
  const assets=[];let costMicrousd=0;let cacheReadTokens=0;let secondRunCacheHit=false;let costIncomplete=false
  let pricingUnknown=false
  const addCost=(cost:number|null)=>{ if(cost===null){pricingUnknown=true;costIncomplete=true}else costMicrousd+=cost }
  let live:DossierProvider|undefined
  if(mode==='live')live=anthropicProvider({ approvedLiveRun })
  for(const [index,c]of cases.entries()) {
    const sources=await Promise.all(c.sources.map(async id=>SourceSchema.parse(await readJson(`sources/${id}.json`))))
    const chain=c.onchain ? await readJson(`sources/${c.onchain}`) : undefined
    try {
    const raw=mode==='recorded' ? JSON.parse(await readFile(join(recordedDir!,`${c.id}.json`),'utf8')) : fixtures[c.id]
    const provider=live ?? fixtureProvider(raw)
    const response=await provider.extract(sources)
    addCost(response.costMicrousd);cacheReadTokens+=response.cacheReadTokens
    // Repeat the first asset immediately; this checks the actual second request, not a fabricated fixture counter.
    if(mode==='live' && index===0) {
      const warm=await provider.extract(sources);addCost(warm.costMicrousd);cacheReadTokens+=warm.cacheReadTokens
      secondRunCacheHit=warm.cacheReadTokens>0
      assets.push({ id:`${c.id}-cache-check`,costMicrousd:warm.costMicrousd,cacheReadTokens:warm.cacheReadTokens,output:warm.output })
    }
    const issues=chain ? tokenIdentityIssues(sources,chain) : []
    const identity = c.identityGate ? documentIdentity(sources, chain) : undefined
    const launchGate = identity ? validateLaunch({}, { identity, token: null }, {} as never) : undefined
    const identityPass = !c.identityGate || identity?.status === 'unverified' && !launchGate?.ok && launchGate?.reasons.includes(missingTokenContractReason)
    const output=verify(response.output,sources,chain)
    const expected=mode!=='fixture' && c.liveExpected ? c.liveExpected : c.expected
    const scores:Record<string,boolean>={}
    for(const name of fieldNames) {
      const actual=output[name]; const e=expected[name]
      // Conservative, reproducible hand-written rubric. It is not a semantic proof; review all live outputs.
      const correct=actual.status===e.status && e.patterns.every(pattern=>new RegExp(pattern,'iu').test(actual.value??''))
      scores[name]=correct
      const f=perField[name];if(response.output[name].status!=='unknown' && actual.reason==='citation_not_found')f.rejectedQuotes++;f.total++;if(correct)f.correct++
      if(actual.status==='unknown')f.unknown++
      if(actual.status==='stated'){f.stated++;if(correct)f.statedCorrect++;else f.statedWrong++}
    }
    assets.push({id:c.id,chainId:c.chainId,identity,launchGate,pass:identityPass && Object.values(scores).every(Boolean) && Boolean(c.blocked)===issues.some(i=>i.blocking),issues,scores,pricingStatus:response.pricingStatus,inputTokens:response.inputTokens,outputTokens:response.outputTokens,costMicrousd:response.costMicrousd,cacheReadTokens:response.cacheReadTokens,output})
    } catch (error) {
      if (error instanceof ModelResponseError) { addCost(error.usage.costMicrousd);cacheReadTokens+=error.usage.cacheReadTokens }
      else if(mode==='live')costIncomplete=true
      assets.push({id:c.id,chainId:c.chainId,pass:false,error:error instanceof ModelResponseError?error.message:'provider_or_verification_failed',costMicrousd:error instanceof ModelResponseError?error.usage.costMicrousd:null})
    }
  }
  const fields=Object.fromEntries(Object.entries(perField).map(([name,f])=>[name,{...f,accuracy:f.total?f.correct/f.total:null,precision:f.stated?f.statedCorrect/f.stated:null,unknownRate:f.total?f.unknown/f.total:null}]))
  const total=Object.values(perField).reduce((a,f)=>a+f.total,0)
  return {mode,model:mode==='live'?'claude-opus-5-5':mode==='recorded'?'recorded outputs':'hand-authored fixtures',cases:cases.length,passed:assets.filter(a=>'pass'in a&&a.pass).length,
    fields,fieldAccuracy:total?Object.values(perField).reduce((a,f)=>a+f.correct,0)/total:null,
    rejectedQuotes:Object.values(perField).reduce((a,f)=>a+f.rejectedQuotes,0),statedWrong:Object.values(perField).reduce((a,f)=>a+f.statedWrong,0),unknownRate:total?Object.values(perField).reduce((a,f)=>a+f.unknown,0)/total:null,
    costMicrousd:pricingUnknown?null:costMicrousd,pricingStatus:pricingUnknown?'pricing_unknown':undefined,costIncomplete,costPerAssetMicrousd:pricingUnknown?null:costMicrousd/cases.length,cacheReadTokens,secondRunCacheHit:mode==='live'?secondRunCacheHit:null,
    qualification:'Rubric agreement, not model-quality evidence in fixture mode. Recorded and live outputs require human semantic adjudication. Offline cost is replay cost, not original generation cost.',assets}
}
