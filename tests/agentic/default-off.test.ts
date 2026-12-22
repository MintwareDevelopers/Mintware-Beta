import { afterEach, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { globSync } from 'node:fs'
import { resolve } from 'node:path'
const state = vi.hoisted(() => ({ db: vi.fn(), session: null as object | null }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: state.db, supabase: new Proxy({}, { get: state.db }) }))
vi.mock('pg', () => ({ default: { Client: class { constructor() { state.db() } }, Pool: class { constructor() { state.db() } } } }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: '127.0.0.1:3000' }) }))
vi.mock('next/navigation', () => ({ notFound: () => { throw Error('NEXT_HTTP_ERROR_FALLBACK;404') }, useRouter: () => ({}) }))
vi.mock('@/lib/agentic/local-review/session', async original => ({ ...await original<object>(), localReviewSession: async () => state.session }))
// Client components are imported to compile their modules, but are never mounted past a rejected layout.
import Layout from '../../app/app/agentic/layout'
import HolderWrapPage from '../../app/app/(personal)/rwas/wrap/[wrapper]/page'
import IssuerWrapPage from '../../app/app/(personal)/rwas/issue/page'
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); state.session = null; state.db.mockReset() })
it('imports all routes/pages against an empty database and refuses all default-production requests before DB access', async () => {
  for (const key of Object.keys(process.env).filter(k => k.startsWith('AGENTIC_'))) vi.stubEnv(key, undefined)
  vi.stubEnv('NODE_ENV', 'production')
  const db = new PGlite()
  try {
    expect((await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows).toEqual([])
    state.db.mockImplementation(() => { throw Error('Unexpected DB access: agentic migrations are absent') })
    const network = vi.fn(() => { throw Error('Unexpected network access') }); vi.stubGlobal('fetch', network)
    const routes = [...globSync('app/api/agentic/**/route.ts')]
    // Exact inventory: a new agentic API route must be added here deliberately (and is then
    // exercised below with every method, flags off, expecting 404 before any DB/network access).
    expect(routes.map(r => r.replace(/\\/g, '/')).sort()).toEqual([
      'app/api/agentic/console/ack/route.ts',
      'app/api/agentic/console/actions/[id]/approve/route.ts',
      'app/api/agentic/console/actions/[id]/simulate/route.ts',
      'app/api/agentic/console/actions/[id]/submitted/route.ts',
      'app/api/agentic/dossier/[assetId]/route.ts',
      'app/api/agentic/journey/[taskId]/route.ts',
      'app/api/agentic/launch/[taskId]/route.ts',
      'app/api/agentic/launch/prepare/route.ts',
      'app/api/agentic/monitor/route.ts',
      'app/api/agentic/monitor/run/route.ts',
      'app/api/agentic/onboarding/[assetId]/route.ts',
      'app/api/agentic/review/[assetId]/route.ts',
    ])
    for (const file of routes) {
      const route = await import(resolve(file))
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        if (!route[method]) continue
        const response = await route[method](new Request('http://127.0.0.1:3000/api/agentic/test', { method }),
          { params: Promise.resolve({ taskId: 'missing', assetId: 'missing' }) })
        expect(response.status, `${file} ${method}`).toBe(404)
      }
    }
    const pages = [...globSync('app/app/agentic/**/page.tsx')]
    expect(pages.length).toBeGreaterThanOrEqual(12)
    expect(pages).toContain('app/app/agentic/onboarding/page.tsx') // T55 issuer entry point; GET document download is exercised above.
    for (const file of pages) {
      const page = await import(resolve(file))
      expect(page.default, file).toBeTypeOf('function')
      await expect(Layout({ children: null })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    }
    await expect(HolderWrapPage({ params: Promise.resolve({wrapper: 'base-test-rwa-wrapper'}) })).rejects.toThrow('404')
    await expect(IssuerWrapPage()).rejects.toThrow('404')
    expect(state.db).not.toHaveBeenCalled()
    expect(network).not.toHaveBeenCalled()
    // A query really would fail: this is an initialized SQL engine with no migrated relations.
    await expect(db.query('SELECT * FROM agentic_asset_versions')).rejects.toThrow('does not exist')
  } finally { await db.close() }
}, 60000)
it('accepts only the exact server flag or a verified local session', async () => {
  for (const value of [undefined, 'false', '1', 'TRUE']) {
    vi.stubEnv('AGENTIC_UI_ENABLED', value)
    await expect(Layout({ children: 'page' })).rejects.toThrow('404')
  }
  vi.stubEnv('AGENTIC_UI_ENABLED', 'true')
  expect(await Layout({ children: 'page' })).toBe('page')
  vi.stubEnv('AGENTIC_UI_ENABLED', undefined); state.session = {}
  expect(await Layout({ children: 'local' })).toBe('local')
})
it('issuer setup requires the exact wrap flag, with no local-session bypass', async () => {
  state.session = {}
  for (const value of [undefined, 'false', '1', 'TRUE']) {
    vi.stubEnv('AGENTIC_WRAP_UI_ENABLED', value)
    await expect(IssuerWrapPage()).rejects.toThrow('404')
  }
  vi.stubEnv('AGENTIC_WRAP_UI_ENABLED', 'true')
  expect(await IssuerWrapPage()).toBeTruthy()
  expect(state.db).not.toHaveBeenCalled()
})
