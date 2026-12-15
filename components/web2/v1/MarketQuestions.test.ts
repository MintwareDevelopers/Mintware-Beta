import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MarketQuestions } from './MarketQuestions'

vi.mock('@/components/web2/AppShell', () => ({ AppContainer: ({children}: {children: React.ReactNode}) => children }))
vi.mock('@/lib/agentic/public-status-server', () => ({ getPublicAgentStatuses: async () => null }))
vi.mock('./V1PoolDetail', () => ({ V1PoolDetail: ({questionsEnabled}: {questionsEnabled: boolean}) =>
  questionsEnabled ? createElement(MarketQuestions, {engine: `0x${'a'.repeat(40)}`}) : null }))
import Page from '@/app/app/(personal)/markets/[pool]/page'
afterEach(() => vi.unstubAllEnvs())
it('market page hides the form by default and exposes a labeled anonymous TESTNET form only for exact true', async () => {
  for (const flag of [undefined, 'false', 'TRUE', '1']) {
    vi.stubEnv('AGENTIC_QUESTIONS_ENABLED', flag)
    expect(renderToStaticMarkup(await Page({params:Promise.resolve({pool:'test'})}))).not.toContain('Ask about this market')
  }
  vi.stubEnv('AGENTIC_QUESTIONS_ENABLED', 'true')
  const html = renderToStaticMarkup(await Page({params:Promise.resolve({pool:'test'})}))
  expect(html).toContain('Ask about this market')
  expect(html).toContain('TESTNET')
  expect(html).toContain('This is not investment advice.')
  expect(html).toContain('maxLength="300"')
  expect(html).toContain('aria-live="polite"')
  expect(html).toContain('<label for=')
  expect(html).not.toMatch(/type="email"|Connect wallet/)
})
