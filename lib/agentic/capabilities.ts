import { readAdmittedMarkets } from './markets'
import { AssetVersionSchema, CapabilityQuerySchema, type CapabilityQuery } from './domain'

export type AdmittedMarket = {
  chainId: number
  address: string
  currency0: string
  currency1: string
  paused: boolean
  observedBlockNumber: string
  engineVersion: number
}
type Markets = readonly AdmittedMarket[]
type Reason = 'invalid_query' | 'asset_unavailable' | 'invalid_asset' | 'ambiguous_asset'
  | 'asset_not_published' | 'chain_mismatch' | 'evidence_not_current' | 'invalid_clock'
  | 'verification_unavailable' | 'market_not_admitted' | 'ambiguous_market' | 'asset_not_in_market'
  | 'market_paused' | 'observation_expired'

export type CapabilityAssessment = {
  state: 'unavailable'
  reason: Reason
  executable: false
} | {
  state: 'eligible_for_planning'
  executable: false
  query: CapabilityQuery
  checkedAt: string
  expiresAt: string
  observedBlockNumber: string
  engineVersion: number
  requiredChecks: readonly ['actor_eligibility', 'execution_authority', 'quote_and_capacity', 'fresh_preflight']
}

/**
 * Internal read-only registry. Dependencies are trusted application/test code, never request/model data.
 * The caller must authenticate and scope tenantId; this library is not a repository or auth service.
 * No result authorizes execution, guarantees liquidity, or certifies an RWA's legal backing.
 */
export function createCapabilityRegistry(dependencies: {
  readAssets: (scope: { tenantId: string; assetId: string; version: number }) => Promise<readonly unknown[]>
  readMarkets?: (chainId: number) => Promise<Markets>
  now?: () => number
}) {
  const now = dependencies.now ?? Date.now
  const unavailable = (reason: Reason): CapabilityAssessment => ({ state: 'unavailable', reason, executable: false })

  return {
    async assess(input: unknown): Promise<CapabilityAssessment> {
      const parsed = CapabilityQuerySchema.safeParse(input)
      if (!parsed.success) return unavailable('invalid_query')
      const query = parsed.data
      let records: readonly unknown[]
      try {
        records = await dependencies.readAssets({ tenantId: query.tenantId, assetId: query.assetId, version: query.assetVersion })
      } catch {
        return unavailable('asset_unavailable')
      }
      const candidates = []
      for (const record of records) {
        const asset = AssetVersionSchema.safeParse(record)
        if (!asset.success) return unavailable('invalid_asset')
        if (asset.data.tenantId === query.tenantId && asset.data.assetId === query.assetId && asset.data.version === query.assetVersion) {
          candidates.push(asset.data)
        }
      }
      if (candidates.length === 0) return unavailable('asset_unavailable')
      if (candidates.length !== 1) return unavailable('ambiguous_asset')
      const asset = candidates[0]
      if (asset.status !== 'published') return unavailable('asset_not_published')
      if (asset.token.chainId !== query.chainId) return unavailable('chain_mismatch')

      const readStartedAt = now()
      if (!Number.isSafeInteger(readStartedAt) || readStartedAt < 0 || readStartedAt > 8.64e15 - 60_000) return unavailable('invalid_clock')

      let markets: Markets
      try {
        markets = await (dependencies.readMarkets ?? readAdmittedMarkets)(query.chainId)
      } catch {
        // Do not expose RPC error payloads or reinterpret a failed verification as an empty balance.
        return unavailable('verification_unavailable')
      }
      const checkedAt = now()
      if (!Number.isSafeInteger(checkedAt) || checkedAt < 0 || checkedAt > 8.64e15 - 60_000) return unavailable('invalid_clock')
      if (checkedAt < readStartedAt) return unavailable('invalid_clock')
      const usedIds = new Set(Object.values(asset.facts).flatMap(fact => fact.evidenceIds))
      const evidence = asset.evidence.filter(item => usedIds.has(item.evidenceId))
      if (!asset.review || Date.parse(asset.review.reviewedAt) > checkedAt || evidence.some(item =>
        Date.parse(item.observedAt) > checkedAt || Date.parse(item.expiresAt) <= checkedAt
        || !item.review || Date.parse(item.review.reviewedAt) > checkedAt)) return unavailable('evidence_not_current')
      if (checkedAt >= readStartedAt + 60_000) return unavailable('observation_expired')

      const matching = markets.filter(market => market.chainId === query.chainId
        && market.address.toLowerCase() === query.marketAddress)
      if (matching.length === 0) return unavailable('market_not_admitted')
      if (matching.length !== 1) return unavailable('ambiguous_market')
      const market = matching[0]
      if (![market.currency0, market.currency1].some(token => token.toLowerCase() === asset.token.address)) {
        return unavailable('asset_not_in_market')
      }
      // Conservative planning gate for both operations; no inference about pause-time withdrawal rights.
      if (market.paused) return unavailable('market_paused')
      return {
        state: 'eligible_for_planning',
        executable: false,
        query,
        checkedAt: new Date(checkedAt).toISOString(),
        expiresAt: new Date(Math.min(readStartedAt + 60_000, ...evidence.map(item => Date.parse(item.expiresAt)))).toISOString(),
        observedBlockNumber: market.observedBlockNumber,
        engineVersion: market.engineVersion,
        requiredChecks: ['actor_eligibility', 'execution_authority', 'quote_and_capacity', 'fresh_preflight'],
      }
    },
  }
}
