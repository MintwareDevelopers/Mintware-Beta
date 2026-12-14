import { describe, expect, it } from 'vitest'
import fixture from '@/tests/fixtures/agentic/pilot-asset.json'
import { AssetVersionSchema, CapabilityQuerySchema, EvidenceSchema, MoneySchema, publicAssetSummary, TokenIdentitySchema } from './domain'

describe('agentic domain', () => {
  it('validates the explicitly synthetic asset without coercing its identity', () => {
    expect(AssetVersionSchema.parse(fixture).token).toEqual(fixture.token)
  })

  it.each([1.1, -1, 0, Number.MAX_SAFE_INTEGER + 1])('rejects invalid chain identity %s', chainId => {
    expect(TokenIdentitySchema.safeParse({ ...fixture.token, chainId }).success).toBe(false)
  })

  it.each(['0x' + '0'.repeat(40), 'GOLD', '0x123'])('rejects invalid token address %s', address => {
    expect(TokenIdentitySchema.safeParse({ ...fixture.token, address }).success).toBe(false)
  })

  it.each([0, '01', '-1', '1.2', '1e18', ' 1', (2n ** 256n).toString()])('rejects ambiguous/invalid atomic amount %s', amountAtomic => {
    expect(MoneySchema.safeParse({ token: fixture.token, amountAtomic }).success).toBe(false)
  })

  it('preserves amounts beyond JavaScript integer precision', () => {
    const amountAtomic = (2n ** 256n - 1n).toString()
    expect(MoneySchema.parse({ token: fixture.token, amountAtomic }).amountAtomic).toBe(amountAtomic)
    expect(MoneySchema.parse({ token: fixture.token, amountAtomic: '0' }).amountAtomic).toBe('0')
  })

  it.each([
    ['unreviewed published asset', (asset: any) => { asset.review = null }],
    ['unreviewed source', (asset: any) => { asset.evidence[0].review = null }],
    ['unknown instrument', (asset: any) => { asset.instrument = 'unknown' }],
    ['dangling reference', (asset: any) => { asset.facts.claim.evidenceIds = ['missing'] }],
    ['duplicate source', (asset: any) => { asset.evidence.push(asset.evidence[0]) }],
    ['duplicate reference', (asset: any) => { asset.facts.claim.evidenceIds.push('fixture-evidence') }],
    ['asset review before source', (asset: any) => { asset.review.reviewedAt = '2026-12-09T09:00:30Z' }],
    ['unexpected authority', (asset: any) => { asset.executable = true }],
  ])('rejects %s', (_, mutate) => {
    const asset = structuredClone(fixture)
    mutate(asset)
    expect(AssetVersionSchema.safeParse(asset).success).toBe(false)
  })

  it('rejects invalid chronology', () => {
    const source = fixture.evidence[0]
    expect(EvidenceSchema.safeParse({ ...source, expiresAt: source.observedAt }).success).toBe(false)
    expect(EvidenceSchema.safeParse({ ...source, review: { reviewerId: 'reviewer', reviewedAt: '2026-12-08T00:00:00Z' } }).success).toBe(false)
  })

  it('does not publish drafts or expose internal evidence through the public projection', () => {
    expect(publicAssetSummary({ ...fixture, status: 'draft', review: null })).toBeNull()
    const summary = publicAssetSummary(fixture)
    expect(summary?.facts.claim).toBe(fixture.facts.claim.summary)
    expect(Object.keys(summary!)).toEqual(['assetId', 'version', 'token', 'instrument', 'reviewedAt', 'evidenceObservedAt', 'evidenceExpiresAt', 'facts'])
    expect(summary?.evidenceExpiresAt).toBe('2026-12-10T09:00:00.000Z')
    const serialized = JSON.stringify(summary)
    for (const privateValue of ['private-fixture-document', 'private-fixture-page-1', 'fixture-reviewer', 'fixture-issuer', 'contentHash']) {
      expect(serialized).not.toContain(privateValue)
    }
  })

  it('cannot accept an executable flag or arbitrary action in a capability query', () => {
    const query = { tenantId: 't', assetId: 'a', assetVersion: 1, chainId: 84532, marketAddress: fixture.token.address, operation: 'market_deposit' }
    expect(CapabilityQuerySchema.safeParse({ ...query, executable: true }).success).toBe(false)
    expect(CapabilityQuerySchema.safeParse({ ...query, operation: 'transfer' }).success).toBe(false)
  })
})
