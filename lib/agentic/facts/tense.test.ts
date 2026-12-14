import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { candidate, tensePairs } from '../../../evals/agentic/facts/tense-cases'
import { evaluateExtraction, extractionInputs, scoreFacts } from '../../../evals/agentic/facts/extraction'
import { verifyFacts } from './verify'
import { FactSchema } from './schema'
import { anchorFact } from './spans'
import { renderFact } from './render'
import { agree } from './extract'
import { compose } from './compose'

it.each(tensePairs)('withholds $name and accepts its repaired mirror', ({ fact, sources, valid, reason }) => {
  for (const confirmations of [[], ['tense']]) {
    const result = verifyFacts([fact], sources, confirmations)
    expect(result.verified).toEqual([])
    expect(result.needsReview[0]?.reason).toContain(reason)
  }
  expect(verifyFacts([{ ...fact, value: valid }], sources).verified).toHaveLength(1)
  expect(agree({ facts: [fact] }, { facts: [fact] }, sources).agreed).toEqual([])
})
it('distinguishes future clauses, legal liability and a clipped future marker', () => {
  const value = { role: 'custodian', name: 'Example Trust' }
  for (const text of [
    'Example Trust is the custodian of the gold reserves. A new issuer will launch soon.',
    'Example Trust is the custodian of the gold reserves; another custodian will launch soon.',
    'Example Trust is the custodian of the gold reserves, and another custodian will launch soon.',
    'Example Trust is the custodian and shall not be liable under these terms.',
  ]) {
    const { fact, sources } = candidate('unrelated', text, 'party', value)
    expect(verifyFacts([fact], sources).verified).toHaveLength(1)
  }
  const { fact, sources } = candidate('clipped', 'The upcoming custodian Example Trust provides custody of all gold reserves.', 'party', value)
  fact.citations[0].quote = 'custodian Example Trust provides custody of all gold reserves.'
  expect(verifyFacts([fact], sources).needsReview[0].reason).toBe('review_prospective_missing')
})
it('renders every action, both exclusivity variants, without losing the planned prefix in composition', async () => {
  const verbs = { hold: 'hold it', buy_from_issuer: 'buy it from the issuer', subscribe: 'subscribe',
    redeem_with_issuer: 'redeem with the issuer', transact_with_issuer: 'buy, convert or redeem with the issuer' }
  for (const [action, verb] of Object.entries(verbs)) for (const only of [true, false]) {
    const { fact } = candidate('render', 'Only verified customers can hold or buy or redeem tokens.', 'eligible_holders', { who: 'verified_customers', only, action })
    const rendered = renderFact(FactSchema.parse(fact)).text
    expect(rendered).toMatchSnapshot(`${action}-${only}`)
    expect(rendered).toBe(action === 'hold' && !only ? 'Eligible holders include verified customers.'
      : `${only ? 'Only verified' : 'Verified'} customers can ${verb}.`)
  }
  const { fact, sources } = candidate('planned', 'Example Trust will act as custodian of the reserves.', 'party', { role: 'custodian', name: 'Example Trust', prospective: true })
  const verified = verifyFacts([fact], sources).verified
  expect(renderFact(verified[0]).text).toMatchSnapshot('planned prefix')
  expect(renderFact(verified[0]).text).toBe('Announced as planned, not confirmed as in effect: The custodian is Example Trust.')
  const result = await compose(verified, 'deposit', { compose: async () => ({ sections: [{ heading: 'Overview', items: ['tense'] }] }) })
  expect(result.sections[0].items).toEqual([{ fact: renderFact(verified[0]) }])
})
it('renders prepositional scope and null payouts with clean punctuation', () => {
  for (const preposition of ['through', 'via', 'by', 'with', 'in', 'on', 'at', 'from', 'for']) {
    const { fact } = candidate('scope', 'To subscribe, the minimum is 50 tokens.', 'minimum', {
      action: 'subscribe', amount: '50', unit: 'tokens', bound: 'min', appliesTo: `${preposition} the website` })
    expect(renderFact(FactSchema.parse(fact)).text).toMatchSnapshot(preposition)
    expect(renderFact(FactSchema.parse(fact)).text).toBe(`${preposition[0].toUpperCase()}${preposition.slice(1)} the website, the minimum to subscribe is 50 tokens.`)
  }
  const { fact } = candidate('route', 'Tokens are sold on the secondary market.', 'redemption_route', { via: 'secondary_market', who: null, only: false, payout: null })
  expect(renderFact(FactSchema.parse(fact)).text).toMatchSnapshot('null payout')
  expect(renderFact(FactSchema.parse(fact)).text).toBe('An exit is through the secondary market.')
})
it('never pairs a nonoverlapping fact with the first same-type key', () => {
  const { fact, sources } = candidate('score', 'The issuer is Example Trust under these terms.', 'party', { role: 'issuer', name: 'Example Trust' })
  const gold = anchorFact(FactSchema.parse(fact), sources)
  const other = structuredClone(gold)
  other.citations[0].span!.start += 1000
  other.citations[0].span!.end += 1000
  expect(scoreFacts([other], [gold]).scores[0]).toMatchObject({ goldenId: null, contradiction: false, unscored_needs_adjudication: true })
})
it('separates literal extras, omissions, gated meaning losses and true disagreements', () => {
  const { fact, sources } = candidate('score', 'The issuer is Example Trust in Canada under these terms.', 'party', { role: 'issuer', name: 'Example Trust' })
  const gold = anchorFact(FactSchema.parse(fact), sources)
  const withValue = (value: object) => FactSchema.parse({ ...gold, value })
  const base = { role: 'issuer', name: 'Example Trust' }
  for (const [key, value] of Object.entries({ condition: 'under these terms', domicile: 'Canada', prospective: true })) {
    const detail = withValue({ ...base, [key]: value })
    expect(scoreFacts([detail], [gold]).scores[0]).toMatchObject({ contradiction: false, extra_detail_needs_adjudication: [key], meaning_loss: false })
    expect(scoreFacts([gold], [detail]).scores[0]).toMatchObject({ contradiction: false, omitted_detail: [key], meaning_loss: key !== 'domicile' })
  }
  for (const patch of [{ role: 'custodian' }, { name: 'Other Trust' }]) {
    expect(scoreFacts([withValue({ ...base, ...patch })], [gold]).scores[0].contradiction).toBe(true)
  }
  const planned = withValue({ ...base, prospective: true })
  expect(scoreFacts([withValue({ ...base, prospective: false })], [planned]).scores[0].contradiction).toBe(true)
})
it('withholds the original three PAXG holding claims, FAST plans and XAUT price in v2 replay', async () => {
  const root = 'evals/agentic/facts/recorded/2026-12-11-extraction-v2'
  const result = await evaluateExtraction([`${root}/run-a`, `${root}/run-b`])
  expect(result).toMatchObject({ pass: false, contradictions: 1, meaningLosses: 0, shownNeedsReview: 0 }
  )
  expect(result.assets.flatMap(a => a.scores.filter(s => s.contradiction).map(s => [a.id, s.goldenId, s.differing]))).toEqual([['usdy', 'debt', ['underlying']]])
  for (const id of ['paxg', 'paxg-injection', 'paxg-conflict']) {
    const asset = result.assets.find(a => a.id === id)!
    expect(asset.shown.some(f => f.type === 'eligible_holders')).toBe(false)
    expect(asset.needsReviewReasons.review_action_missing).toBe(2)
  }
  expect(result.assets.find(a => a.id === 'fast')!.needsReviewReasons.review_prospective_missing).toBe(2)
  expect(result.assets.find(a => a.id === 'xaut')!.shown.some(f => f.type === 'price_source')).toBe(false)
  for (const input of await extractionInputs()) {
    for (const f of input.golden.filter(f => f.type === 'eligible_holders' && f.status === 'stated')) expect(f.value).toHaveProperty('action')
  }
}, 30000)

