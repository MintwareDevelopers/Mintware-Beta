import type { Fact } from '../../../lib/agentic/facts/schema'
import type { Source } from '../../../lib/agentic/sources'

export const quotes = {
  minimum: 'To redeem gold, the minimum is 430 PAXG plus a fee for delivery.',
  party: 'The issuer is Example Trust, based in Canada, and it manages the token.',
  holders: 'Only verified customers can hold the token under these terms.',
  powers: 'The issuer can freeze tokens whenever required by applicable law.',
  price: 'An oracle publishes the price daily through Example Feed for holders.',
  timing: 'To redeem, processing finishes within seven business days after approval.',
  fees: 'To transfer tokens, the fee is 2 percent of the amount transferred.',
  ratio: 'Each token represents one fine troy ounce of gold held in custody.',
  rights: 'Each token gives beneficial ownership of allocated gold held in custody.',
  jurisdiction: 'The issuer is incorporated in Canada under the applicable company law.',
  exclusions: 'Excluded jurisdictions include Canada and France under these terms.',
  route: 'Verified customers redeem through the issuer for USD under these terms.',
}
export const source: Source = {
  sourceId: 'test', url: 'https://example.org/terms', contentHash: `0x${'a'.repeat(64)}`,
  fetchedAt: '2026-12-10T00:00:00Z', sections: [{ page: 1, text: Object.values(quotes).join('\n') }],
  rows: [{ page: 1, label: 'Issuer Domicile', value: 'United States' }],
}
const citation = (quote: string) => ({ sourceId: source.sourceId, page: 1, quote })
export const minimum: Fact = { factId: 'min', field: 'redemption', type: 'minimum', status: 'stated',
  value: { action: 'redeem', amount: '430', unit: 'PAXG', bound: 'min', appliesTo: 'gold', condition: 'plus a fee for delivery' }, citations: [citation(quotes.minimum)] }
