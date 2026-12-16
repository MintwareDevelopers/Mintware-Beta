import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, globSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ConsoleSignIn } from '@/app/app/agentic/console/sign-in'

vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'mintware.finance' }), cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => { throw Error('Unexpected DB access') } }))

// The production configuration when only the team console is switched on.
beforeEach(() => {
  for (const key of Object.keys(process.env).filter(k => k.startsWith('AGENTIC_'))) vi.stubEnv(key, undefined)
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('AGENTIC_STORE', 'supabase')
  vi.stubEnv('AGENTIC_UI_ENABLED', 'true')
  vi.stubEnv('AGENTIC_CONSOLE_ENABLED', 'true')
  vi.stubEnv('AGENTIC_CONSOLE_WALLETS', `0x${'1'.repeat(40)}`)
  vi.stubGlobal('fetch', () => { throw Error('Unexpected network access') })
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const root = 'app/app/agentic'
it('switching on the console publishes no agentic page to a signed-out visitor', async () => {
  const pages = globSync(`${root}/**/page.tsx`).map(p => p.replace(/\\/g, '/'))
  expect(pages.length).toBeGreaterThanOrEqual(12)
  for (const file of pages) {
    let refused = false
    for (let dir = dirname(file); dir !== root && !refused; dir = dirname(dir)) {
      const layout = join(dir, 'layout.tsx')
      if (existsSync(layout)) refused = await (await import(resolve(layout))).default({ children: null }).then(() => false, (e: Error) => /404/.test(e.message))
    }
    if (!refused) {
      const page = (await import(resolve(file))).default
      expect(page.constructor.name, `${file} is a client page without a gated layout`).toBe('AsyncFunction')
      const open = () => page({ params: Promise.resolve({ assetId: 'x', taskId: 'x', id: 'a'.repeat(64) }), searchParams: Promise.resolve({}) })
      // The console offers a sign-in screen (no data, and the DB/network stubs above throw); all else is a 404.
      if (file.startsWith(`${root}/console/`)) expect((await open()).type, file).toBe(ConsoleSignIn)
      else await expect(open(), file).rejects.toThrow('404')
    }
  }
}, 60_000)

it('API routes stay closed to a signed-out visitor', async () => {
  for (const file of globSync('app/api/agentic/**/route.ts')) {
    const route = await import(resolve(file))
    for (const method of ['GET', 'POST']) if (route[method]) {
      const response = await route[method](new Request('https://mintware.finance/api/agentic/x', { method }), { params: Promise.resolve({ taskId: 'x', assetId: 'x', id: 'a'.repeat(64) }) })
      expect([401, 404], `${file} ${method} ${response.status}`).toContain(response.status)
    }
  }
}, 60_000)