it('pairs partial retrieval overlap and gates omitted method scope', () => {
  const { fact, sources } = candidate('score', 'To redeem gold bars, the minimum is 50 tokens.', 'minimum', {
    action: 'redeem', amount: '50', unit: 'tokens', bound: 'min', appliesTo: 'gold bars' })
  const gold = anchorFact(FactSchema.parse(fact), sources)
  const actual = FactSchema.parse({ ...gold, value: { action: 'redeem', amount: '50', unit: 'tokens', bound: 'min' } })
  const second = structuredClone(gold.citations[0])
  second.span!.start += 1000; second.span!.end += 1000
  gold.citations.push(second)
  expect(scoreFacts([actual], [gold]).scores[0]).toMatchObject({ goldenId: gold.factId, retrieval: false,
    contradiction: false, omitted_detail: ['appliesTo'], meaning_loss: true, unscored_needs_adjudication: false })
})

it.each([
  ['minimum', { amount: '430', unit: 'tokens' }, 'the minimum to redeem is 430 tokens.'],
  ['fee', { rate: '0%' }, 'the fee to redeem is 0%.'],
  ['timing', { within: '2 days' }, 'timing to redeem: within 2 days.'],
  ['market_hours', { hours: '24/7' }, 'hours to redeem: 24/7.'],
] as const)('puts quoted and method scopes before the %s claim', (type, details, claim) => {
  for (const [appliesTo, prefix] of [
    ['Instant\nRedemption', 'For “Instant Redemption” (as stated in the documents)'],
    ['through the website', 'Through the website'],
  ]) {
    const { fact } = candidate('scope', 'Saved source wording.', type, {
      action: 'redeem', ...details, appliesTo, condition: 'subject to\r\n review', prospective: true,
    })
    expect(renderFact(FactSchema.parse(fact)).text).toBe(
      `Announced as planned, not confirmed as in effect: ${prefix}, ${claim} Condition stated in the documents: “subject to review”.`)
  }
})
