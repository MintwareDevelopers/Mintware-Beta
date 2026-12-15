import { afterEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
const fixture = vi.hoisted(() => ({
  entries: [] as Record<string, unknown>[],
  events: [] as Record<string, unknown>[],
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: '127.0.0.1:3000' }) }))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw Error('not_found')
  },
}))
vi.mock('@/lib/agentic/ops/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/agentic/ops/store')>(),
  OpsStore: class {
    entries = async () => fixture.entries
    tasks = async () => []
  },
}))
vi.mock('@/lib/agentic/cardops/cycle', () => ({ cardStore: () => ({ entries: async () => [] }) }))
vi.mock('@/lib/agentic/supervisor/store', () => ({
  supervisorStore: () => ({ entries: async () => fixture.events }),
}))
import OpsPage from './ops/page'
import InboxPage from './inbox/page'
afterEach(() => vi.unstubAllEnvs())

it.each([
  ['operator', OpsPage],
  ['inbox', InboxPage],
] as const)('%s renders human amounts and exact raw evidence', async (_name, page) => {
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('AGENTIC_LOCAL_REVIEW', 'true')
  const evidence = {
    kind: 'cycle',
    engine: '84532:0x123',
    snapshot: {
      chainId: 84532,
      balances: [
        {
          token: '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
          decimals: 6,
          engine: '3000000',
          idle: '0',
        },
      ],
    },
  }
  fixture.entries = [evidence]
  fixture.events = [
    {
      kind: 'supervisor_skill',
      entry: 'base-engine',
      skill: 'ops',
      decisions: 1,
      automatic: 0,
      evidence,
    },
    {
      kind: 'inbox',
      item: {
        id: 'item',
        scope: 'base-engine',
        key: 'test',
        audience: 'operations',
        recipient: 'operator',
        type: 'escalation',
        title: 'Review engine',
        evidence: [],
        state: 'open',
        blocking: true,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ]
  const html = renderToStaticMarkup(await page())
  expect(html).toContain('3.00 USDC')
  expect(html).toContain('Raw: 3000000 base units')
  expect(html).toContain('6 decimals')
  expect(html).not.toContain('Sign transaction')
})
