import cases from './scenarios.json'
import {snapshot,policy} from './fixtures'
import {decide} from '../../../lib/agentic/ops/decide'
import type {OpsSnapshot} from '../../../lib/agentic/ops/state'
import {sqrtAtTick,Q96} from '../../../lib/agentic/ops/math'
import type {Policy} from '../../../lib/agentic/ops/policy'
export function evaluate(){
 const results=cases.map(c=>{
  const p=c.policy==='missing'?null:{...policy,...typeof c.policy==='object'?c.policy:{}}
  const input={...structuredClone(snapshot),...c.patch} as OpsSnapshot
  if(c.patch.tick!==undefined){input.sqrtPriceX96=String(sqrtAtTick(c.patch.tick));input.spotQuote=String(10n**18n*Q96/BigInt(input.sqrtPriceX96)*Q96/BigInt(input.sqrtPriceX96))}
  const actual=decide(input,p as Policy|null)
  const passed=Object.entries(c.expected).every(([key,value])=>actual[0]?.[key as keyof typeof actual[0]]===value)&&actual.filter(d=>d.mode!=='none').length<=policy.maxActionsPerCycle
  return {name:c.name,passed,actual}
 })
 return {total:results.length,passed:results.filter(r=>r.passed).length,results}
}
