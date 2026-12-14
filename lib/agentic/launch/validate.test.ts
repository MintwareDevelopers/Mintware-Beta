import { describe,it,expect } from 'vitest'
import { launchPackage,dossier,facts,now,goldenCases,rationale } from '../../../evals/agentic/launch/fixtures'
import { validateLaunch } from './validate'
import { proposeLaunch } from './propose'
import { launchFixtureProvider } from '../modelGateway'
import { LaunchPackageSchema } from './types'
describe('launch golden cases',()=>{
  for(const c of goldenCases)it(c.name,async()=>{
    const result=await proposeLaunch(c.dossier,facts,launchFixtureProvider({package:c.package,rationale}),now)
    expect(result.ok).toBe(c.expected.length===0)
    expect(result.reasons).toEqual(expect.arrayContaining(c.expected))
  })
  it('human schema and validation need no model',async()=>{
    expect((await proposeLaunch(dossier,facts)).reasons).toContain('provider_unavailable')
    expect(validateLaunch(LaunchPackageSchema.parse(launchPackage),dossier,facts,now).ok).toBe(true)
  })
  it('retains invalid proposal without silently fixing it',async()=>{
    const proposal={package:{...launchPackage,principalCap:'999999999999'},rationale}
    const r=await proposeLaunch(dossier,facts,launchFixtureProvider(proposal),now)
    expect(r.ok).toBe(false);expect(r.proposal).toEqual(proposal)
  })
})
type Fixture={p:typeof launchPackage;d:typeof dossier;f:typeof facts}
const cases:[string,string,(v:Fixture)=>void][]=[
 ['unknown schema field','package_schema_invalid',v=>Object.assign(v.p,{unexpected:true})],
 ['model owner','package_schema_invalid',v=>Object.assign(v.p,{owner:v.p.asset.address})],
 ['explicit mark choice','package_schema_invalid',v=>Object.assign(v.p.mark,{choice:undefined})],
 ['unpublished','dossier_not_published',v=>{v.d.status='draft'}],
 ['expired evidence','dossier_evidence_expired_or_future',v=>{v.d.evidence[0].expiresAt='2026-12-10T11:30:00Z'}],
 ['future evidence','dossier_evidence_expired_or_future',v=>{v.d.evidence[0].observedAt='2026-12-11T00:00:00Z';v.d.evidence[0].review=null;v.d.status='draft'}],
 ['unknown restrictions','transfer_policy_unresolved',v=>{v.d.dossier!.transferRestrictions.status='unknown'}],
 ['mark conflicts dossier','dossier_mark_policy_mismatch',v=>{v.d.dossier!.markOrNavSource.status='conflicting'}],
 ['wrong token','dossier_token_identity_mismatch',v=>{v.p.asset.address='0x1111111111111111111111111111111111111111'}],
 ['wrong decimals','token_not_allowlisted',v=>{v.p.quote.decimals=18}],
 ['wrong manager','pool_manager_mismatch',v=>{v.f.poolManagerCode=false}],
 ['wrong feed','feed_not_allowlisted',v=>{v.p.mark.assetFeed=v.p.mark.quoteFeed}],
 ['wrong quote','token_not_allowlisted',v=>{v.p.quote.address=v.p.asset.address}],
 ['wrong ordering','currency_order_invalid',v=>{[v.p.currency0,v.p.currency1]=[v.p.currency1,v.p.currency0]}],
 ['rpc chain','facts_chain_or_freshness_invalid',v=>{v.f.chainId=4663}],
 ['old facts','facts_chain_or_freshness_invalid',v=>{v.f.timestamp-=61}],
 ['future facts','facts_chain_or_freshness_invalid',v=>{v.f.timestamp++}],
 ['missing token code','token_onchain_mismatch',v=>{v.f.tokens[0].code=false}],
 ['wrong token decimals read','token_onchain_mismatch',v=>{v.f.tokens[0].decimals=6}],
 ['weekend max age','max_age_exceeds_house_limit',v=>{v.p.mark.maxAge=259200}],
 ['short grace','sequencer_grace_invalid',v=>{v.p.mark.gracePeriod=1}],
 ['missing feed','feed_identity_or_decimals_invalid',v=>{v.f.feeds.shift()}],
 ['missing feed code','feed_identity_or_decimals_invalid',v=>{v.f.feeds[0].code=false}],
 ['wrong feed description','feed_identity_or_decimals_invalid',v=>{v.f.feeds[0].description='ETH / USD'}],
 ['feed decimals','feed_identity_or_decimals_invalid',v=>{v.f.feeds[0].decimals=19}],
 ['zero round','feed_round_invalid',v=>{v.f.feeds[0].roundId='0'}],
 ['incomplete round','feed_round_invalid',v=>{v.f.feeds[0].answeredInRound='0'}],
 ['negative price','feed_stale_or_invalid',v=>{v.f.feeds[0].answer='-1'}],
 ['zero price','feed_stale_or_invalid',v=>{v.f.feeds[0].answer='0'}],
 ['stale asset','feed_stale_or_invalid',v=>{v.f.feeds[0].updatedAt=now-90001}],
 ['stale quote','feed_stale_or_invalid',v=>{v.f.feeds[1].updatedAt=now-90001}],
 ['future price','feed_stale_or_invalid',v=>{v.f.feeds[0].updatedAt=now+1}],
 ['zero timestamp','feed_stale_or_invalid',v=>{v.f.feeds[0].updatedAt=0}],
 ['sequencer down','sequencer_unavailable',v=>{v.f.feeds[2].answer='1'}],
 ['sequencer grace','sequencer_unavailable',v=>{v.f.feeds[2].startedAt=now-3600}],
 ['sequencer future','sequencer_unavailable',v=>{v.f.feeds[2].startedAt=now+1}],
 ['sequencer uninitialized','sequencer_unavailable',v=>{v.f.feeds[2].startedAt=0}],
 ['cap excessive','caps_outside_house_limits',v=>{v.p.principalCap='100000000001'}],
 ['minimum too low','caps_outside_house_limits',v=>{v.p.minimumInitialContribution='1'}],
 ['minimum exceeds cap','caps_outside_house_limits',v=>{v.p.minimumInitialContribution='10000000001'}],
 ['fee mismatch','fee_spacing_invalid',v=>{v.p.pool.fee=500}],
 ['unapproved fee','fee_spacing_invalid',v=>{v.p.pool.fee=100}],
 ['reversed range','range_invalid',v=>{v.p.pool.tickLower=v.p.pool.tickUpper}],
 ['unaligned range','range_invalid',v=>{v.p.pool.tickLower++}],
 ['recenter width','range_invalid',v=>{v.p.recenterEdgeTicks=3000}],
 ['deviation excessive','risk_limits_exceeded',v=>{v.p.maxSpotMarkDeviationBps=301}],
 ['position cap','risk_limits_exceeded',v=>{v.p.maxPositionBps=8001}],
 ['recenter move','risk_limits_exceeded',v=>{v.p.maxRecenterTickMove=601}],
 ['recenter cooldown','risk_limits_exceeded',v=>{v.p.recenterCooldown=1}],
]
for(const [name,reason,mutate] of cases)it(name,()=>{
 const v=structuredClone({p:launchPackage,d:dossier,f:facts});mutate(v)
 const result=validateLaunch(v.p,v.d,v.f,now);expect(result.ok).toBe(false);expect(result.reasons).toContain(reason)
})
it('XAU rejects stale weekend prices even if choice and dossier agree',()=>{
 const v=structuredClone({p:launchPackage,d:dossier,f:facts});v.p.mark.choice='XAU_USD_MARKET_HOURS';v.p.mark.assetFeed=v.f.feeds[3].address
 v.d.dossier!.markOrNavSource.value=v.p.mark.choice;v.d.dossier!.marketHours.value='market_hours'
 expect(validateLaunch(v.p,v.d,v.f,now).reasons).toContain('xau_market_hours_unsupported')
 v.f.feeds[3].updatedAt=now-48*3600
 expect(validateLaunch(v.p,v.d,v.f,now).reasons).toContain('feed_stale_or_invalid')
})

it.each([86399,86400,90000,90001])('heartbeat age bound %s', maxAge=>{
 const p=structuredClone(launchPackage);p.mark.maxAge=maxAge
 const result=validateLaunch(p,dossier,facts,now)
 expect(result.ok).toBe(maxAge>=86400 && maxAge<=90000)
 if(maxAge<86400)expect(result.reasons).toContain('max_age_below_heartbeat')
 if(maxAge>90000)expect(result.reasons).toContain('max_age_exceeds_house_limit')
})
it.each([10800,90000])('accepts valid feed age %s', age=>{
 const f=structuredClone(facts);f.feeds[0].updatedAt=now-age;f.feeds[1].updatedAt=now-age
 expect(validateLaunch(launchPackage,dossier,f,now).ok).toBe(true)
})
