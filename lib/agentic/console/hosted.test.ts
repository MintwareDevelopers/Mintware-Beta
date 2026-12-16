import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
const mocks = vi.hoisted(() => ({
  readFile: vi.fn(), headers: new Headers(), cookie: undefined as string | undefined,
  verify: vi.fn(), local: vi.fn(), loadLocal: vi.fn(), entries: vi.fn(), append: vi.fn(), lock: vi.fn(), release: vi.fn(),
}))
vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>(), readFile: mocks.readFile }))
vi.mock('next/headers', () => ({ headers: async () => mocks.headers, cookies: async () => ({ get: () => mocks.cookie ? { value: mocks.cookie } : undefined }) }))
vi.mock('next/navigation', () => ({ notFound: () => { throw Error('404') }, useRouter: () => ({ refresh() {} }) }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: mocks.verify, PRIVY_TOKEN_COOKIE: 'privy-token' }))
vi.mock('../local-review/session', () => ({ localReviewSession: mocks.local }))
vi.mock('./load', () => ({ loadConsole: mocks.loadLocal }))
vi.mock('../ops/supabase-store', () => ({ SupabaseOpsStore: class { entries = mocks.entries; append = mocks.append; lock = mocks.lock } }))
import ConsolePage from '@/app/app/agentic/console/page'
import { ConsoleSignIn } from '@/app/app/agentic/console/sign-in'
import { POST } from '@/app/api/agentic/console/ack/route'
const id = 'a'.repeat(64)
const operator = '0x000000000000000000000000000000000000abcd'
const item = { id, scope: 'base-engine', key: 'band', title: 'Outside recorded band', audience: 'operations', recipient: 'operator', type: 'escalation', state: 'open', blocking: true, createdAt: Date.now(), updatedAt: Date.now(), evidence: [] }
const page = (area = 'inbox') => ConsolePage({ searchParams: Promise.resolve({ area }) })
const request = (body: unknown = { id }, origin = 'https://mintware.test') => new Request('https://mintware.test/api/agentic/console/ack', { method: 'POST', headers: { origin }, body: JSON.stringify(body) })
beforeEach(() => {
  vi.clearAllMocks()
  for (const key of ['AGENTIC_UI_ENABLED', 'AGENTIC_CONSOLE_ENABLED']) vi.stubEnv(key, 'true')
  vi.stubEnv('AGENTIC_STORE', 'supabase')
  mocks.headers = new Headers({ host: 'mintware.test' }); mocks.cookie = 'verified-token'
  vi.stubEnv('AGENTIC_CONSOLE_WALLETS', operator.toUpperCase().replace('0X', '0x'))
  mocks.verify.mockResolvedValue({ userId: 'admin-id', role: null, walletAddresses: [operator] })
  mocks.local.mockResolvedValue(null)
  mocks.entries.mockResolvedValue([{ kind: 'inbox', item }, { kind: 'supervisor_skill', entry: 'base-engine', skill: 'ops', status: 'ok', finishedAt: Date.now(), actionsTaken: 0, conditions: [], measures: { idleBps: 4000 } }])
  mocks.lock.mockResolvedValue(mocks.release); mocks.append.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllEnvs())
it.each(['no-session', 'org-admin-not-listed', 'no-wallets', 'empty-list', 'malformed-list', 'ui-off', 'console-off', 'local-store', 'no-token', 'forged-role-cookie'])('%s is refused before all store calls', async mode => {
  if (mode === 'no-session') mocks.verify.mockResolvedValue(null)
  // A customer's org admin is not a Mintware operator.
  if (mode === 'org-admin-not-listed') mocks.verify.mockResolvedValue({ userId: 'u', role: 'admin', walletAddresses: [`0x${'9'.repeat(40)}`] })
  if (mode === 'no-wallets') mocks.verify.mockResolvedValue({ userId: 'u', role: 'admin' })
  if (mode === 'empty-list') vi.stubEnv('AGENTIC_CONSOLE_WALLETS', ' , ')
  if (mode === 'malformed-list') vi.stubEnv('AGENTIC_CONSOLE_WALLETS', `${operator},0x123`)
  if (mode === 'ui-off') vi.stubEnv('AGENTIC_UI_ENABLED', 'false')
  if (mode === 'console-off') vi.stubEnv('AGENTIC_CONSOLE_ENABLED', 'false')
  if (mode === 'local-store') vi.stubEnv('AGENTIC_STORE', 'local')
  if (mode === 'no-token' || mode === 'forged-role-cookie') { mocks.cookie = undefined; mocks.headers.set('cookie', 'mw-role=owner') }
  // On but not authorized: a data-free sign-in screen that names the reason. Off or misconfigured: 404.
  const denied = ({ 'no-session': 'unverified', 'org-admin-not-listed': 'not_operator', 'no-wallets': 'not_operator', 'no-token': 'signed_out', 'forged-role-cookie': 'signed_out' } as Record<string, string>)[mode]
  if (denied) expect(await page()).toMatchObject({ type: ConsoleSignIn, props: { denied } })
  else await expect(page()).rejects.toThrow('404')
  expect((await POST(request())).status).toBe(404)
  expect(mocks.entries).not.toHaveBeenCalled(); expect(mocks.append).not.toHaveBeenCalled(); expect(mocks.lock).not.toHaveBeenCalled()
  expect(mocks.readFile).not.toHaveBeenCalled()
  expect(mocks.loadLocal).not.toHaveBeenCalled()
})
it('renders hosted fixture rows for a listed operator with bounded reads', async () => {
  for (const area of ['inbox', 'markets', 'scorecard', 'roster', 'governance', 'pipeline', 'golive']) {
    const html = renderToStaticMarkup(await page(area))
    expect(html).toContain('Hosted journal: latest 100 runs')
    if (area === 'inbox') { expect(html).toContain(item.title); expect(html).toContain('Acknowledge') }
    if (area === 'markets') expect(html).toContain('idleBps')
    if (area === 'roster') expect(html).toContain('Latest 5')
    if (area === 'scorecard') expect(html).toContain('Original T35 JSON')
    if (area === 'pipeline' || area === 'golive') expect(html).toContain('Available in local review.')
    expect(html).not.toContain('Approve fact')
    for (const [, target] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${target}"`)
  }
  expect(mocks.entries.mock.calls.every(([options]) => options.latestRuns === 100)).toBe(true)
  expect(mocks.readFile).not.toHaveBeenCalled()
  expect(mocks.loadLocal).not.toHaveBeenCalled()
})
it('accepts verified bearer auth without falling back from an invalid header to a cookie', async () => {
  mocks.headers.set('authorization', 'Bearer header-token'); await page()
  expect(mocks.verify).toHaveBeenCalledWith('header-token')
  mocks.headers.set('authorization', 'invalid'); expect(await page()).toMatchObject({ type: ConsoleSignIn, props: { denied: 'signed_out' } })
})
it('writes exactly one acknowledgement event and keeps the blocker under the shared lock', async () => {
  expect((await POST(request())).status).toBe(200)
  expect(mocks.lock).toHaveBeenCalledWith('inbox-projection')
  expect(mocks.append).toHaveBeenCalledTimes(1)
  expect(mocks.append).toHaveBeenCalledWith(expect.objectContaining({ kind: 'inbox', humanAction: 'acknowledgement', actor: 'admin-id', item: expect.objectContaining({ id, state: 'acknowledged', blocking: true }) }))
  expect(mocks.release).toHaveBeenCalledTimes(1)
})
it('rejects cross-origin, oversized and non-acknowledgement requests before store access', async () => {
  expect((await POST(request({ id }, 'https://other.test'))).status).toBe(403)
  expect((await POST(request({ id, action: 'approve' }))).status).toBe(400)
  expect((await POST(request({ id: 'x'.repeat(2000) }))).status).toBe(413)
  expect(mocks.entries).not.toHaveBeenCalled(); expect(mocks.append).not.toHaveBeenCalled(); expect(mocks.lock).not.toHaveBeenCalled()
})
it('never acknowledges cleared or unknown items and releases the lock', async () => {
  mocks.entries.mockResolvedValue([{ kind: 'inbox', item: { ...item, state: 'cleared' } }])
  expect((await POST(request())).status).toBe(409)
  expect(mocks.append).not.toHaveBeenCalled(); expect(mocks.release).toHaveBeenCalledOnce()
})
it('keeps verified local review on its original loader with UI disabled', async () => {
  vi.stubEnv('AGENTIC_UI_ENABLED', 'false'); vi.stubEnv('AGENTIC_STORE', 'local')
  mocks.headers.set('host', 'localhost:3000'); mocks.local.mockResolvedValue({ nonce: 'local' })
  mocks.loadLocal.mockResolvedValue({ decisions: [], markets: [], pipeline: [], evidence: [], notices: [] })
  expect(renderToStaticMarkup(await page())).toContain('Recorded fixtures and local review only.')
  expect(mocks.loadLocal).toHaveBeenCalledWith('localhost:3000')
  expect(mocks.verify).not.toHaveBeenCalled(); expect(mocks.entries).not.toHaveBeenCalled()
})
it('hosted read errors never fall back to files', async () => {
  mocks.entries.mockRejectedValue(Error('agentic_read_window_exceeded'))
  await expect(page()).rejects.toThrow('agentic_read_window_exceeded')
  expect(mocks.readFile).not.toHaveBeenCalled()
  expect(mocks.loadLocal).not.toHaveBeenCalled()
})
