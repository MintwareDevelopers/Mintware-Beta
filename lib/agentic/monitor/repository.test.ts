import { afterEach, it, expect, vi } from 'vitest'
import { monitorRpc, monitorAccess, readImpact } from './repository'
const mock = vi.hoisted(() => ({ create: vi.fn(), auth: vi.fn(), rpc: vi.fn() }))
vi.mock('@supabase/ssr', () => ({ createServerClient: mock.create }))
vi.mock('../access', () => ({ authenticateAssetActor: mock.auth }))
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })
it.each(['https://project.supabase.co', 'http://127.0.0.1.evil.test', 'http://user:password@localhost'])('refuses nonlocal or credential-bearing database %s', async url => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', url)
  await expect(monitorRpc('agentic_monitor_worker', {})).rejects.toThrow('local_monitor_database_required')
  expect(mock.create).not.toHaveBeenCalled()
})
it('authenticates actor freshly, checks local destination and rejects redirects', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture')
  mock.auth.mockResolvedValue(`0x${'a'.repeat(40)}`); mock.create.mockReturnValue({ rpc: mock.rpc }); mock.rpc.mockResolvedValue({ data: { findings: [], runs: [] }, error: null })
  const tenant = '00000000-0000-4000-8000-000000000001'
  expect(await monitorAccess({ accessToken: 'session', wallet: 'wallet' }, tenant)).toEqual({ findings: [], runs: [] })
  expect(mock.auth).toHaveBeenCalledWith('session', 'wallet')
  expect(mock.rpc).toHaveBeenCalledWith('agentic_monitor_access', expect.objectContaining({ p_tenant: tenant, p_actor: `0x${'a'.repeat(40)}` }))
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response())
  await mock.create.mock.calls[0][2].global.fetch('http://127.0.0.1:54321', {})
  expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:54321', { redirect: 'error' }); fetchMock.mockRestore()
  mock.auth.mockRejectedValueOnce(Error('unlinked')); await expect(monitorAccess({ accessToken: 'forged', wallet: 'wallet' }, tenant)).rejects.toThrow('unlinked')
})
it('monitoring disabled is explicit; enabled failures propagate rather than look healthy', async () => {
  const scope = { tenantId: '00000000-0000-4000-8000-000000000001', chainId: 1, assetId: 'asset' }
  expect(await readImpact(scope)).toEqual([])
  vi.stubEnv('AGENTIC_MONITOR_ENABLED', 'true'); vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://remote.test')
  await expect(readImpact(scope)).rejects.toThrow('local_monitor_database_required')
})
