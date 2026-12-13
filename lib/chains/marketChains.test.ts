import { expect, it } from 'vitest'
import { MARKET_CHAINS } from './marketChains'
import { buildPageCsp } from '../security/csp'

it('MW-04: enforced page CSP permits each browser market RPC by its exact origin', () => {
  const csp = buildPageCsp({ nonce: 'AAAAAAAAAAAAAAAAAAAAAA==', isDev: false })
  const connect = csp.split(';').find((d) => d.trim().startsWith('connect-src '))!.trim().split(/\s+/).slice(1)
  for (const chain of Object.values(MARKET_CHAINS)) expect(connect).toContain(new URL(chain.rpc).origin)
  expect(connect).not.toContain('https://*.publicnode.com')
  expect(connect).not.toContain('*')
})
