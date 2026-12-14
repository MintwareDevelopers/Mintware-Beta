import { it, expect } from 'vitest'
import { chainIds } from '../chains'
import { check, checkKey, impacts, type StoredFinding } from './checks'
import { scenarios, snapshot } from '../../../evals/agentic/monitor/fixtures'
import { evaluate } from '../../../evals/agentic/monitor/run'
it.each(scenarios)('$name', s => expect(check(s.snapshot).map(f => `${f.reason}:${f.severity}:${f.route.join(',')}`)).toEqual(s.expected))
it('offline eval passes every scenario', () => expect(evaluate().passed).toBe(scenarios.length))
it('checks the integer floor, strict 80% boundary and exact band boundary', () => {
  for (const [spot, expected] of [['1040', undefined], ['1041', 'near_band_edge'], ['1050', 'near_band_edge'], ['1051', 'out_of_band']]) {
    expect(check(snapshot('pool_band', { spot, mark: '1000', bandBps: 500 }))[0]?.reason).toBe(expected)
  }
})
it('invalid inputs cannot resolve; chain namespaces and wallet isolation', () => {
  expect(() => check(snapshot('pool_band', { spot: '1', mark: '0', bandBps: 500 }))).toThrow()
  expect(() => check(snapshot('appraisal', { appraisedAt: Number.MAX_SAFE_INTEGER, maxAge: 1, grace: 1 }))).toThrow()
  const s = scenarios.find(s => s.name === 'paused')!.snapshot
  expect(checkKey(s)).not.toBe(checkKey({ ...s, chainId: chainIds.robinhoodTestnet }))
  const f: StoredFinding = { ...check(s)[0], id: 'id', firstSeen: 1, lastSeen: 4, lastCriticalAt: 3, status: 'acknowledged', subject: { ...s.subject, wallet: 'one' } }
  expect(impacts([f], { chainId: s.chainId, assetId: 'gold', wallet: 'two' })).toEqual([])
  expect(impacts([{ ...f, subject: { type: 'asset', id: 'other', assetId: 'other' } }], { chainId: s.chainId, assetId: 'gold' })).toEqual([])
  expect(impacts([f], { chainId: s.chainId, assetId: 'gold', wallet: 'one' })).toEqual([f])
  expect(impacts([{ ...f, status: 'resolved' }], { chainId: s.chainId, assetId: 'gold', wallet: 'one' }, 2)).toHaveLength(1)
})

it('reports unavailable state as unknown when identity fails; never invents activation', () => {
  expect(check(snapshot('market_state', { paused: null, activated: null, changes: ['codeHash'] }))[0].severity).toBe('critical')
  expect(() => check(snapshot('market_state', { paused: null, activated: null, changes: [] }))).toThrow('market_state_unavailable')
})
