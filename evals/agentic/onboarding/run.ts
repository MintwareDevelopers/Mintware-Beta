import { wrapperFixture } from '../../../lib/agentic/onboarding/wrapper-fixtures'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadFixture } from '../../../lib/agentic/onboarding/fixtures'
import { buildOnboarding, packageFingerprint } from '../../../lib/agentic/onboarding/build'
import { router, question } from '../../../lib/agentic/onboarding/routing'
import { keys, type PolicyFact, type OnboardingPackage } from '../../../lib/agentic/onboarding/types'
import { selectTemplate } from '../../../lib/agentic/onboarding/select'
import { OnboardingStore } from '../../../lib/agentic/onboarding/store'
import { digest } from '../../../lib/agentic/ops/store'
import { validateLaunch } from '../../../lib/agentic/launch/validate'
import { testFork } from '../../../lib/agentic/onboarding/fork'

export async function evaluateOnboarding(withFork = false) {
  const passed: string[] = []
  const test = async (name: string, run: () => unknown | Promise<unknown>) => { await run(); passed.push(name) }
  const build = async (id: string) => { const {intake,evidence} = await loadFixture(id); return buildOnboarding(intake,evidence) }
  let paxg!: OnboardingPackage, martel!: OnboardingPackage
  await test('PAXG A: zero human steps before sign-off', async () => {
    paxg = await build('paxg'); assert.equal(paxg.template,'A_open_oracle'); assert.equal(paxg.status,'ready_for_signoff'); assert.equal(paxg.questions.length,0); assert.equal(paxg.escalations.length,0); assert.equal(paxg.operationsTasks.length,0)
    assert(paxg.routing.every(r => r.outcome === 'auto')); assert.equal(packageFingerprint(paxg),paxg.packageFingerprint)
  })
  await test('Synthetic land note B and engine-specific policy approvals', async () => {
    const p = await build('synthetic-land-note'); assert.equal(p.template,'B_permissioned_pool'); assert.equal(p.status,'ready_for_signoff'); assert.equal(p.questions.length,0)
    assert.equal(p.monitoring?.policies.length,2); assert.equal(p.monitoring?.live,false)
  })
  await test('MartelInvest: no address, transfer refusal, no stand-in fork', async () => {
    const {intake,evidence} = await loadFixture('martelinvest')
    martel = await buildOnboarding(intake,evidence,async () => {throw Error('must never deploy stand-in')})
    assert.equal(martel.status,'escalated'); assert(JSON.stringify(martel).includes('no token contract address in the documents')); assert(JSON.stringify(martel).includes('issuer may refuse any transfer')); assert(!martel.forkTest); assert.equal(martel.questions.length,0); assert(martel.questionNotice?.includes("this asset can't be onboarded as-is")); assert(martel.escalations.some(e=>e.reason==='issuer may refuse any transfer')); assert(!martel.escalations.some(e=>e.reason.includes('issuer_powers')))
  })
  await test('Genuinely unknown token address asks exactly one issuer question',async () => {
    const {intake,evidence}=await loadFixture('synthetic-land-note'); intake.tokenAddresses=[]; delete evidence.onchain
    const p=await buildOnboarding(intake,evidence)
    assert.equal(p.status,'needs_answers'); assert.equal(p.questions.length,1)
    assert.equal(p.questions[0].field,'token_address'); assert.equal(p.questions[0].type,'issuer_question')
  })
  await test('Launch preparation is an operations task and cannot be answered by issuer',async () => {
    const {intake,evidence}=await loadFixture('paxg'); delete evidence.proposal
    const p=await buildOnboarding(intake,evidence)
    assert.equal(p.questions.length,0); assert.equal(p.status,'needs_answers'); assert.equal(p.operationsTasks.length,1)
    assert.equal(p.operationsTasks[0].type,'operations_task'); assert(!/JSON|launch_settings/.test(p.operationsTasks[0].text))
    intake.answers=[{questionId:p.operationsTasks[0].id,intakeFingerprint:p.intakeFingerprint,value:'{}'}]
    const answered=await buildOnboarding(intake,evidence); assert.equal(answered.status,'escalated')
    assert(!answered.profile.policyFacts.some(f=>f.field==='launch_settings' && f.provenance==='issuer_answer'))
  })
  await test('Document statements outside template vocabulary stay answered',async () => {
    const {intake,evidence}=await loadFixture('martelinvest')
    evidence.bundle.facts=evidence.bundle.facts.filter(f=>f.type!=='issuer_powers')
    const p=await buildOnboarding(intake,evidence)
    assert.equal(p.status,'escalated'); assert.equal(p.questions.length,0)
    for(const field of ['transfer_policy','price_policy']) {
      assert.equal(p.profile.policyFacts.find(f=>f.field===field)?.status,'verified')
      assert(!p.questions.some(q=>q.field===field))
    }
  })
  await test('Unverified document statement escalates without asking again',async () => {
    const {intake,evidence}=await loadFixture('paxg'); evidence.extraction.claim.citations=[]
    const p=await buildOnboarding(intake,evidence)
    assert.equal(p.status,'escalated'); assert.equal(p.questions.length,0)
    assert.equal(p.profile.policyFacts.find(f=>f.field==='claim')?.status,'stated')
  })
  await test('Lookalike gold escalates identity',async () => {const p = await build('lookalike-gold'); assert.equal(p.status,'escalated'); assert(p.escalations.some(e=>e.step==='identity'))})
  await test('Token address answer re-routes but cannot remove transfer refusal',async () => {
    const q = question('token_address',martel.intakeFingerprint,martel.chainId)
    const {intake,evidence} = await loadFixture('martelinvest',[{questionId:q.id,intakeFingerprint:q.intakeFingerprint,value:'0x1111111111111111111111111111111111111111'}])
    const p = await buildOnboarding(intake,evidence); assert.equal(p.status,'escalated'); assert(!p.questions.some(q=>q.field==='token_address')); assert(p.escalations.some(e=>e.reason.includes('issuer may refuse any transfer')))
    const f = p.profile.policyFacts.find(f=>f.field==='token_address')!; assert.equal(f.provenance,'issuer_answer'); assert.equal(f.reviewed,true); assert.deepEqual(f.evidence,[]); assert.equal(f.label,'stated by issuer')
  })
  await test('Stale answer ignored',async () => {
    const q=question('token_address',martel.intakeFingerprint,martel.chainId), {intake,evidence}=await loadFixture('martelinvest',[{questionId:q.id,intakeFingerprint:'0'.repeat(64),value:'freely_transferable'}]); const p=await buildOnboarding(intake,evidence)
    assert.equal(p.questions.length,0); assert(p.profile.notices.some(n=>n.includes('Ignored stale answer'))); assert(!p.profile.policyFacts.some(f=>f.provenance==='issuer_answer'))
  })
  await test('Sixth question escalates',() => {
    const r=router('0'.repeat(64),8453)
    for(const field of keys) r.fact('profile',{factId:field,field,status:'unknown',value:null,evidence:[],reviewed:false,provenance:'document'})
    assert.equal(r.questions.length,5); assert(r.escalations.some(e=>e.reason.includes('More than five')))
  })
  await test('Unreviewed VERIFIED identity is auto; unverified identity never auto',async () => {
    assert.equal(paxg.profile.policyFacts.find(f=>f.field==='token_address')!.reviewed,false)
    assert(paxg.routing.some(r=>r.step==='identity'&&r.outcome==='auto'))
    const {intake,evidence}=await loadFixture('paxg'); delete evidence.onchain
    const p=await buildOnboarding(intake,evidence); assert.notEqual(p.status,'ready_for_signoff'); assert.equal(p.questions.length,0); assert(p.operationsTasks.some(q=>q.field==='token_address'))
  })
  await test('Template A without configured feed refused on second chain',() => {assert.equal(selectTemplate(46630,paxg.profile.policyFacts,[]).template,'escalate')})
  await test('Blocking conflict never auto-routes',async () => {
    const {intake,evidence}=await loadFixture('paxg'); evidence.extraction.transferRestrictions.status='conflicting'
    const p=await buildOnboarding(intake,evidence); assert.equal(p.status,'escalated'); assert(p.escalations.some(e=>e.reason.includes('Conflicting blocking fact'))); assert.equal(p.questions.length,0)
  })
  await test('Conflicting statements show both sides and cannot be answered away',async () => {
    const {intake,evidence}=await loadFixture('paxg')
    evidence.extraction.claim={status:'conflicting',value:'Documents disagree on the legal claim',citations:[
      {sourceId:evidence.sources[0].sourceId,page:1,quote:'Holders own secured debt issued against the underlying asset.'},
      {sourceId:evidence.sources[0].sourceId,page:1,quote:'Holders own equity shares in the underlying asset instead.'},
    ]}
    const p=await buildOnboarding(intake,evidence)
    assert.equal(p.questions.length,0); assert.equal(p.status,'escalated')
    assert(p.escalations.some(e=>e.reason.includes('secured debt') && e.reason.includes('equity shares')))
    intake.answers=[{questionId:question('claim',p.intakeFingerprint,p.chainId).id,intakeFingerprint:p.intakeFingerprint,value:'secured debt'}]
    const answered=await buildOnboarding(intake,evidence)
    assert.equal(answered.profile.policyFacts.find(f=>f.field==='claim')?.status,'conflicting')
  })
  await test('On-chain identity cannot be overridden by an answer',async () => {
    const {intake,evidence}=await loadFixture('paxg'); intake.answers=[{questionId:question('token_address',paxg.intakeFingerprint,8453).id,intakeFingerprint:paxg.intakeFingerprint,value:'0x1111111111111111111111111111111111111111'}]
    const p=await buildOnboarding(intake,evidence); assert.equal(p.status,'escalated'); assert(!p.profile.policyFacts.some(f=>f.provenance==='issuer_answer'))
  })
  await test('Unknown proxy implementation escalates',async () => {
    const {intake,evidence}=await loadFixture('paxg'); evidence.onchain!.probes.implementation='0x'+'1'.repeat(64)
    assert.equal((await buildOnboarding(intake,evidence)).status,'escalated')
  })
  await test('Decimals versus documents mismatch escalates',async () => {
    const {intake,evidence}=await loadFixture('paxg'); evidence.onchain!.decimals=6
    const p=await buildOnboarding(intake,evidence); assert(p.escalations.some(e=>e.reason.includes('decimals mismatch')))
  })
  await test('Failed fork test escalates',async () => {
    const {intake,evidence}=await loadFixture('paxg'); const p=await buildOnboarding(intake,evidence,async p=>({status:'failed',reason:'simulation reverted',chainId:p.chainId,launchFingerprint:digest(p),evidence:[]}))
    assert.equal(p.status,'escalated'); assert(p.escalations.some(e=>e.reason.includes('Failed fork')))
  })
  await test('Fork result for different package refused',async () => {
    const {intake,evidence}=await loadFixture('paxg'); assert.equal((await buildOnboarding(intake,evidence,async p=>({status:'passed',reason:'wrong package',chainId:p.chainId,launchFingerprint:'0'.repeat(64),evidence:[]}))).status,'escalated')
  })
  await test('Mismatched source snapshots refused',async () => {
    const {intake,evidence}=await loadFixture('paxg'); intake.documents[0].contentHash='0x'+'0'.repeat(64)
    await assert.rejects(()=>buildOnboarding(intake,evidence),/intake_source_mismatch/)
  })
  await test('Untrusted policy document refused',async () => {
    const {intake,evidence}=await loadFixture('paxg'); evidence.sources[0].trust='injected'; evidence.bundle.sources[0].trust='injected'
    assert.equal((await buildOnboarding(intake,evidence)).status,'escalated')
  })
  await test('Invalid settings are not repaired',async () => {
    const {intake,evidence}=await loadFixture('paxg'); if(evidence.proposal?.engineKind==='hookless') evidence.proposal.principalCap='999999999999999'
    assert.equal((await buildOnboarding(intake,evidence)).status,'escalated')
  })
  await test('C wrapper selected for issuer-cooperative route',() => {
    const facts: PolicyFact[]=structuredClone(paxg.profile.policyFacts); facts.find(f=>f.field==='transfer_policy')!.value='issuer_wrapper'
    const p=selectTemplate(8453,facts,[],true); assert.equal(p.template,'C_issuer_wrapper'); assert(p.templateReasons.some(r => r.includes('Issuer-cooperative')))
  })
  await test('C wrapper: verified deployment, list, market and default freeze off',async () => {
    const {intake,evidence}=await wrapperFixture(); const p=await buildOnboarding(intake,evidence)
    assert.equal(p.status,'ready_for_signoff'); assert.equal(p.wrapperPackage?.constructor[4],false)
    assert.equal(p.wrapperPackage?.issuerList.additionDelaySeconds,172800); assert.equal(p.wrapperPackage?.market.asset,'deployed wrapper')
    assert.equal(p.forkTest?.status,'not_run'); assert.equal(p.executable,false)
  })
  for (const field of ['holdingRestricted','issuerMayRefuseTransfer'] as const) await test(`C wrapper refuses ${field}`,async () => {
    const {intake,evidence}=await wrapperFixture(); evidence.wrapper![field].value=true
    const p=await buildOnboarding(intake,evidence); assert.equal(p.status,'escalated'); assert.equal(p.wrapperPackage,undefined)
  })
  await test('C wrapper missing route escalates',async () => {
    const {intake,evidence}=await wrapperFixture(); evidence.wrapper!.eligibleMintRedeem.value=false
    assert.equal((await buildOnboarding(intake,evidence)).status,'escalated')
  })
  for (const field of ['issuerCommitment','expectedNonRebasing'] as const) await test(`C wrapper requires ${field}`,async () => {
    const {intake,evidence}=await wrapperFixture(); evidence.wrapper![field].value=false
    assert.equal((await buildOnboarding(intake,evidence)).status,'escalated')
  })
  await test('Default launch validator still requires published approval',async()=>{
    const {evidence}=await loadFixture('synthetic-land-note'); const d=structuredClone(evidence.dossier!); d.status='draft';d.review=null;d.evidence.forEach(e=>{e.review=null})
    assert.equal(validateLaunch(evidence.proposal,d,evidence.launchFacts!,evidence.now).ok,false)
    assert.equal(validateLaunch(evidence.proposal,d,evidence.launchFacts!,evidence.now,'pre_signoff').ok,true)
  })
  await test('A missing legal claim can be answered without a forged quote',async()=>{
    const {intake,evidence}=await loadFixture('synthetic-land-note');evidence.extraction.claim={status:'unknown',value:null,citations:[]}
    const initial=await buildOnboarding(intake,evidence),q=initial.questions.find(q=>q.field==='claim')!
    assert(q);intake.answers=[{questionId:q.id,intakeFingerprint:q.intakeFingerprint,value:'Issuer-stated secured debt claim'}]
    const final=await buildOnboarding(intake,evidence);assert.equal(final.status,'ready_for_signoff');assert.equal(final.profile.policyFacts.find(f=>f.field==='claim')!.provenance,'issuer_answer')
  })
  await test('Duplicate answers are refused',async()=>{
    const {intake,evidence}=await loadFixture('martelinvest');const q=question('token_address',martel.intakeFingerprint,martel.chainId),a={questionId:q.id,intakeFingerprint:q.intakeFingerprint,value:'0x1111111111111111111111111111111111111111'}
    intake.answers=[a,a];const p=await buildOnboarding(intake,evidence);assert(p.escalations.some(e=>e.reason.includes('unasked question')))
  })
  await test('Non-blocking unknowns create notes, not questions',()=> {assert(paxg.profile.notices.length);assert.equal(paxg.questions.length,0)})
  const dir=await mkdtemp(join(tmpdir(),'t17-approval-')), store=new OnboardingStore(dir)
  try {
    await store.save(paxg)
    await test('Approval of stale package refused',async()=>{await assert.rejects(()=>store.decide('paxg',{action:'approve',packageFingerprint:'0'.repeat(64)},'reviewer'),/stale_package/)})
    await test('Return requires a reason',async()=>{await assert.rejects(()=>store.decide('paxg',{action:'return',packageFingerprint:paxg.packageFingerprint,reason:'  '},'reviewer'))})
    await test('Tampered package cannot be saved',async()=>{await assert.rejects(()=>store.save({...paxg,status:'escalated'}),/fingerprint_mismatch/)})
    await test('One append-only sign-off, no duplicate decision',async()=>{
      const result=await store.decide('paxg',{action:'approve',packageFingerprint:paxg.packageFingerprint},'reviewer'); assert.equal(result.decisions.length,1)
      await assert.rejects(()=>store.decide('paxg',{action:'return',packageFingerprint:paxg.packageFingerprint,reason:'try again'},'reviewer'),/already_decided/)
    })
    await test('Blocked package cannot be approved',async()=>{await store.save(martel);await assert.rejects(()=>store.decide('martelinvest',{action:'approve',packageFingerprint:martel.packageFingerprint},'reviewer'),/not_ready/)})
    await test('Return is preserved with fingerprint and reason',async()=>{const p=await store.decide('martelinvest',{action:'return',packageFingerprint:martel.packageFingerprint,reason:'Resolve transfer refusal'},'reviewer');assert.equal(p.decisions[0].reason,'Resolve transfer refusal')})
  } finally {await rm(dir,{recursive:true,force:true})}
  let forkResult
  if(withFork){const {intake,evidence}=await loadFixture('paxg');const p=await buildOnboarding(intake,evidence,p=>testFork(p,evidence));forkResult=p.forkTest;assert.notEqual(forkResult?.status,'failed',forkResult?.reason);if(forkResult?.status==='passed')assert.equal(p.status,'ready_for_signoff')}
  return {pass:true,cases:passed.length,passed,fork:forkResult,costMicrousd:0}
}
