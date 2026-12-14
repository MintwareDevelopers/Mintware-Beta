import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { wrapperFixture } from './wrapper-fixtures'
import { buildOnboarding, packageFingerprint } from './build'
import { prepareWrapper, type WrapperEvidence } from './wrapper'

it('template C carries deployment, timelocked list, market, controls and fingerprint', async () => {
  const {intake,evidence} = await wrapperFixture()
  const p = await buildOnboarding(intake,evidence)
  expect(p.status, JSON.stringify(p.escalations)).toBe('ready_for_signoff')
  expect(p.template).toBe('C_issuer_wrapper')
  expect(p.wrapperPackage?.constructor[4]).toBe(false)
  expect(p.wrapperPackage?.issuerList.additionDelaySeconds).toBe(172800)
  expect(p.wrapperPackage?.market.asset).toBe('deployed wrapper')
  expect(p.wrapperPackage?.executable).toBe(false)
  expect(p.forkTest?.status).toBe('not_run')
  expect(p.monitoring?.checks.some(c => c.kind === 'wrapper_backing')).toBe(true)
  expect(packageFingerprint(p)).toBe(p.packageFingerprint)
})
it.each(['holdingRestricted', 'issuerMayRefuseTransfer'] as const)('rejects %s even with an issuer route', async field => {
  const {intake,evidence} = await wrapperFixture(); evidence.wrapper![field].value = true
  const p = await buildOnboarding(intake,evidence)
  expect(p.status).toBe('escalated'); expect(p.wrapperPackage).toBeUndefined()
})
it.each(['eligibleMintRedeem', 'wrapperCustody', 'issuerCommitment', 'expectedNonRebasing'] as const)('requires %s', async field => {
  const {intake,evidence} = await wrapperFixture(); evidence.wrapper![field].value = false
  expect((await buildOnboarding(intake,evidence)).status).toBe('escalated')
})
it('never accepts a holder restriction or unspecified eligibility as buy-only', async () => {
  for (const action of ['hold', undefined] as const) {
    const {intake,evidence} = await wrapperFixture()
    evidence.bundle.facts.push({factId:'hold-only', field:'eligibility', type:'eligible_holders', status:'stated', value:{who:'accredited_investors',only:true, ...(action ? {action} : {})}, citations:[]})
    const p = await buildOnboarding(intake,evidence)
    expect(p.escalations.some(e => e.reason.includes('holder_restriction'))).toBe(true)
  }
})
it('freeze opt-in requires cited underlying power; sources and identity bind the package', async () => {
  const {intake,evidence} = await wrapperFixture()
  const e = evidence.wrapper!
  const prepare = (raw:WrapperEvidence) => prepareWrapper(intake.chainId,intake.tokenAddresses[0],raw,evidence.sources)
  expect(prepare({...e,freezeEnabled:true}).constructor[4]).toBe(true)
  expect(() => prepare({...e,freezeEnabled:true,issuerFreezePower:{...e.issuerFreezePower,value:false}})).toThrow(/freeze/)
  expect(() => prepare({...e,controls:{...e.controls,freezeSelector:'0x00000000'}})).toThrow(/freeze/)
  expect(() => prepare({...e,holdingRestricted:{...e.holdingRestricted,citation:{...e.holdingRestricted.citation,quote:'invented evidence, not in source'}}})).toThrow(/unverified/)
  expect(() => prepare({...e,underlying:'0x'+'9'.repeat(40)})).toThrow(/identity/)
  expect(() => prepareWrapper(8453,intake.tokenAddresses[0],e,evidence.sources)).toThrow(/chain/)
})

it('operator fixture catalog exposes the template-C rehearsal', async () => {
  const {loadFixture} = await import('./fixtures')
  const {intake,evidence} = await loadFixture('synthetic-wrapper')
  expect(intake.assetId).toBe('synthetic-wrapper')
  expect((await buildOnboarding(intake,evidence)).wrapperPackage?.contract).toBe('MintwareRwaWrapper')
})

it('missing issuer commitment and mismatched compliance views escalate', async () => {
  const {intake,evidence} = await wrapperFixture()
  delete (evidence.wrapper as Partial<WrapperEvidence>).issuerCommitment
  expect((await buildOnboarding(intake,evidence)).status).toBe('escalated')
  const fresh = await wrapperFixture()
  fresh.evidence.wrapper!.compliance.type = 'none'
  expect((await buildOnboarding(fresh.intake,fresh.evidence)).status).toBe('escalated')
})
