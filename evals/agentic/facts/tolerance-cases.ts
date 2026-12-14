import { FactSchema } from '../../../lib/agentic/facts/schema'
import type { Source } from '../../../lib/agentic/sources'

const issuer = 'The issuer and custodian is Paxos Trust Company under these terms.'
const other = 'Under separate terms the issuer and custodian is Paxos Trust Company.'
export function pair(text = issuer, secondText = text) {
  const sources: Source[] = [{ sourceId: 'tolerance', url: 'https://example.org/terms',
    fetchedAt: '2026-12-11T00:00:00Z', contentHash: `0x${'a'.repeat(64)}`,
    sections: [{ page: 1, text: text === secondText ? text : `${text}\n${secondText}` }] }]
  const fact = (quote: string, factId: string) => FactSchema.parse({ factId, field: 'issuer', type: 'party', status: 'stated',
    value: { role: 'issuer', name: 'Paxos Trust Company' }, citations: [{ sourceId: 'tolerance', page: 1, quote }] })
  return { sources, a: fact(text, 'a'), b: fact(secondText, 'b') }
}
function changed(name: string, make: () => ReturnType<typeof pair>) { return { name, ...make() } }
export const polarityPairs = [
  ['non-U.S. persons', 'U.S. persons'],
  ['not available to U.S. persons', 'available to U.S. persons'],
  ['Allocated Gold, except for fractional amounts', 'Allocated Gold'],
  ['unless the issuer suspends redemptions', 'the issuer suspends redemptions'],
  ['within 1 business day', '1 business day'],
  ['up to 5% fee', '5% fee'],
  ['processing excluding weekends', 'processing'],
  ['if approved', 'approved'],
  ['available only', 'available'],
  ['subject to approval', 'to approval'],
  ['nontransferable', 'transferable'],
  ['ＮＯＴ available', 'available'],
  ['payments other-than cash', 'payments'],
] as const
export const toleranceBadPairs = [
  ...polarityPairs.map(([longer, shorter]) => changed(`dropped polarity/qualifier: ${longer}`, () => {
    const p = pair(`The issuer is Paxos Trust Company; ${longer}.`)
    if (p.a.status === 'stated' && p.b.status === 'stated') {
      p.a.value.condition = longer
      p.b.value.condition = shorter
    }
    return p
  })),
  changed('containment with non-overlapping spans', () => {
    const p = pair(issuer, other)
    if (p.a.status === 'stated' && p.a.type === 'party') p.a.value.name = 'Paxos Trust'
    return p
  }),
  changed('equal words with non-overlapping spans', () => pair(issuer, other)),
  changed('same offsets in different sources', () => {
    const p = pair()
    p.sources.push({ ...p.sources[0], sourceId: 'other' }); p.b.citations[0].sourceId = 'other'
    return p
  }),
  changed('flipped role with overlapping spans and both cues', () => {
    const p = pair()
    if (p.b.status === 'stated' && p.b.type === 'party') p.b.value.role = 'custodian'
    return p
  }),
  ...['4300', '430.1'].map(amount => changed(`numeric near-miss ${amount}`, () => {
    const text = `To redeem gold bars, the minimum is 430 PAXG; a separate balance is ${amount} PAXG.`
    const p = pair(text)
    const value = { action: 'redeem', bound: 'min', amount: '430', unit: 'PAXG', appliesTo: 'gold bars' }
    p.a = FactSchema.parse({ ...p.a, field: 'redemption', type: 'minimum', value })
    p.b = FactSchema.parse({ ...p.b, field: 'redemption', type: 'minimum', value: { ...value, amount } })
    return p
  })),
  changed('only true versus false', () => {
    const p = pair('Only verified customers can redeem through the issuer in USD.')
    const value = { via: 'issuer', who: 'verified_customers', payout: 'USD', only: true }
    p.a = FactSchema.parse({ ...p.a, field: 'redemption', type: 'redemption_route', value })
    p.b = FactSchema.parse({ ...p.b, field: 'redemption', type: 'redemption_route', value: { ...value, only: false } })
    return p
  }),
  changed('literal present only in a non-cited quote', () => {
    const p = pair()
    p.sources[0].sections[0].text += '\nThe issuer is Uncited Trust under a separate set of terms.'
    if (p.b.status === 'stated' && p.b.type === 'party') p.b.value.name = 'Uncited Trust'
    return p
  }),
  changed('literal stitched across citations', () => {
    const p = pair()
    const quote = 'Company Limited is a separate name appearing in this document.'
    p.sources[0].sections[0].text += `\n${quote}`
    p.b.citations.push({ ...p.b.citations[0], quote })
    if (p.b.status === 'stated' && p.b.type === 'party') p.b.value.name = 'Paxos Trust Company Limited'
    return p
  }),
]
