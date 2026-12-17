import { afterEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ session: null as object | null, load: vi.fn(async () => ({ decisions: [], markets: [], pipeline: [], evidence: [], notices: [] })) }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: '127.0.0.1:3010' }) }))
vi.mock('next/navigation', () => ({ notFound: () => { throw Error('not_found') }, redirect: (to: string) => { throw Error(`redirect:${to}`) }, useRouter: () => ({ refresh() {} }) }))
vi.mock('@/lib/agentic/local-review/session', () => ({ localReviewSession: async () => state.session }))
vi.mock('@/lib/agentic/console/load', () => ({ loadConsole: state.load }))
import Page from './page'
afterEach(() => { vi.unstubAllEnvs(); state.session = null; state.load.mockClear() })
it('does not read console evidence without its flag and active local session', async () => {
  for (const enabled of ['false', 'true']) {
    vi.stubEnv('AGENTIC_CONSOLE_ENABLED', enabled)
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('not_found')
  }
  state.session = {}; vi.stubEnv('AGENTIC_CONSOLE_ENABLED', 'false')
  await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('not_found')
  expect(state.load).not.toHaveBeenCalled()
})
it('loads only after the existing session guard accepts the request', async () => {
  state.session = {}; vi.stubEnv('AGENTIC_CONSOLE_ENABLED', 'true')
  await Page({ searchParams: Promise.resolve({ area: 'markets' }) })
  expect(state.load).toHaveBeenCalledWith('127.0.0.1:3010')
})
