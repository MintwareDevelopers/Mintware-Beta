import type { Source } from '../../../lib/agentic/sources'
const source = (text: string): Source => ({ sourceId: 'scope-test', url: 'https://example.org/terms',
  fetchedAt: '2026-12-10T00:00:00Z', contentHash: `0x${'a'.repeat(64)}`, sections: [{ page: 1, text }] })
function candidate(name: string, text: string, type: string, value: object, quote = text) {
  return { name, sources: [source(text)], fact: { factId: 'scope', field: 'redemption', type, status: 'stated', value,
    citations: [{ sourceId: 'scope-test', page: 1, quote }] } }
}
const limit = { action: 'redeem', amount: '430', unit: 'PAXG', bound: 'min', appliesTo: 'gold bars' }
export const scopeBadFacts = [
  ...['minimum', 'at least', 'not less than'].map(cue => candidate(`min to max ${cue}`,
    `To redeem gold bars, holders need ${cue} 430 PAXG.`, 'minimum', { ...limit, bound: 'max' })),
  ...['maximum', 'up to', 'not more than', 'no more than'].map(cue => candidate(`max to min ${cue}`,
    `To redeem gold bars, holders need ${cue} 430 PAXG.`, 'minimum', limit)),
  candidate('no direction cue', 'To redeem gold bars, holders use 430 PAXG tokens.', 'minimum', limit),
  candidate('conflicting direction cues', 'The minimum and maximum to redeem gold bars are 430 PAXG.', 'minimum', limit),
  ...['Only', 'Solely', 'Exclusively'].map(cue => candidate(`dropped limiter ${cue}`,
    `${cue} verified customers can redeem through the issuer in USD.`, 'redemption_route', { via: 'issuer', who: 'verified_customers', payout: 'USD', only: false })),
  candidate('only outside quote', 'Only verified customers can redeem through the issuer in USD.', 'redemption_route',
    { via: 'issuer', who: 'verified_customers', payout: 'USD', only: false }, 'verified customers can redeem through the issuer in USD.'),
  candidate('invented only', 'Verified customers can redeem through the issuer in USD.', 'redemption_route',
    { via: 'issuer', who: 'verified_customers', payout: 'USD', only: true }),
  candidate('missing appliesTo per bar', 'To redeem, the minimum is 430 PAXG per gold bar.', 'minimum', { ...limit, appliesTo: undefined }),
  candidate('false universal scope', 'To redeem, the minimum is 430 PAXG per gold bar.', 'minimum', { ...limit, appliesTo: null }),
  candidate('wrong method', 'To redeem, the minimum is 430 PAXG per gold bar.', 'minimum', { ...limit, appliesTo: 'USD' }),
  ...['if accounts are approved', 'unless accounts are suspended', 'except during holidays', 'subject to approval', 'provided accounts remain verified', 'when banks are open', 'for gold bars'].map(condition => candidate(`outside quote ${condition}`,
    `To redeem, the minimum is 430 PAXG, ${condition}.`, 'minimum', { ...limit, appliesTo: 'PAXG' }, 'To redeem, the minimum is 430 PAXG')),
  candidate('fee null without all', 'To redeem, holders pay a fee of 2 USD.', 'fee', { action: 'redeem', amount: '2', unit: 'USD', appliesTo: null }),
  candidate('power missing verb', 'The issuer provides custody and administration of tokens.', 'issuer_powers', { power: 'freeze', present: true }),
  candidate('power condition outside quote', 'The issuer can freeze tokens only if a court orders it.', 'issuer_powers', { power: 'freeze', present: true }, 'The issuer can freeze tokens only'),
]
export const scopeGoodFacts = [
  candidate('min with scope', 'To redeem gold bars, holders need at least 430 PAXG.', 'minimum', limit),
  candidate('max with scope', 'To redeem gold bars, holders use no more than 430 PAXG.', 'minimum', { ...limit, bound: 'max' }),
  candidate('universal explicitly stated', 'For all redemptions, the minimum to redeem is 430 PAXG.', 'minimum', { ...limit, appliesTo: null, condition: 'For all redemptions' }),
  candidate('preserved condition', 'To redeem, the minimum is 430 PAXG, if accounts are approved.', 'minimum', { ...limit, appliesTo: 'PAXG', condition: 'if accounts are approved' }),
  candidate('route limiter', 'Only verified customers can redeem through the issuer in USD.', 'redemption_route', { via: 'issuer', who: 'verified_customers', payout: 'USD', only: true }),
]
