import type { Fact, FactType, Value } from './schema'
import { shortPayout, shortFrequency, methodPhrase } from './shapes'

export const labels = {
  claim: 'what you own', backing: 'what backs the token', eligibility: 'who can participate',
  redemption: 'how to get your money or assets back', issuer: 'who issues the token', custodian: 'who holds the assets',
  markOrNavSource: 'how the price is set', marketHours: 'when you can transact',
  transferRestrictions: 'restrictions and issuer powers', jurisdiction: 'the issuer’s jurisdiction',
} as const
const who = {
  anyone: 'anyone', verified_customers: 'verified customers', accredited_investors: 'accredited investors',
  qualified_purchasers: 'qualified purchasers', non_us_persons: 'non-US people and companies', institutions: 'institutions',
}
const powers = { freeze: 'freeze tokens', seize: 'seize tokens', refuse_redemption: 'refuse redemption', mint_for_fees: 'issue new tokens to collect fees, diluting existing tokens', pause: 'pause activity', allowlist: 'control the allowlist', refuse_transfer: 'refuse transfers' }
const rights = { beneficial_ownership: 'beneficial ownership of', debt_claim: 'a debt claim linked to', fund_share: 'a share in', price_tracker: 'price exposure to', llc_membership: 'an LLC membership interest in', other: 'other rights linked to' }
const placeName = (place: string) => /^(?:United States|British Virgin Islands|Grand Duchy of .+|United Kingdom|Netherlands|Cayman Islands)$/i.test(place) ? `the ${place}` : place
const inline = (text: string) => text.replace(/\s+/g, ' ').trim()
const quoted = (label: string, text: string) => ` ${label} stated in the documents: “${inline(text)}”.`
const holderActions = { hold: 'hold it', buy_from_issuer: 'buy it from the issuer', subscribe: 'subscribe',
  redeem_with_issuer: 'redeem with the issuer', transact_with_issuer: 'buy, convert or redeem with the issuer', invest: 'invest' }
const plural = (subject: string) => !/^(?:Paxos|Ondo Finance|TG Commodities)$/i.test(subject) && !/\b(?:Ltd|Inc|S\.A\.)\.?$/i.test(subject)
  && /\b[A-Z][a-zA-Z]*s$/.test(subject)
