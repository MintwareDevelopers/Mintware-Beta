import { afterEach, it, expect, vi } from 'vitest'
import { POST } from './route'
import { agenticChains } from '@/lib/agentic/chains'
const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('@/lib/agentic/monitor/run', () => ({ runMonitor: mocks.run }))
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })
const request = (token = 'secret') => new Request('https://example.test/api/agentic/monitor/run', { method: 'POST', headers: { authorization: `Bearer ${token}` } })
it('requires feature flag and exact configured bearer secret', async () => {
  expect((await POST(request())).status).toBe(404)
  vi.stubEnv('AGENTIC_MONITOR_ENABLED', 'true')
  expect((await POST(request())).status).toBe(401)
  vi.stubEnv('CRON_SECRET', 'secret')
  expect((await POST(request('bad'))).status).toBe(401)
  expect((await POST(request('secreX'))).status).toBe(401)
  expect((await POST(request('éééééé'))).status).toBe(401)
  expect((await POST(new Request('https://example.test/api/agentic/monitor/run', { method: 'POST', headers: { authorization: 'secret' } }))).status).toBe(401)
  expect(mocks.run).not.toHaveBeenCalled()
})
it('runs configured testnets only; no client-supplied snapshots or destinations', async () => {
  vi.stubEnv('AGENTIC_MONITOR_ENABLED', 'true'); vi.stubEnv('CRON_SECRET', 'secret'); mocks.run.mockResolvedValue({ findings: [] })
  expect((await POST(request())).status).toBe(200)
  expect(mocks.run.mock.calls).toEqual(Object.values(agenticChains).filter(c => c.kind === 'testnet').map(c => [c.chainId, true]))
  mocks.run.mockRejectedValueOnce(Error('secret RPC URL'))
  const response = await POST(request()); expect(response.status).toBe(503); expect(await response.text()).not.toContain('secret RPC URL')
})
