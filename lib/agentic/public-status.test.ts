import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PublicAgentStatus } from '@/components/web2/v1/PublicAgentStatus'
import { PUBLIC_ISSUE_COPY, PUBLIC_STATUS_MAX_AGE_MS, publicStatusCopy, type PublicAgentStatus as Row } from './public-status'

const { rpc, service, cacheOptions } = vi.hoisted(() => ({ rpc: vi.fn(), service: vi.fn(), cacheOptions: vi.fn() }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: service }))
vi.mock('next/cache', () => ({ unstable_cache: (fn: () => unknown, keys: string[], options: unknown) => {
  cacheOptions(keys, options)
  let result: unknown
  return () => result ??= fn()
} }))
const now = Date.parse('2026-12-14T12:00:00Z')
const row: Row = { engine: `0x${'a'.repeat(40)}`, chain_id: 84532, checked_at: new Date(now - 360_000).toISOString(),
  status: 'price_within_limits', issue_code: null, open_escalations: 0, appraisal_age_secs: null }
const render = (rows: Row[] | null, chainId = 84532) => renderToStaticMarkup(createElement(PublicAgentStatus, {
  statuses: rows && {rows, fetchedAt: now}, engine: row.engine.toUpperCase(), chainId,
}))

beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); service.mockReturnValue({rpc}); rpc.mockResolvedValue({data: [row], error: null}) })
afterEach(() => { vi.unstubAllEnvs() })

describe('public status boundary', () => {
  it.each([undefined, 'false', 'TRUE', '1'])('off (%s) makes no service/cache read and renders nothing', async flag => {
    vi.stubEnv('AGENTIC_PUBLIC_STATUS_ENABLED', flag)
    const {getPublicAgentStatuses} = await import('./public-status-server')
    expect(await getPublicAgentStatuses()).toBeNull()
    expect(service).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(render(null)).toBe('')
  })
  it('projects only allowlisted fields and shares the 60-second cache', async () => {
    vi.stubEnv('AGENTIC_PUBLIC_STATUS_ENABLED', 'true')
    rpc.mockResolvedValue({data: [{...row, payload: {secret: 'private'}, title: 'private', audience: 'private'}], error: null})
    const {getPublicAgentStatuses} = await import('./public-status-server')
    expect((await getPublicAgentStatuses())?.rows).toEqual([row])
    await getPublicAgentStatuses()
    expect(rpc).toHaveBeenCalledExactlyOnceWith('agentic_public_status')
    expect(cacheOptions).toHaveBeenCalledWith(['agentic-public-status-v1'], {revalidate: 60})
    vi.stubEnv('AGENTIC_PUBLIC_STATUS_ENABLED', 'false')
    expect(await getPublicAgentStatuses()).toBeNull()
    expect(rpc).toHaveBeenCalledTimes(1)
  })
  it.each(['PGRST202', '42883', '42P01'])('missing function/table (%s) hides status without errors', async code => {
    vi.stubEnv('AGENTIC_PUBLIC_STATUS_ENABLED', 'true')
    rpc.mockResolvedValue({data: null, error: {code, message: 'private database details'}})
    const {getPublicAgentStatuses} = await import('./public-status-server')
    expect(await getPublicAgentStatuses()).toBeNull()
    expect(await getPublicAgentStatuses()).toBeNull()
    expect(rpc).toHaveBeenCalledTimes(1)
  })
  it('hides malformed data and thrown connection failures', async () => {
    vi.stubEnv('AGENTIC_PUBLIC_STATUS_ENABLED', 'true')
    rpc.mockRejectedValue(Error('private connection details'))
    expect(await (await import('./public-status-server')).getPublicAgentStatuses()).toBeNull()
    vi.resetModules()
    rpc.mockResolvedValue({data: [{...row, issue_code: 'internal_reason'}], error: null})
    expect(await (await import('./public-status-server')).getPublicAgentStatuses()).toBeNull()
  })
})

it('renders fresh checks and RWA appraisal age in plain words', () => {
  expect(render([row])).toContain('Checked 6 min ago · price within limits · no open issues')
  expect(publicStatusCopy({...row, appraisal_age_secs: 172800}, now)).toContain('appraisal 2 days old (RWA)')
})
it('ages an unchanged row past 26 hours and rejects missing, invalid or future observations', () => {
  const checked = Date.parse(row.checked_at!)
  expect(publicStatusCopy(row, checked + PUBLIC_STATUS_MAX_AGE_MS)).toContain('no open issues')
  expect(publicStatusCopy(row, checked + PUBLIC_STATUS_MAX_AGE_MS + 1)).toBe('Agent checks paused')
  expect(publicStatusCopy({...row, checked_at: 'invalid'}, now)).toBe('Agent checks paused')
  expect(publicStatusCopy({...row, checked_at: new Date(now+1).toISOString()}, now)).toBe('Agent checks paused')
  expect(render([])).toContain('Agent checks paused')
  expect(render([row], 46630)).toContain('Agent checks paused')
})
it('renders issues without internal detail or stale reassurance', () => {
  for (const issue_code of Object.keys(PUBLIC_ISSUE_COPY) as (keyof typeof PUBLIC_ISSUE_COPY)[]) {
    const issue: Row = {...row, status: 'issue', issue_code, open_escalations: 2}
    expect(render([issue])).toContain(PUBLIC_ISSUE_COPY[issue_code])
    expect(render([issue])).not.toContain('no open issues')
    expect(publicStatusCopy(issue, now + PUBLIC_STATUS_MAX_AGE_MS)).toBe('Agent checks paused')
  }
  expect(render([{...row, open_escalations: 1}])).toContain('Agent review pending')
})
it('all public copy avoids guarantee language', () => {
  const copies = [publicStatusCopy(undefined, now), publicStatusCopy(row, now),
    publicStatusCopy({...row, status: 'ok', appraisal_age_secs: 86400}, now), ...Object.values(PUBLIC_ISSUE_COPY)]
  for (const copy of copies) expect(copy).not.toMatch(/\b(safe|guarantee\w*|always)\b/i)
})
it('describes daily-cadence ages in hours', () => {
  const checked = Date.parse('2026-12-15T00:00:00Z')
  const row = { engine: '0x'.padEnd(42, 'a'), chain_id: 84532, checked_at: new Date(checked).toISOString(), status: 'ok', issue_code: null, open_escalations: 0, appraisal_age_secs: null } as Row
  expect(publicStatusCopy(row, checked + 9 * 3600_000)).toMatch(/^Checked 9 hours ago/)
  expect(publicStatusCopy(row, checked + 61 * 60_000)).toMatch(/^Checked 1 hour ago/)
  expect(publicStatusCopy(row, checked + 26 * 3600_000 + 1)).toBe('Agent checks paused')
})

it('states a thin pool as a limit, and never hides a real issue behind it', () => {
  const depth: Row = {...row, issue_code: 'depth_limited'}
  expect(publicStatusCopy(depth, now)).toBe('Checked 6 min ago · price within limits · pool too small to deploy more')
  expect(publicStatusCopy({...depth, status: 'issue'}, now)).not.toContain('price within limits')
  expect(publicStatusCopy({...depth, status: 'paused'}, now)).toBe('Agent checks paused')
})
