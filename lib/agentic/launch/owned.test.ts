import { describe, expect, it } from 'vitest'
import { landPackage, landDossier, landFacts, landGoldenCases, landRationale, now, policy } from '../../../evals/agentic/launch/land-note'
import { validateLaunch } from './validate'
import { proposeLaunch } from './propose'
import { LaunchPackageSchema } from './types'
import { launchFixtureProvider } from '../modelGateway'
import type { AssetVersion } from '../domain'
import { ownedDisclosures } from './owned'
import fixture from '../../../contracts-v4/test/fork/AgenticLandNoteOwnedPool.json'
const copy = () => structuredClone({p:landPackage,d:landDossier,f:landFacts})
type Fixture = ReturnType<typeof copy>
describe('permissioned land note',()=>{
 for(const c of landGoldenCases) it(c.name,async()=>{
  const r=await proposeLaunch(c.dossier as AssetVersion,landFacts,launchFixtureProvider({package:c.package,rationale:landRationale}),now)
  expect(r.ok).toBe(c.expected.length===0);expect(r.reasons).toEqual(expect.arrayContaining(c.expected))
 })
 it('human-filled package validates without a provider',async()=>{
  expect(validateLaunch(LaunchPackageSchema.parse(landPackage),landDossier,landFacts,now).ok).toBe(true)
  expect((await proposeLaunch(landDossier,landFacts)).reasons).toContain('provider_unavailable')
 })
 it('fork fixture is the exact validated package and dossier',()=>{
  expect(fixture.package).toEqual(landPackage);expect(fixture.dossier).toEqual(landDossier)
 })
 it('returns invalid proposals unchanged',async()=>{
  const proposal={package:{...landPackage,hookConfig:{...landPackage.hookConfig,maxAppraisalAge:30*86400}},rationale:landRationale}
  const r=await proposeLaunch(landDossier,landFacts,launchFixtureProvider(proposal),now)
  expect(r.ok).toBe(false);expect(r.proposal).toEqual(proposal)
 })
 it('includes every required reviewer disclosure',()=>{expect(ownedDisclosures).toHaveLength(5)})
 it('unknown redemption requires and accepts secondary-only',()=>{
  const v=copy();v.d.dossier!.redemption.status='unknown';v.d.dossier!.redemption.value=null
  expect(validateLaunch(v.p,v.d,v.f,now).reasons).toContain('secondary_only_disclosure_required')
  v.p.exitMode='secondary_only';expect(validateLaunch(v.p,v.d,v.f,now).ok).toBe(true)
 })
 it.each([90*86400,Math.floor(90*86400*1.15)])('accepts cadence edge %s',age=>{
  const v=copy();v.p.hookConfig.maxAppraisalAge=age;expect(validateLaunch(v.p,v.d,v.f,now).ok).toBe(true)
 })
})
const cases:[string,string,(v:Fixture)=>void][]=[
 ['zero core','package_schema_invalid',v=>{v.p.hookConfig.coreBandTicks=0}],
 ['zero step','package_schema_invalid',v=>{v.p.hookConfig.maxStepTicks=0}],
 ['zero grace','package_schema_invalid',v=>{v.p.hookConfig.oracleGraceSecs=0}],
 ['negative fee','package_schema_invalid',v=>{v.p.hookConfig.coreFeePips=-1}],
 ['uint32 interval','package_schema_invalid',v=>{v.p.hookConfig.minUpdateInterval=2**32}],
 ['core beyond spec','hook_constants_invalid',v=>{v.p.hookConfig.coreBandTicks=1501}],
 ['spec ceiling','hook_constants_invalid',v=>{v.p.hookConfig.specBandTicks=7001}],
 ['core fee ceiling','hook_constants_invalid',v=>{v.p.hookConfig.coreFeePips=50001}],
 ['spec fee ceiling','hook_constants_invalid',v=>{v.p.hookConfig.specFeePips=50001}],
 ['fee ordering','hook_constants_invalid',v=>{v.p.hookConfig.coreFeePips=10001}],
 ['age ceiling','hook_constants_invalid',v=>{v.p.hookConfig.maxAppraisalAge=400*86400+1}],
 ['grace ceiling','hook_constants_invalid',v=>{v.p.hookConfig.oracleGraceSecs=400*86400+1}],
 ['step beyond band','appraisal_movement_exceeds_band',v=>{v.p.hookConfig.maxStepTicks=1501}],
 ['drift beyond band','appraisal_movement_exceeds_band',v=>{v.p.hookConfig.maxDriftTicksPerDay=1501}],
 ['drift below step','appraisal_movement_exceeds_band',v=>{v.p.hookConfig.maxDriftTicksPerDay=499}],
 ['age above cadence margin','appraisal_age_cadence_mismatch',v=>{v.p.hookConfig.maxAppraisalAge=Math.floor(90*86400*1.15)+1}],
 ['age below cadence','appraisal_age_cadence_mismatch',v=>{v.p.hookConfig.maxAppraisalAge=90*86400-1}],
 ['unknown cadence','appraisal_policy_unresolved',v=>{v.d.dossier!.markOrNavSource.status='unknown'}],
 ['malformed cadence','appraisal_policy_unresolved',v=>{v.d.dossier!.markOrNavSource.value='quarterly maybe'}],
 ['interval too long','update_interval_exceeds_cadence',v=>{v.p.hookConfig.minUpdateInterval=91*86400}],
 ['grace below redemption','exit_grace_too_short',v=>{v.p.hookConfig.oracleGraceSecs=90*86400-1}],
 ['claim conflict','claim_not_reviewed_stated',v=>{v.d.dossier!.claim.status='conflicting'}],
 ['backing unknown','backing_not_reviewed_stated',v=>{v.d.dossier!.backing.status='unknown'}],
 ['eligibility conflict','eligibility_not_reviewed_stated',v=>{v.d.dossier!.eligibility.status='conflicting'}],
 ['restrictions unknown','transferRestrictions_not_reviewed_stated',v=>{v.d.dossier!.transferRestrictions.status='unknown'}],
 ['no citations','claim_not_reviewed_stated',v=>{v.d.dossier!.claim.citations=[]}],
 ['blocking T1.1 identity','dossier_schema_invalid',v=>{v.d.issues=[{code:'token_identity_mismatch',blocking:true,detail:'lookalike'}]}],
 ['wrong property','dossier_token_identity_mismatch',v=>{v.p.permissions.propertyToken=v.p.quote.address}],
 ['wrong asset chain','dossier_token_identity_mismatch',v=>{v.p.asset.chainId=46630}],
 ['unsupported chain','owned_launch_chain_unsupported',v=>{v.p.chainId=46630}],
 ['no code','token_onchain_mismatch',v=>{v.f.tokens[0].code=false}],
 ['wrong token decimals','token_onchain_mismatch',v=>{v.f.tokens[0].decimals=6}],
 ['wrong quote','token_not_allowlisted',v=>{v.p.quote.address=v.p.asset.address}],
 ['manager code missing','pool_manager_mismatch',v=>{v.f.poolManagerCode=false}],
 ['unknown factory','factory_not_admitted',v=>{v.p.permissions.factory=v.p.asset.address}],
 ['unverified adapter','adapter_binding_invalid',v=>{v.p.permissions.adapter=v.p.asset.address}],
 ['missing checker','checker_onchain_mismatch',v=>{v.f.permissions!.checkerCode=false}],
 ['wrong issuer checker','issuer_checker_mismatch',v=>{v.p.permissions.allowlistChecker=v.p.asset.address}],
 ['wrong report hash','appraisal_report_mismatch',v=>{v.p.initialAppraisal.reportHash=`0x${'2'.repeat(64)}`}],
 ['wrong report item','appraisal_report_mismatch',v=>{v.p.initialAppraisal.reportEvidenceId='fixture'}],
 ['unreviewed report','appraisal_report_mismatch',v=>{v.d.evidence[1].review=null}],
 ['future appraisal','appraisal_observation_invalid',v=>{v.p.initialAppraisal.observedAt=now+1}],
 ['rejuvenated appraisal','appraisal_observation_invalid',v=>{v.p.initialAppraisal.observedAt=now}],
 ['stale facts','facts_chain_or_freshness_invalid',v=>{v.f.timestamp-=61}],
 ['cross-chain facts','facts_chain_or_freshness_invalid',v=>{v.f.chainId=8453}],
 ['expired evidence','dossier_evidence_expired_or_future',v=>{v.d.evidence[1].expiresAt='2026-12-10T11:59:59Z'}],
 ['draft dossier','dossier_not_published',v=>{v.d.status='draft'}],
 ['excessive cap','caps_outside_house_limits',v=>{v.p.caps.principalCap='100000000001'}],
 ['minimum below unit','caps_outside_house_limits',v=>{v.p.caps.minimumInitialContribution='1'}],
 ['minimum exceeds cap','caps_outside_house_limits',v=>{v.p.caps.minimumInitialContribution='100000000001'}],
 ['model keeper','package_schema_invalid',v=>{Object.assign(v.p.roles,{keeper:v.p.asset.address})}],
 ['unknown redemption timing','redemption_policy_unresolved',v=>{v.d.dossier!.markOrNavSource.value=JSON.stringify({...policy,exitProcessingSecs:null})}],
]
for(const [name,reason,mutate] of cases) it(name,()=>{
 const v=copy();mutate(v);const r=validateLaunch(v.p,v.d,v.f,now);expect(r.ok).toBe(false);expect(r.reasons).toContain(reason)
})

