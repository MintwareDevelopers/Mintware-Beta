import { it, expect } from 'vitest'
import { rehearse } from '../../../scripts/agentic/golive-rehearse'
it.skipIf(process.env.AGENTIC_GOLIVE_FORK!=='true')('T42 two-chain owner pack rehearsal (serial, local sends only)',async context=>{
  const result=await rehearse()
  if(result.status==='not run in sandbox'){console.warn(result.reason);context.skip('not run in sandbox');return}
  // Missing signable governance is not a success or an environment skip.
  expect(result.status,result.reason).toBe('passed')
},1200000)
