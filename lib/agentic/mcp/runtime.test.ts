import { afterEach, expect, it, vi } from 'vitest'
import { createRuntime } from './runtime'
import { chainIds, agenticChains } from '../chains'
import { fixture } from '../../../evals/agentic/journey/fixtures'
import type { Bundle } from './bundle'
const mocks = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn(), config: vi.fn() }))
vi.mock('pg', () => ({ default: { Pool: class {
  constructor(config: unknown) { mocks.config(config) }
  query = mocks.query
  end = mocks.end
} } }))
afterEach(() => vi.resetAllMocks())
it('reads only local Postgres in read-only sessions, requires an observed run and closes the pool', async () => {
  const asset = fixture().input.asset, chain = agenticChains[chainIds.baseSepolia]
  const bundle: Bundle = { label: 'test data', assets: [{ name: 'fixture', symbol: 'FIX', asset }], admissions: [],
    chains: [{ chainId: chain.chainId, rpcUrl: chain.rpcUrl, marketTrust: chain.marketTrust }],
    monitorDatabaseUrl: 'postgresql://reader:local@127.0.0.1:5432/agentic' }
  const runtime = createRuntime(bundle)
  expect(mocks.config).toHaveBeenCalledWith(expect.objectContaining({ host: '127.0.0.1', options: '-c default_transaction_read_only=on' }))
  mocks.query.mockResolvedValueOnce({ rows: [{ findings: [], observed: false }] })
  await expect(runtime.findings(asset.tenantId, chain.chainId)).rejects.toThrow('monitoring_unavailable')
  mocks.query.mockResolvedValueOnce({ rows: [{ findings: [], observed: true }] })
  expect(await runtime.findings(asset.tenantId, chain.chainId)).toEqual([])
  for (const [sql, args] of mocks.query.mock.calls) {
    expect(sql).toMatch(/^SELECT /)
    expect(sql).not.toMatch(/agentic_monitor_worker|INSERT|UPDATE|DELETE/)
    expect(args).toEqual([asset.tenantId, chain.chainId])
  }
  await runtime.close()
  expect(mocks.end).toHaveBeenCalledOnce()
})
