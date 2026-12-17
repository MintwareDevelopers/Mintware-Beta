// Next renders a page alongside its layout, so the layout's sign-in screen does not stop a page's data being sent.
// Every OS page must refuse on its own: a signed-out visitor gets nothing, and the journal is never read.
import { afterEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ access: { session: null, denied: 'signed_out' } as Record<string, unknown>, entries: vi.fn(async () => [] as unknown[]) }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'mintware.finance' }) }))
vi.mock('@/lib/agentic/console/access', () => ({ hostedConsoleAccess: async () => state.access }))
vi.mock('@/lib/agentic/ops/supabase-store', () => ({ SupabaseOpsStore: class { entries = state.entries } }))
import Today from './page'
import Markets from './markets/page'
import Agents from './agents/page'
import Records from './records/page'
afterEach(() => { state.entries.mockClear(); state.access = { session: null, denied: 'signed_out' } })

it('returns nothing and reads nothing for signed-out or non-operator visitors', async () => {
  for (const denied of ['signed_out', 'unverified', 'not_operator', 'off']) {
    state.access = { session: null, denied }
    for (const Page of [Today, Markets, Agents, Records]) expect(await Page()).toBeNull()
  }
  expect(state.entries).not.toHaveBeenCalled()
})
it('reads the journal once an operator is signed in', async () => {
  state.access = { session: { userId: 'did:privy:x' } }
  expect(await Records()).not.toBeNull()
  expect(state.entries).toHaveBeenCalled()
})
