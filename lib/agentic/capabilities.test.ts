import { describe, expect, it, vi } from 'vitest'
import fixture from '@/tests/fixtures/agentic/pilot-asset.json'
import { createCapabilityRegistry, type AdmittedMarket } from './capabilities'

const at = Date.parse('2026-12-09T10:00:00Z')
const market: AdmittedMarket = {
  chainId: 84532, address: '0x2222222222222222222222222222222222222222', engineVersion: 1,
  currency0: fixture.token.address, currency1: '0x4444444444444444444444444444444444444444',
  paused: false, observedBlockNumber: '1234',
}
const query = { tenantId: fixture.tenantId, assetId: fixture.assetId, assetVersion: 1, chainId: 84532, marketAddress: market.address, operation: 'market_deposit' }

function setup(assets: unknown[] = [fixture], markets = [market], clock = () => at) {
  const readAssets = vi.fn(async () => assets)
  const readMarkets = vi.fn(async () => markets)
  return { readAssets, readMarkets, registry: createCapabilityRegistry({ readAssets, readMarkets, now: clock }) }
}

describe('capability registry', () => {
  it('does not infer admission from a published asset', async () => {
    const registry = createCapabilityRegistry({ readAssets: async () => [fixture], readMarkets: async () => [], now: () => at })
    expect(await registry.assess(query)).toEqual({ state: 'unavailable', reason: 'market_not_admitted', executable: false })
  })

  it.each(['market_deposit', 'market_withdraw'])('only offers %s for planning, never execution', async operation => {
    const { registry, readAssets } = setup()
    const result = await registry.assess({ ...query, operation })
    expect(readAssets).toHaveBeenCalledWith({ tenantId: fixture.tenantId, assetId: fixture.assetId, version: 1 })
    expect(result).toMatchObject({ state: 'eligible_for_planning', executable: false, observedBlockNumber: '1234', expiresAt: '2026-12-09T10:01:00.000Z' })
    if (result.state === 'eligible_for_planning') expect(result.requiredChecks).toContain('actor_eligibility')
    expect(JSON.stringify(result)).not.toContain('private-fixture')
  })

  it.each([
    ['wrong tenant', { tenantId: 'other-tenant' }],
    ['unknown asset', { assetId: 'other-asset' }],
    ['wrong version', { assetVersion: 2 }],
  ])('does not reveal or use %s records', async (_, change) => {
    const { registry, readMarkets } = setup()
    expect(await registry.assess({ ...query, ...change })).toMatchObject({ reason: 'asset_unavailable' })
    expect(readMarkets).not.toHaveBeenCalled()
  })

  it('rejects invalid queries before reading any records', async () => {
    const { registry, readAssets } = setup()
    expect(await registry.assess({ ...query, operation: 'borrow' })).toMatchObject({ reason: 'invalid_query' })
    expect(readAssets).not.toHaveBeenCalled()
  })

  it.each([
    ['invalid_asset', [{ ...fixture, review: null }]],
    ['ambiguous_asset', [fixture, fixture]],
    ['asset_unavailable', []],
    ['asset_not_published', [{ ...fixture, status: 'reviewed' }]],
  ])('fails closed for %s', async (reason, assets) => {
    expect(await setup(assets).registry.assess(query)).toMatchObject({ state: 'unavailable', executable: false, reason })
  })

  it('rejects chain mismatch before market reads', async () => {
    const { registry, readMarkets } = setup()
    expect(await registry.assess({ ...query, chainId: 8453 })).toMatchObject({ reason: 'chain_mismatch' })
    expect(readMarkets).not.toHaveBeenCalled()
  })

  it.each([
    ['market_not_admitted', []],
    ['ambiguous_market', [market, market]],
    ['market_paused', [{ ...market, paused: true }]],
    ['asset_not_in_market', [{ ...market, currency0: market.currency1 }]],
    ['market_not_admitted', [{ ...market, chainId: 8453 }]],
  ])('does not plan against %s', async (reason, markets) => {
    expect(await setup([fixture], markets).registry.assess(query)).toMatchObject({ state: 'unavailable', reason })
  })

  it.each(['MARKET_ENGINE_DEPENDENCY_RUNTIME_MISMATCH', 'MARKET_ENGINE_ADMISSION_MISMATCH', 'RPC unavailable with secret'])('preserves verifier failure %s as unavailable', async message => {
    const registry = createCapabilityRegistry({ readAssets: async () => [fixture], readMarkets: async () => { throw new Error(message) }, now: () => at })
    expect(await registry.assess(query)).toEqual({ state: 'unavailable', reason: 'verification_unavailable', executable: false })
  })

  it('handles unavailable asset storage without falling back to another source', async () => {
    const registry = createCapabilityRegistry({ readAssets: async () => { throw new Error('offline') } })
    expect(await registry.assess(query)).toMatchObject({ reason: 'asset_unavailable' })
  })

  it.each([Date.parse('2026-12-09T08:00:00Z'), Date.parse(fixture.evidence[0].expiresAt)])('blocks future or expired evidence at %s', async clock => {
    expect(await setup([fixture], [market], () => clock).registry.assess(query)).toMatchObject({ reason: 'evidence_not_current' })
  })

  it('bounds the observation lifetime by evidence expiry', async () => {
    const asset = structuredClone(fixture)
    asset.evidence[0].expiresAt = '2026-12-09T10:00:10Z'
    expect(await setup([asset]).registry.assess(query)).toMatchObject({ expiresAt: '2026-12-09T10:00:10.000Z' })
  })

  it('checks time after a slow market read, not before', async () => {
    let clock = at
    const registry = createCapabilityRegistry({ readAssets: async () => [fixture], now: () => clock, readMarkets: async () => {
      clock = Date.parse(fixture.evidence[0].expiresAt)
      return [market]
    } })
    expect(await registry.assess(query)).toMatchObject({ reason: 'evidence_not_current' })
  })

  it.each([NaN, Infinity, -1])('fails closed on invalid clock %s', async clock => {
    expect(await setup([fixture], [market], () => clock).registry.assess(query)).toMatchObject({ reason: 'invalid_clock' })
  })

  it.each([
    [60_000, 'observation_expired'],
    [-1, 'invalid_clock'],
    [NaN, 'invalid_clock'],
  ])('rejects a stale or invalid clock after a read taking %s ms', async (elapsed, reason) => {
    let clock = at
    const registry = createCapabilityRegistry({ readAssets: async () => [fixture], now: () => clock, readMarkets: async () => {
      clock += elapsed
      return [market]
    } })
    expect(await registry.assess(query)).toMatchObject({ reason })
  })

  it('does not refresh the observation TTL when a read takes time', async () => {
    let clock = at
    const registry = createCapabilityRegistry({ readAssets: async () => [fixture], now: () => clock, readMarkets: async () => {
      clock += 10_000
      return [market]
    } })
    expect(await registry.assess(query)).toMatchObject({ checkedAt: '2026-12-09T10:00:10.000Z', expiresAt: '2026-12-09T10:01:00.000Z' })
  })
})
