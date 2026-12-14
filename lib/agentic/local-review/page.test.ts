import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ privy: vi.fn(() => { throw Error('Privy must not run in local mode') }), guard: vi.fn(() => { throw Error('Guard must not run in local mode') }) }))
vi.mock('@privy-io/react-auth', () => ({ usePrivy: mocks.privy }))
vi.mock('@/lib/web3/useMintwareIdentity', () => ({ useMintwareIdentity: mocks.privy }))
vi.mock('@/components/web2/MwAuthGuard', () => ({ MwAuthGuard: mocks.guard }))
import ReviewClient from '@/app/app/agentic/review/[assetId]/ReviewClient'
import { localScope } from './session'
it('renders local reviewer page without invoking Privy or the auth guard, prefills scope and shows persistent notice', () => {
  const html = renderToStaticMarkup(createElement(ReviewClient, { assetId: localScope.assetId, local: localScope }))
  expect(html).toContain('Local review mode — testnet experiment, decisions stored only on this machine.')
  expect(html).toContain(`value="${localScope.tenantId}"`)
  expect(html).toContain('value="1"')
  expect(html).toContain('Token identity is unverified')
  expect(mocks.privy).not.toHaveBeenCalled(); expect(mocks.guard).not.toHaveBeenCalled()
})
