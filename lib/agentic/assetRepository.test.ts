import { beforeEach, describe, expect, it, vi } from 'vitest'
import fixture from '@/tests/fixtures/agentic/pilot-asset.json'
import { createAssetRepository } from './assetRepository'
import { authenticateAssetActor } from './access'

const mocks = vi.hoisted(() => ({ session: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: mocks.session }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ rpc: mocks.rpc }) }))
const wallet = `0x${'a'.repeat(40)}`
const credentials = { accessToken: 'verified-in-test-only', wallet }
const tenantId = '00000000-0000-4000-8000-000000000001'
const draft = { ...fixture, tenantId, status: 'draft', review: null, evidence: fixture.evidence.map(e => ({ ...e, review: null })) }
const scope = { tenantId, assetId: draft.assetId, version: 1 }
const repo = createAssetRepository()
beforeEach(() => {
  vi.resetAllMocks()
  mocks.session.mockResolvedValue({ userId: 'user', walletAddresses: [wallet] })
  mocks.rpc.mockResolvedValue({ data: draft, error: null })
})
describe('authenticated asset repository', () => {
  it('derives the actor from a verified linked wallet and binds the full scope', async () => {
    await expect(repo.createDraft(credentials, draft)).resolves.toEqual(draft)
    expect(mocks.rpc).toHaveBeenCalledWith('agentic_asset_access', expect.objectContaining({ p_actor: wallet, p_tenant: tenantId, p_version: 1, p_asset: draft.assetId }))
    expect(mocks.session).toHaveBeenCalledWith(credentials.accessToken)
  })
  it.each([null, { walletAddresses: [] }, { walletAddresses: [`0x${'b'.repeat(40)}`] }])('rejects an unverified/unlinked identity %j', async session => {
    mocks.session.mockResolvedValue(session)
    await expect(repo.read(credentials, scope)).rejects.toThrow('Asset access denied')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('rechecks authentication on every call', async () => {
    await repo.read(credentials, scope)
    mocks.session.mockResolvedValue(null)
    await expect(repo.publish(credentials, scope)).rejects.toThrow('Asset access denied')
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })
  it('rejects zero and malformed wallets', async () => {
    for (const wallet of ['bad', `0x${'0'.repeat(40)}`]) await expect(authenticateAssetActor('token', wallet)).rejects.toThrow('Asset access denied')
  })
  it('normalizes wallet case', async () => {
    await expect(authenticateAssetActor('token', `0x${'A'.repeat(40)}`)).resolves.toBe(wallet)
  })
  it('rejects forged approval and published drafts before any write', () => {
    expect(() => repo.createDraft(credentials, { ...draft, review: fixture.review })).toThrow()
    expect(() => repo.createDraft(credentials, fixture)).toThrow()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
  it('rejects missing evidence references', () => {
    expect(() => repo.createDraft(credentials, { ...draft, evidence: [] })).toThrow()
  })
  it.each(['tenantId', 'assetId', 'version'] as const)('checks returned %s even with a privileged client', async field => {
    mocks.rpc.mockResolvedValue({ data: { ...draft, [field]: field === 'version' ? 2 : 'other' }, error: null })
    await expect(repo.read(credentials, scope)).rejects.toThrow('Asset scope mismatch')
  })
  it('does not leak database errors', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'private locator secret' } })
    await expect(repo.read(credentials, scope)).rejects.toThrow(/^Asset operation failed$/)
  })
  it('returns null for a missing scoped record', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null })
    await expect(repo.read(credentials, scope)).resolves.toBeNull()
  })
})
