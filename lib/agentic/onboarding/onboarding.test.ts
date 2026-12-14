import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { evaluateOnboarding } from '../../../evals/agentic/onboarding/run'
it('onboarding golden and adversarial cases', async () => {
  const report = await evaluateOnboarding()
  expect(report.pass).toBe(true)
  expect(report.cases).toBeGreaterThanOrEqual(25)
}, 30000)

it('suppresses operations tasks for an asset that cannot be onboarded as-is', async () => {
  const { loadFixture } = await import('./fixtures')
  const { buildOnboarding } = await import('./build')
  const { intake, evidence } = await loadFixture('martelinvest')
  const result = await buildOnboarding(intake, evidence)
  expect(result.status).toBe('escalated')
  expect(result.operationsTasks).toEqual([])
  expect(result.questions).toEqual([])
  expect(result.routing.some((entry) => entry.outcome === 'ask')).toBe(false)
  expect(result.escalations.length).toBeGreaterThan(0)
})

it('template A binds the pool choice to the proposed liquid package', async () => {
  const { loadFixture } = await import('./fixtures')
  const { buildOnboarding } = await import('./build')
  const { defaultLiquidFees } = await import('../launch/liquid')
  const { intake, evidence } = await loadFixture('paxg')
  intake.poolChoice = 'liquid'
  const mismatch = await buildOnboarding(intake, evidence)
  expect(mismatch.escalations.some(e => e.reason.includes('selected template'))).toBe(true)
  if (evidence.proposal?.engineKind !== 'hookless') throw Error('fixture kind')
  evidence.proposal.poolMode = 'liquid'
  evidence.proposal.pool.fee = 0x800000
  evidence.proposal.liquidConfig = { ...defaultLiquidFees }
  const result = await buildOnboarding(intake, evidence)
  expect(result.template).toBe('A_open_oracle')
  expect(result.templateReasons.join(' ')).toContain('Our own pool with liquid mode')
  expect(result.launchPackage).toMatchObject({poolMode:'liquid'})
  expect(result.status).toBe('ready_for_signoff')
})