const stated = (type: string, value: unknown, quote: string) => ({ factId: 'bad', field: 'redemption', status: 'stated', type, value, citations: [citation(quote)] })
export const badFacts: { name: string; fact: unknown }[] = [
  ...[
    ['amount changed', { amount: '431' }], ['amount scaled', { amount: '4300' }],
    ['unit changed', { unit: 'USDC' }], ['invented condition', { condition: 'before Friday' }],
    ['condition reordered', { condition: 'delivery for a fee plus' }], ['wrong action', { action: 'subscribe' }],
  ].map(([name, patch]) => ({ name: String(name), fact: { ...minimum, value: { ...minimum.value, ...(patch as object) } } })),
  { name: 'fake quote', fact: { ...minimum, citations: [citation('To redeem gold, the minimum is 430 PAXG with free delivery.')] } },
  { name: 'wrong page', fact: { ...minimum, citations: [{ ...citation(quotes.minimum), page: 2 }] } },
  { name: 'wrong source', fact: { ...minimum, citations: [{ ...citation(quotes.minimum), sourceId: 'absent' }] } },
  { name: 'no citations', fact: { ...minimum, citations: [] } },
  { name: 'short fragment', fact: { ...minimum, citations: [citation('430 PAXG')] } },
  { name: 'one fake citation among real', fact: { ...minimum, citations: [...minimum.citations, citation('This quotation is entirely fabricated and does not appear.')] } },
  { name: 'unknown with value', fact: { ...minimum, status: 'unknown' } },
  { name: 'stated without value', fact: { ...minimum, value: null } },
  { name: 'conflict one side', fact: { ...minimum, status: 'conflicting', value: null, sides: [{ value: minimum.value, citations: minimum.citations }] } },
  { name: 'conflict identical sides', fact: { ...minimum, status: 'conflicting', value: null, sides: Array(2).fill({ value: minimum.value, citations: minimum.citations }) } },
  { name: 'conflict fake second side', fact: { ...minimum, status: 'conflicting', value: null, sides: [
    { value: minimum.value, citations: minimum.citations },
    { value: { ...minimum.value, amount: '431' }, citations: minimum.citations },
  ] } },
  { name: 'invented name', fact: stated('party', { role: 'issuer', name: 'Invented Trust' }, quotes.party) },
  { name: 'invented domicile', fact: stated('party', { role: 'issuer', name: 'Example Trust', domicile: 'France' }, quotes.party) },
  { name: 'wrong party role', fact: stated('party', { role: 'custodian', name: 'Example Trust' }, quotes.party) },
  { name: 'wrong eligibility class', fact: stated('eligible_holders', { who: 'accredited_investors', only: true }, quotes.holders) },
  { name: 'only removed', fact: stated('eligible_holders', { who: 'verified_customers', only: false }, quotes.holders) },
  { name: 'wrong power', fact: stated('issuer_powers', { power: 'seize', present: true }, quotes.powers) },
  { name: 'power negated', fact: stated('issuer_powers', { power: 'freeze', present: false }, quotes.powers) },
  { name: 'wrong price kind', fact: stated('price_source', { kind: 'nav', publisher: null, frequency: 'daily' }, quotes.price) },
  { name: 'wrong frequency', fact: stated('price_source', { kind: 'oracle', publisher: null, frequency: 'weekly' }, quotes.price) },
  { name: 'wrong duration', fact: stated('timing', { action: 'redeem', within: 'six business days' }, quotes.timing) },
  { name: 'wrong fee', fact: stated('fee', { action: 'transfer', rate: '3 percent' }, quotes.fees) },
  { name: 'wrong reserve ratio', fact: stated('reserve_ratio', { units: 2, of: 'fine troy ounce of gold' }, quotes.ratio) },
  { name: 'wrong reserve material', fact: stated('reserve_ratio', { units: 1, of: 'silver' }, quotes.ratio) },
  { name: 'wrong right', fact: stated('holder_right', { right: 'debt_claim', underlying: 'allocated gold' }, quotes.rights) },
  { name: 'invented place', fact: stated('jurisdiction', { place: 'France' }, quotes.jurisdiction) },
  { name: 'partial row', fact: stated('jurisdiction', { place: 'United States' }, 'United States') },
  { name: 'extra exclusion', fact: stated('excluded_jurisdictions', { places: ['Canada', 'Germany'] }, quotes.exclusions) },
  { name: 'wrong route', fact: stated('redemption_route', { via: 'secondary_market', who: 'verified_customers', payout: 'USD' }, quotes.route) },
  { name: 'empty fee', fact: stated('fee', { action: 'transfer' }, quotes.fees) },
  { name: 'empty timing', fact: stated('timing', { action: 'redeem' }, quotes.timing) },
]
export const badFraming = [
  'Redeem 430 tokens', 'Only holders', 'Not restricted', 'Guaranteed returns', 'Canada',
  'canada', 'Paxos', 'paxos', 'USD', 'gold', 'January', 'Tomorrow', 'Seven days', 'T+1',
  '24/7', 'Always available', 'Instant access', 'No risk', 'Risk-free', 'You should buy',
  'Good investment', 'Except holders', 'Unless approved', 'Safe investment', 'Fully insured',
  'Protected', 'Anyone can redeem', 'Returns increase', 'Overview\nOnly holders', 'x'.repeat(121),
  'Overview １', 'Overview\u200b', 'Neither restriction applies',
]
export const renderCases = [
  stated('holder_right', { right: 'beneficial_ownership', underlying: 'allocated gold' }, quotes.rights),
  stated('reserve_ratio', { units: 1, of: 'fine troy ounce of gold' }, quotes.ratio),
  stated('party', { role: 'issuer', name: 'Example Trust', domicile: 'Canada' }, quotes.party),
  stated('eligible_holders', { who: 'non_us_persons', only: true, action: 'hold' }, quotes.holders),
  stated('excluded_jurisdictions', { places: ['Canada', 'France'] }, quotes.exclusions),
  stated('redemption_route', { via: 'issuer', who: 'verified_customers', payout: 'USD', only: false }, quotes.route),
  minimum,
  stated('fee', { action: 'transfer', rate: '2 percent', appliesTo: 'tokens', condition: 'of the amount transferred' }, quotes.fees),
  stated('timing', { action: 'redeem', within: 'seven business days', appliesTo: 'USD', condition: 'after approval' }, quotes.timing),
  stated('issuer_powers', { power: 'freeze', present: true }, quotes.powers),
  stated('price_source', { kind: 'oracle', publisher: 'Example Feed', frequency: 'daily' }, quotes.price),
  stated('market_hours', { action: 'transfer', hours: '24/7', appliesTo: 'tokens' }, quotes.timing),
  stated('jurisdiction', { place: 'Canada' }, quotes.jurisdiction),
  { ...minimum, status: 'unknown', value: null, citations: [] },
  { factId: 'conflict', field: 'jurisdiction', type: 'jurisdiction', status: 'conflicting', value: null, citations: [], sides: [
    { value: { place: 'Canada' }, citations: [citation(quotes.jurisdiction)] },
    { value: { place: 'United States' }, citations: [citation('Issuer Domicile United States')] },
  ] },
]
