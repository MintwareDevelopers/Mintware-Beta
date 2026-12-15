import { expect, it } from 'vitest'
import { normalize } from './adapters'
import { errorClass } from './errors'
import { registry } from './registry'

const entry = registry.find(e => e.id === 'base-engine')!
const run = (reason: string) => normalize(entry, 'ops', {
  decisions: [{ action: 'none', mode: 'none', routing: 'escalate', reason, params: [] }], outcomes: [], snapshot: { errors: [] },
})
it('a depth refusal is a finished check, so resolved alerts can clear, but still escalates', () => {
  const result = run('rebalance_swap_exceeds_slippage')
  expect(result.complete).toBe(true)
  expect(result.conditions.some(c => c.key === 'rebalance_swap_exceeds_slippage' && c.type === 'escalation')).toBe(true)
})
it('a safety gate that stopped the check leaves it incomplete', () => {
  expect(run('pool_mark_deviation').complete).toBe(false)
})
it('names a reverted call instead of calling it unexpected', () => {
  expect(errorClass(Object.assign(new Error('x'), { cause: Object.assign(new Error('y'), { name: 'ExecutionRevertedError' }) }))).toBe('rpc_reverted')
})