// Templates are code-owned; value strings have passed literal verification against saved quotes.
function sentence<T extends FactType>(type: T, value: Value<T>, quotes = ''): string {
  const v = value as Value<FactType>
  switch (type) {
    case 'backing_asset': return `The filing describes the backing: “${inline((v as Value<'backing_asset'>).description)}”.`
    case 'token_standard': {
      const x = v as Value<'token_standard'>
      return `${x.subject} ${plural(x.subject) ? 'use' : 'uses'} the ${x.standard} token standard (as stated in the documents).`
    }
    case 'holder_right': {
      const x = v as Value<'holder_right'>
      return `The token gives you ${rights[x.right]} ${x.underlying}.`
    }
    case 'reserve_ratio': {
      const x = v as Value<'reserve_ratio'>
      return `Each token represents ${x.units} ${x.of}.`
    }
    case 'party': {
      const x = v as Value<'party'>
      return `The ${x.role.replaceAll('_', ' ')} is ${x.name}${x.domicile ? `, based in ${x.domicile}` : ''}.`
    }
    case 'eligible_holders': {
      const x = v as Value<'eligible_holders'>
      if (!x.action) return 'Not stated in the documents: the eligible action.'
      const accreditation = x.condition && /provide information supporting their accreditation status/i.test(x.condition)
      const onboarding = x.condition && /complete anti-money laundering and know-your-customer processes/i.test(x.condition)
      const person = accreditation && x.who === 'verified_customers' ? `customers who provide accreditation information${onboarding ? ' and complete KYC/AML' : ''}` : x.who === 'residents_of' ? `residents of ${x.region?.startsWith('the ') ? '' : 'the '}${x.region}` : who[x.who]
      if (x.action === 'hold' && !x.only) return `Eligible holders include ${person}.`
      return `${x.only ? 'Only ' : ''}${person} can ${holderActions[x.action]}.`
    }
    case 'excluded_jurisdictions': return `Excluded places: ${(v as Value<'excluded_jurisdictions'>).places.join(', ')}.`
    case 'redemption_route': {
      const x = v as Value<'redemption_route'>
      const payout = x.payoutAsset ?? (x.payout && shortPayout(x.payout) ? x.payout : null)
      const route = x.via === 'none' ? 'There is no redemption route.' : `${x.only ? (x.who ? `Only ${who[x.who]} can redeem; ` : 'The only route is: ') : (x.who ? `For ${who[x.who]}, ` : '')}${x.via === 'issuer' ? 'redemption is through the issuer' : 'an exit is through the secondary market'}.`
      if (x.via === 'none') return `${route}${payout ? ` Documented payout asset: ${payout}.` : ''}${x.deliveryLocation ? ` Delivery location: ${x.deliveryLocation}.` : ''}`
      const delivery = x.deliveryLocation ? `, delivered in ${x.deliveryLocation}` : ''
      const payoutText = payout && shortPayout(payout) ? `${x.via === 'secondary_market' ? 'An exit' : 'Redemption'} pays out in ${payout}${delivery}.` : x.deliveryLocation ? `Delivery is in ${x.deliveryLocation}.` : ''
      return `${route}${payoutText ? ` ${payoutText}` : ''}`
    }
    case 'minimum': {
      const x = v as Value<'minimum'>
      const bound = x.bound === 'max' ? 'maximum' : 'minimum'
      return `${x.appliesTo ? `The ${bound} to ${x.action}` : `To ${x.action}, the ${bound}`} is ${x.amount} ${x.unit}.`
    }
    case 'fee': {
      const x = v as Value<'fee'>
      const action = { acquisition: 'acquisition', asset_management: 'asset management', disposition: 'disposition' }
      if (x.action in action) return `The ${action[x.action as keyof typeof action]} fee is ${x.rate ?? `${x.amount} ${x.unit}`}.`
      return `The fee to ${x.action} is ${[x.rate, x.amount ? `${x.amount} ${x.unit}` : null].filter(Boolean).join(' plus ')}.`
    }
    case 'timing': {
      const x = v as Value<'timing'>
      return `Timing to ${x.action}: ${[x.within ? `within ${x.within}` : null, x.schedule].filter(Boolean).join('. ')}.`
    }
    case 'issuer_powers': {
      const x = v as Value<'issuer_powers'>
      return `The issuer ${x.present ? 'can' : 'cannot'} ${powers[x.power]}.`
    }
    case 'price_source': {
      const x = v as Value<'price_source'>
      const kinds = { nav: 'net asset value', oracle: 'an oracle feed', market: 'market pricing', accrual: 'accrued yield', manager_valuation: 'manager valuation', fixed_offering: 'a fixed offering price' }
      const markup = x.markup ? ` plus “${inline(x.markup)}” (as stated in the documents)` : ''
      if (x.appliesTo === 'purchase') return `When buying from the issuer, the cost ${x.publisher ? 'is' : 'uses'} ${x.publisher ?? kinds[x.kind]}${markup}.`
      if (x.appliesTo === 'redemption') return `On redemption, the price uses ${x.publisher ?? kinds[x.kind]}${markup}.`
      return `The price uses ${kinds[x.kind]}${markup}.${x.publisher ? ` Publisher: ${x.publisher}.` : ''}${x.frequency && shortFrequency(x.frequency) ? ` Frequency: ${x.frequency}.` : ''}`
    }
    case 'market_hours': {
      const x = v as Value<'market_hours'>
      return `Hours to ${x.action}: ${x.hours}.`
    }
    case 'jurisdiction': {
      const x = v as Value<'jurisdiction'>
      const basis = { domiciled_in: 'domiciled in', regulated_in: 'regulated in', governing_law: 'governed by the law of', incorporated_in: 'incorporated in' }
      const subject = /^issuer$/i.test(x.subject ?? '') ? 'The issuer' : x.subject
      const role = x.role && x.role !== 'issuer' ? `The ${x.role === 'manager' ? 'fund manager' : x.role === 'other' ? 'other party' : x.role.replaceAll('_', ' ')}, ` : ''
      const wording = x.basis === 'domiciled_in' && /\bbased in\b|[a-z]+-based/i.test(quotes) ? 'based in' : x.basis && basis[x.basis]
      return x.basis && subject ? `${role}${subject}${role ? ',' : ''} ${!role && plural(subject) ? 'are' : 'is'} ${wording} ${placeName(x.place)}.` : `Jurisdiction reported without a stated basis: ${x.place}.`
    }
  }
  throw Error('unsupported_fact_type')
}
function completeSentence(type: FactType, value: Value<FactType>, quotes = '') {
  let text = inline(sentence(type, value, quotes))
  if (type === 'price_source') {
    const price = value as Value<'price_source'>
    if (price.appliesTo && price.appliesTo !== 'valuation' && price.frequency && shortFrequency(price.frequency) && price.frequency !== 'at the time of purchase') text += ` Frequency: ${inline(price.frequency)}.`
  }
  if (type !== 'price_source' && 'appliesTo' in value && value.appliesTo) {
    const scope = inline(value.appliesTo)
    const prefix = methodPhrase(scope) ? scope : `For “${scope}” (as stated in the documents)`
    text = `${prefix}, ${text.charAt(0).toLowerCase()}${text.slice(1)}`
  }
  if (value.condition) text += quoted('Condition', value.condition)
  if ('payout' in value && value.payout && !shortPayout(value.payout)) text += quoted('Payout wording', value.payout)
  if ('frequency' in value && value.frequency && !shortFrequency(value.frequency)) text += quoted('Frequency wording', value.frequency)
  return (value.prospective ? 'Announced as planned, not confirmed as in effect: ' : '') + text.charAt(0).toUpperCase() + text.slice(1)
}
const unknownLabels: Partial<Record<FactType, string>> = {
  token_standard: 'the token standard', reserve_ratio: 'the reserve ratio', eligible_holders: 'who may hold the token',
  redemption_route: 'issuer redemption terms', minimum: 'the minimum amount to transact',
  fee: 'transaction fees', timing: 'transaction timing', issuer_powers: 'issuer powers',
}
export function renderFact(fact: Fact) {
  const text = fact.status === 'unknown' ? `Not stated in the documents: ${unknownLabels[fact.type] ?? labels[fact.field]}.`
    : fact.status === 'conflicting' ? `The documents disagree: ${fact.sides.map((s, i) => `${i === 0 ? 'one says' : 'another says'} “${completeSentence(fact.type, s.value, s.citations.map(c => c.quote).join(' ')).replace(/\.$/, '')}”`).join('; ')}.`
      : completeSentence(fact.type, fact.value, fact.citations.map(c => c.quote).join(' '))
  const citations = fact.status === 'conflicting' ? fact.sides.flatMap(s => s.citations) : fact.citations
  return { factId: fact.factId, field: fact.field, type: fact.type, status: fact.status, text, citations, disclosures: factDisclosures(fact) }
}
export type RenderedFact = ReturnType<typeof renderFact>

