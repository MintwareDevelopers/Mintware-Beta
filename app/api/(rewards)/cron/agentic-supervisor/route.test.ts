import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const {rpc, skill} = vi.hoisted(() => ({rpc: vi.fn(), skill: vi.fn()}))
vi.mock('@/lib/web2/supabase', () => ({getServiceClient: () => {rpc(); throw Error('SECRET credential')}}))
vi.mock('@/lib/agentic/supervisor/adapters', async original => ({...await original<object>(), runSkill: skill}))
import { GET } from './route'
function request(token = 'test-secret') { return new NextRequest('http://localhost/api/cron/agentic-supervisor', {headers: {authorization: `Bearer ${token}`}}) }
beforeEach(() => {vi.stubEnv('CRON_SECRET', 'test-secret'); vi.stubEnv('AGENTIC_RUNNER_ENABLED', 'true'); vi.stubEnv('AGENTIC_STORE', 'supabase'); vi.clearAllMocks()})
afterEach(() => {vi.unstubAllEnvs(); vi.restoreAllMocks()})
it.each(['off', 'local', 'bearer'])('%s gate makes zero store/RPC/skill calls', async gate => {
  if (gate === 'off') vi.stubEnv('AGENTIC_RUNNER_ENABLED', 'false')
  if (gate === 'local') vi.stubEnv('AGENTIC_STORE', 'local')
  const response = await GET(request(gate === 'bearer' ? 'wrong' : undefined))
  expect(response.status).toBe(gate === 'bearer' ? 401 : 200)
  if (gate !== 'bearer') expect(await response.json()).toMatchObject({ran: false})
  expect(rpc).not.toHaveBeenCalled(); expect(skill).not.toHaveBeenCalled()
})
it('returns a fixed error without logging the exception or credentials', async () => {
  const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
  const response = await GET(request())
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ran: false, reason: 'supervisor unavailable: run or hosted report failed'})
  for (const log of logs) expect(log).not.toHaveBeenCalled()
})
