import type { Source } from '../../../lib/agentic/sources'
import { priceMarkers } from '../../../lib/agentic/facts/markers'
export function candidate(name: string, quote: string, type: string, value: object) {
  const sources: Source[] = [{ sourceId: 'tense', url: 'https://example.org/terms', fetchedAt: '2026-12-11T00:00:00Z',
    contentHash: `0x${'a'.repeat(64)}`, sections: [{ page: 1, text: quote }] }]
  return { name, sources, fact: { factId: 'tense', field: 'eligibility', type, status: 'stated', value,
    citations: [{ sourceId: 'tense', page: 1, quote }] } }
}
const eligible = { who: 'verified_customers', only: true }
const party = { role: 'custodian', name: 'Example Trust' }
export const tensePairs = [
  ...['hold', 'redeem_with_issuer', 'transact_with_issuer'].map(action => ({
    ...candidate(`purchase does not establish ${action}`, 'Only verified customers may purchase tokens from the issuer.', 'eligible_holders', { ...eligible, action }),
    valid: { ...eligible, action: 'buy_from_issuer' }, reason: 'review_action_cue_missing',
  })),
  { ...candidate('legacy missing action', 'Only verified customers may purchase tokens from the issuer.', 'eligible_holders', eligible),
    valid: { ...eligible, action: 'buy_from_issuer' }, reason: 'review_action_missing' },
  ...['will', 'shall', 'plans to', 'intends to', 'expects to', 'is expected to', 'aims to'].map(marker => ({
    ...candidate(`planned ${marker}`, `Example Trust ${marker} act as custodian of the gold reserves.`, 'party', party),
    valid: { ...party, prospective: true }, reason: 'review_prospective_missing',
  })),
  ...['to be launched', 'upcoming', 'coming soon'].map(marker => ({
    ...candidate(`planned ${marker}`, `The ${marker} custodian is Example Trust under these terms.`, 'party', party),
    valid: { ...party, prospective: true }, reason: 'review_prospective_missing',
  })),
  { ...candidate('invented plan', 'Example Trust is the custodian of the gold reserves.', 'party', { ...party, prospective: true }),
    valid: party, reason: 'review_prospective_without_marker' },
  ...priceMarkers.map(marker => ({
    ...candidate(`price qualifier ${marker}`, `The price uses market pricing ${marker} costs.`, 'price_source', { appliesTo: 'valuation', kind: 'market', publisher: null, frequency: null }),
    valid: { appliesTo: 'valuation', kind: 'market', publisher: null, frequency: null, condition: `${marker} costs` }, reason: 'review_scope_marker',
  })),
  { ...candidate('fee net of', 'To redeem tokens, the fee is 2% net of costs.', 'fee', { action: 'redeem', rate: '2%', appliesTo: 'tokens' }),
    valid: { action: 'redeem', rate: '2%', appliesTo: 'tokens', condition: 'fee is 2% net of costs' }, reason: 'review_scope_marker' },
  ...['sold', 'trade', 'traded', 'exchange'].map(verb => ({
    ...candidate(`payout ${verb}`, `Tokens ${verb} on the secondary market under these terms.`, 'redemption_route', { via: 'secondary_market', who: null, only: false, payout: `${verb} on the secondary market` }),
    valid: { via: 'secondary_market', who: null, only: false, payout: null }, reason: 'legacy_payout_unclear',
  })),
]
