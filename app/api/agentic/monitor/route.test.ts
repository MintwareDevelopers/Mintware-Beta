import { afterEach, it, expect, vi } from 'vitest'
import { POST } from './route'
const mocks = vi.hoisted(() => ({ access: vi.fn() }))
vi.mock('@/lib/agentic/monitor/repository', () => ({ monitorAccess: mocks.access }))
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })
const request = (body: unknown = { tenantId: '00000000-0000-4000-8000-000000000001' }, headers = {}) => new Request('https://example.test/api/agentic/monitor', { method: 'POST', headers: { origin: 'https://example.test', authorization: 'Bearer token', 'x-wallet-address': `0x${'a'.repeat(40)}`, ...headers }, body: JSON.stringify(body) })
it('flag, origin and authentication precede repository access', async () => {
  expect((await POST(request())).status).toBe(404)
  vi.stubEnv('AGENTIC_MONITOR_ENABLED', 'true')
  expect((await POST(request(undefined, { origin: 'https://attacker.test' }))).status).toBe(403)
  expect((await POST(request(undefined, { authorization: '' }))).status).toBe(401)
  expect(mocks.access).not.toHaveBeenCalled()
})
it('passes only credentials, tenant and a bounded ack note; database checks roles', async () => {
  vi.stubEnv('AGENTIC_MONITOR_ENABLED', 'true'); mocks.access.mockResolvedValue({ findings: [], runs: [] })
  const body = { tenantId: '00000000-0000-4000-8000-000000000001', id: '00000000-0000-4000-8000-000000000002', note: 'Investigating' }
  const response = await POST(request(body)); expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toContain('no-store')
  expect(mocks.access).toHaveBeenCalledWith({ accessToken: 'token', wallet: `0x${'a'.repeat(40)}` }, body.tenantId, body.id, body.note)
  expect((await POST(request({ ...body, actor: 'operator' }))).status).toBe(403)
  mocks.access.mockRejectedValueOnce(Error('SQL private details'))
  const denied = await POST(request(body)); expect(denied.status).toBe(403); expect(await denied.text()).not.toContain('SQL')
  expect((await POST(request({ ...body, note: 'x'.repeat(4096) }))).status).toBe(413)
})
