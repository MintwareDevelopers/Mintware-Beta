import { expect, it } from 'vitest'
import { snapshot } from '@/evals/agentic/ops/fixtures'
import { bandRemedy } from './band-remedy'
import { normalize } from '../supervisor/adapters'
import { registry } from '../supervisor/registry'

it.each([['800000000000000000', 0], ['1200000000000000000', 1]] as const)('prepares the right swap direction for spot %s', (spotQuote, input) => {
  const s = {...snapshot, spotQuote}
  const remedy = bandRemedy(s)!
  expect(remedy).toMatchObject({executable:false, inputToken:s.balances[input].token, targetQuote:s.markQuote,
    permittedQuote:{min:'950000000000000000',max:'1050000000000000000'}})
  const result = normalize(registry[0], 'ops', {snapshot:s, decisions:[{reason:'pool_mark_deviation',routing:'escalate'}]})
  expect(result.conditions).toContainEqual(expect.objectContaining({type:'prepared', operatorStep:remedy, expiresAt:s.timestamp*1000+900000}))
  expect(result.conditions.find(c=>c.type==='prepared')?.transaction).toBeUndefined()
})
it('does not prepare on a healthy, untrusted or unsupported market', () => {
  expect(bandRemedy(snapshot)).toBeNull()
  expect(bandRemedy({...snapshot, spotQuote:'1', chainId:46630})).toBeNull()
  expect(bandRemedy({...snapshot, spotQuote:'1', errors:['mark_unavailable']})).toBeNull()
  expect(bandRemedy({...snapshot, spotQuote:'1', admitted:false})).toBeNull()
})
