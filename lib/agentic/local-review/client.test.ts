import { afterEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({ session: vi.fn(), connect: vi.fn(), query: vi.fn(), end: vi.fn(), constructor: vi.fn() }))
vi.mock('./session', () => ({ localReviewSession: mock.session }))
vi.mock('pg', () => ({ default: { Client: class {
  constructor(options: unknown) { mock.constructor(options) }
  connect = mock.connect; query = mock.query; end = mock.end
} } }))
import { localReviewClient } from './client'
afterEach(() => vi.resetAllMocks())
it('does not connect without a validated local session', async () => {
  mock.session.mockResolvedValue(null)
  await expect(localReviewClient('evil.test')).rejects.toThrow('local_review_unavailable')
  expect(mock.constructor).not.toHaveBeenCalled()
})
it('fails closed before SET ROLE/RPC on a foreign database marker', async () => {
  mock.session.mockResolvedValue({ databaseUrl: 'postgresql://postgres:secret@127.0.0.1:55432/postgres', nonce: 'expected' })
  mock.query.mockResolvedValue({ rows: [{ nonce: 'other-database' }] })
  const result = await (await localReviewClient('localhost')).rpc('agentic_fact_access', {})
  expect(result.error).toBeInstanceOf(Error)
  expect(mock.query).toHaveBeenCalledTimes(1)
  expect(mock.end).toHaveBeenCalledOnce()
})
it('uses service role and bound parameters for the exact RPC', async () => {
  mock.session.mockResolvedValue({ databaseUrl: 'postgresql://postgres:secret@127.0.0.1:55432/postgres', nonce: 'expected' })
  mock.query.mockResolvedValueOnce({ rows: [{ nonce: 'expected' }] }).mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [{ value: { decisions: [] } }] })
  const result = await (await localReviewClient('localhost')).rpc('agentic_fact_access', { p_operation: 'queue', p_tenant: 'tenant', p_asset: 'asset', p_version: 1, p_actor: 'actor' })
  expect(mock.query).toHaveBeenNthCalledWith(2, 'SET ROLE service_role')
  expect(mock.query).toHaveBeenNthCalledWith(3, 'SELECT public.agentic_fact_access($1,$2,$3,$4,$5,$6,$7) AS value', ['queue', 'tenant', 'asset', 1, 'actor', null, null])
  expect(result).toEqual({ data: { decisions: [] }, error: null })
  expect(mock.end).toHaveBeenCalledOnce()
})
