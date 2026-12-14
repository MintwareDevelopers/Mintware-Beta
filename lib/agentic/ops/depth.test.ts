import { it, expect } from 'vitest'
import { snapshot, policy } from '@/evals/agentic/ops/fixtures'
import cases from '@/evals/agentic/ops/scenarios.json'
import { decide, value } from './decide'
import type { OpsSnapshot } from './state'
it('finds the largest quote-atomic fitting deployment and respects the minimum',()=>{
  const c=cases.find(c=>c.name==='Robinhood recorded depth sizes deployment to fit')!
  const input={...snapshot,...c.patch} as OpsSnapshot
  const p={...policy,minimumDeployQuote:'1000000',harvestThresholdQuote:'10000'}
  const d=decide(input,p)[0]
  expect(d.action).toBe('deployLiquidity')
  const fitting=BigInt(String(d.evidence.fittingQuote))
  expect(fitting).toBeGreaterThanOrEqual(BigInt(p.minimumDeployQuote))
  expect(decide(input,p,fitting)[0].action).toBe('deployLiquidity')
  expect(decide(input,p,fitting+1n)[0].reason).toBe('rebalance_swap_exceeds_slippage')
  const tooLarge=decide(input,{...p,minimumDeployQuote:String(fitting+1n)})[0]
  expect(tooLarge.reason).toBe('rebalance_swap_exceeds_slippage')
  expect(BigInt(String(tooLarge.evidence.depthShortfallQuote))).toBeGreaterThan(0n)
  const actual = value(input,0,BigInt(String(d.params[0]))) + value(input,1,BigInt(String(d.params[1])))
  expect(actual).toBeGreaterThanOrEqual(BigInt(p.minimumDeployQuote))
  // The budget can round down during recalls: the actual amount must meet the floor.
  expect(decide(input,{...p,minimumDeployQuote:String(actual+1n)})[0].mode).toBe('none')
})