it('passes reviewed volatility and cadence guidance through the fixture gateway boundary',async()=>{
 const {launchGuidance}=await import('./propose')
 for(const [volatilityClass,band] of [['low','300/1000'],['medium','500/1500'],['high','1000/3000']]){
  const d=structuredClone(landDossier);d.dossier!.markOrNavSource.value=JSON.stringify({...policy,volatilityClass})
  expect(launchGuidance(d)).toContain(band);expect(launchGuidance(d)).toContain(String(policy.valuationCadenceSecs))
 }
})
it('rejects contradictory documented redemption timing',()=>{
 const v=copy();v.d.dossier!.redemption.value='exit_processing_secs:15552000'
 expect(validateLaunch(v.p,v.d,v.f,now).reasons).toContain('redemption_policy_unresolved')
})

it('binds proposed price to the reviewed appraisal policy',()=>{
 const v=copy();v.p.initialAppraisal.priceQuoteAtomic='200000000'
 expect(validateLaunch(v.p,v.d,v.f,now).reasons).toContain('appraisal_price_report_mismatch')
})
it('factory creation and existing adapters require chain admission and verification',async()=>{
 const {agenticChains}=await import('../chains');const cfg=agenticChains[84532].ownedLaunch!
 const original={...cfg}
 try {
  cfg.allowCreateFactory=false
  expect(validateLaunch(landPackage,landDossier,landFacts,now).reasons).toContain('factory_not_admitted')
  const v=copy();v.p.permissions.factory='0x4444444444444444444444444444444444444444';v.p.permissions.adapter='0x5555555555555555555555555555555555555555'
  cfg.factories=[v.p.permissions.factory as `0x${string}`]
  Object.assign(v.f.permissions!,{adapter:v.p.permissions.adapter,factory:v.p.permissions.factory,property:v.p.asset.address,adapterVerified:true})
  expect(validateLaunch(v.p,v.d,v.f,now).ok).toBe(true)
  v.f.permissions!.property=v.p.quote.address
  expect(validateLaunch(v.p,v.d,v.f,now).reasons).toContain('adapter_binding_invalid')
 } finally {Object.assign(cfg,original)}
})
