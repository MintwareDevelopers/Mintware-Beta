// Self-audit AGENTIC-01 (2026-12): the global issuer-operator flag comes only from the operator wallet
// allowlist, never from a customer org's own `admin` team role.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: mocks.verify, PRIVY_TOKEN_COOKIE: 'privy-token' }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ authorization: 'Bearer t' }), cookies: async () => ({ get: () => undefined }) }))
import { issuerIdentity } from '@/lib/agentic/issuer/access'

const operator = `0x${'c'.repeat(40)}`, customer = `0x${'d'.repeat(40)}`
beforeEach(() => {
  for (const key of ['AGENTIC_UI_ENABLED', 'AGENTIC_ONBOARDING_ENABLED', 'AGENTIC_DOSSIER_ENABLED']) vi.stubEnv(key, 'true')
  vi.stubEnv('AGENTIC_STORE', 'supabase')
  vi.stubEnv('AGENTIC_CONSOLE_WALLETS', operator.toUpperCase().replace('0X', '0x'))
})
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

it('an org admin team role is not an operator', async () => {
  mocks.verify.mockResolvedValue({ userId: 'u', role: 'admin', walletAddresses: [customer] })
  expect(await issuerIdentity()).toMatchObject({ admin: false, wallets: [customer] })
})

it('a linked allowlisted wallet is an operator, whatever the team role', async () => {
  mocks.verify.mockResolvedValue({ userId: 'u', role: null, walletAddresses: [customer, operator] })
  expect(await issuerIdentity()).toMatchObject({ admin: true })
})

it('a malformed allowlist grants no operator access', async () => {
  vi.stubEnv('AGENTIC_CONSOLE_WALLETS', `${operator},0x123`)
  mocks.verify.mockResolvedValue({ userId: 'u', role: 'admin', walletAddresses: [operator] })
  expect(await issuerIdentity()).toMatchObject({ admin: false })
})
