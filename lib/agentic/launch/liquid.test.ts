import { it, expect } from 'vitest'
import { launchPackage, dossier, facts, now } from '../../../evals/agentic/launch/fixtures'
import { validateLaunch } from './validate'
import { defaultLiquidFees } from './liquid'
import { LaunchPackageSchema } from './types'
const liquid = () => ({ ...structuredClone(launchPackage), poolMode: 'liquid' as const,
  pool: { ...launchPackage.pool, fee: 0x800000 }, liquidConfig: { ...defaultLiquidFees } })
it('accepts human-filled liquid settings through the existing review validator', () => {
  const p = LaunchPackageSchema.parse(liquid())
  const result = validateLaunch(p, dossier, facts, now)
  expect(result.reasons).toEqual([])
  expect(result.env).toMatchObject({ MARKET_HOOK: '<MINE_LIQUID_HOOK>' })
})
it.each([
  ['coreBandTicks', 1500], ['specBandTicks', 7001], ['towardFeePips', 3001],
  ['specFeePips', 50001], ['maxFeePips', 9999], ['maxMarkAge', 1],
  ['mevPipsPerGwei', 50001], ['mevCapPips', -1],
])('rejects invalid liquid %s', (field, value) => {
  const p = liquid(); Object.assign(p.liquidConfig, { [field]: value })
  expect(validateLaunch(p, dossier, facts, now).ok).toBe(false)
})
it('requires matching mode/config and dynamic fee', () => {
  expect(validateLaunch({ ...liquid(), poolMode: undefined }, dossier, facts, now).ok).toBe(false)
  expect(validateLaunch({ ...liquid(), liquidConfig: undefined }, dossier, facts, now).ok).toBe(false)
  const p=liquid(); p.pool.fee=3000; expect(validateLaunch(p,dossier,facts,now).ok).toBe(false)
})
