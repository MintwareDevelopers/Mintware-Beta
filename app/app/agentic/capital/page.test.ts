import { fixture as creditFixture } from '@/evals/agentic/credit/fixtures'
import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { fixture, wallet } from '@/evals/agentic/capital/scenarios'
import { capitalView } from '@/lib/agentic/capital/facts'
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: '127.0.0.1:3000' }) }))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw Error('not_found')
  },
}))
vi.mock('@/lib/agentic/capital/service', () => ({ localCapitalView: vi.fn() }))
import { localCapitalView } from '@/lib/agentic/capital/service'
import CapitalPage from './page'
it('renders the same cited facts with a prepare link and no signing control', async () => {
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('AGENTIC_LOCAL_REVIEW', 'true')
  const snapshot = fixture({ prepareHref: `/app/agentic/journey/prepare?address=${wallet}` }),
    view = capitalView({...snapshot,credit:[creditFixture()]})
  vi.mocked(localCapitalView).mockResolvedValue(view)
  try {
    const html = renderToStaticMarkup(
      await CapitalPage({ searchParams: Promise.resolve({ address: wallet }) })
    )
    for (const f of view.facts.filter((f) => f.positionId))
      expect(html).toContain(`data-fact-id="${f.id}"`)
    expect(html).toContain('1.00 USDC')
    expect(html).toContain('Raw: Current marked value: 1000000 base units')
    expect(html).toContain('Testnet only')
    expect(html).toContain('Morpho credit')
    expect(html).toContain('Borrowed 500000000')
    expect(html).toContain('Liquidation at price')
    expect(html).toContain('/app/agentic/journey/prepare?address=')
    expect(html).not.toContain('Connect wallet')
    expect(html).not.toContain('Sign transaction')
  } finally {
    vi.unstubAllEnvs()
  }
})
it('is inaccessible outside local review mode', async () => {
  vi.stubEnv('NODE_ENV', 'production')
  try {
    await expect(
      CapitalPage({ searchParams: Promise.resolve({ address: wallet }) })
    ).rejects.toThrow('not_found')
  } finally {
    vi.unstubAllEnvs()
  }
})