/** Missing optional details belong with disclosures, never spliced into investor sentences. */
export function factDisclosures(fact: Fact): string[] {
  const sides = fact.status === 'conflicting' ? fact.sides : fact.status === 'stated' ? [fact] : []
  return [...new Set(sides.flatMap(({ value }) => {
    const missing: string[] = []
    let scope = ''
    if (fact.type === 'redemption_route') {
      const x = value as Value<'redemption_route'>
      if (x.via === 'none') return []
      scope = x.via === 'issuer' ? 'redemption through the issuer' : 'the secondary-market exit'
      if (!(x.payoutAsset ?? x.payout)) missing.push('the redemption payout asset')
      if (!x.deliveryLocation) missing.push('the delivery location')
    }
    if (fact.type === 'price_source') {
      const x = value as Value<'price_source'>
      scope = x.kind === 'fixed_offering' ? 'the fixed offering price' : x.appliesTo === 'purchase' ? 'the purchase price' : x.appliesTo === 'redemption' ? 'the redemption price' : 'the valuation price'
      if (!x.publisher) missing.push('the price publisher')
      if (!x.frequency && x.kind !== 'fixed_offering') missing.push('the price frequency')
      if (x.appliesTo === 'purchase' && x.kind !== 'fixed_offering' && !x.markup) missing.push('the purchase markup')
    }
    const keys: Record<string, string[]> = { 'the price publisher': ['publisher'], 'the price frequency': ['frequency'], 'the purchase markup': ['markup'], 'the redemption payout asset': ['payoutAsset', 'payout'], 'the delivery location': ['deliveryLocation'] }
    return missing.filter(label => !sides.some(side => keys[label].some(key => (side.value as Record<string, unknown>)[key]))).map(label => `For ${scope}, the documents do not state ${label}.`)
  }))]
}
