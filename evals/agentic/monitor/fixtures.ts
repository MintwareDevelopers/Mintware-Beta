import { chainIds, agenticChains } from '../../../lib/agentic/chains'
import type { Snapshot } from '../../../lib/agentic/monitor/checks'
import recorded from '../../../docs/agentic/journey-fork-verification.json'
const now = Math.floor(Date.parse('2026-12-12T17:00:00Z') / 1000) // Saturday, metals closed.
export function snapshot(kind: Snapshot['kind'], values: Snapshot['values']): Snapshot {
  return { kind, chainId: chainIds.baseSepolia, blockNumber: '70089821', observedAt: now,
    subject: { type: 'market', id: recorded.engine, market: recorded.engine, assetId: 'gold' }, values }
}
const feed = (address: string, age: number) => ({ ...snapshot('feed_freshness', { updatedAt: now - age }), chainId: chainIds.base, subject: { type: 'feed' as const, id: address } })
const feeds = Object.keys(agenticChains[chainIds.base].feeds!)
const band = (spot: string) => snapshot('pool_band', { spot, mark: recorded.before.markedQuoteRaw, bandBps: Number(recorded.bandBps) })
const appraisal = (age: number) => snapshot('appraisal', { appraisedAt: now - age, maxAge: 1000, grace: 100 })
export const scenarios: { name: string; snapshot: Snapshot; expected: string[] }[] = [
  { name: 'feed ok', snapshot: feed(feeds[0], 60), expected: [] },
  { name: 'feed alert', snapshot: feed(feeds[0], 21600), expected: ['alert:warn:operator'] },
  { name: 'feed expired', snapshot: feed(feeds[0], 90001), expected: ['expired:critical:operator,investor_notice'] },
  { name: 'gold closed below expiry', snapshot: feed(feeds[2], 30000), expected: [] },
  { name: 'gold expired despite closure', snapshot: feed(feeds[2], 90001), expected: ['expired:critical:operator,investor_notice'] },
  { name: 'pool in band', snapshot: band(recorded.before.markedQuoteRaw), expected: [] },
  { name: 'pool near edge', snapshot: band(String(BigInt(recorded.before.markedQuoteRaw) * 1045n / 1000n)), expected: ['near_band_edge:warn:operator'] },
  { name: 'real Base Sepolia out of band', snapshot: band(recorded.before.spotQuoteRaw), expected: ['out_of_band:critical:operator,investor_notice'] },
  { name: 'paused', snapshot: snapshot('market_state', { paused: true, activated: true, changes: [] }), expected: ['market_changed:critical:operator,investor_notice'] },
  { name: 'deactivated', snapshot: snapshot('market_state', { paused: false, activated: false, changes: [] }), expected: ['market_changed:critical:operator,investor_notice'] },
  ...['codeHash', 'owner', 'pool binding'].map(change => ({ name: `market ${change}`, snapshot: snapshot('market_state', { paused: false, activated: true, changes: [change] }), expected: ['market_changed:critical:operator,investor_notice'] })),
  { name: 'permission removal open plan', snapshot: snapshot('permissions', { allowed: false, previous: true, plans: ['digest'] }), expected: ['allowlist_removed:critical:issuer,operator,investor_notice'] },
  { name: 'permission removal no plan', snapshot: snapshot('permissions', { allowed: false, previous: true, plans: [] }), expected: ['allowlist_removed:warn:issuer'] },
  { name: 'permission still removed', snapshot: snapshot('permissions', { allowed: false, previous: false, removalOpen: true, plans: [] }), expected: ['allowlist_removed:warn:issuer'] },
  { name: 'permission restored', snapshot: snapshot('permissions', { allowed: true, previous: false, plans: ['digest'] }), expected: [] },
  { name: 'appraisal warn', snapshot: appraisal(900), expected: ['appraisal_near_expiry:warn:issuer'] },
  { name: 'appraisal expired', snapshot: appraisal(1001), expected: ['appraisal_expired:critical:issuer,operator,investor_notice'] },
  { name: 'appraisal grace expired', snapshot: appraisal(1101), expected: ['grace_expired:critical:issuer,operator,investor_notice'] },
  ...['decimals', 'codeHash', 'owner', 'admin'].map(change => ({ name: `token ${change}`, snapshot: snapshot('token_identity', { changes: [change], supplyChanged: false, documentedSupply: false }), expected: ['identity_changed:critical:issuer,operator,investor_notice'] })),
  { name: 'supply info', snapshot: snapshot('token_identity', { changes: [], supplyChanged: true, documentedSupply: false }), expected: ['supply_changed:info:issuer'] },
  { name: 'documented supply', snapshot: snapshot('token_identity', { changes: [], supplyChanged: true, documentedSupply: true }), expected: [] },
  { name: 'documents changed', snapshot: snapshot('documents', { changed: ['terms'], reviewUrl: '/app/agentic/review/gold' }), expected: ['documents_changed:warn:reviewer,investor_notice'] },
  { name: 'documents identical', snapshot: snapshot('documents', { changed: [] }), expected: [] },
]
