import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { readSourceFile as readFile } from '../source-cache'
import { expect } from 'vitest'

import { candidate } from '../../../evals/agentic/facts/tense-cases'
import { extractionInputs } from '../../../evals/agentic/facts/extraction'
import { decisionInputs } from '../../../evals/agentic/facts/decisions'
import { FactBundleSchema, FactSchema } from './schema'
import { agree, covers, mandatory } from './extract'
import { buildQueue, validateDecision } from './review'
import { renderFact, factDisclosures } from './render'
import { verifyFacts } from './verify'

const standard = () => candidate('standard', 'FAST is structured using ERC-3643 smart contracts.', 'token_standard', { standard: 'ERC-3643', subject: 'FAST' })
const context = { tenantId: '00000000-0000-4000-8000-000000000001', assetId: 'example', version: 1 }

it.each(['eligibility', 'transferRestrictions', 'issuer'] as const)('never covers %s with a token standard, even when mislabeled', field => {
  const { fact, sources } = standard()
  const parsed = FactSchema.parse({ ...fact, field })
  const bundle = { facts: [parsed], sources }
  expect(mandatory.some(item => covers(parsed, item))).toBe(false)
  const queue = buildQueue(bundle, context)
  const missing = queue.find(item => item.missing?.field === field && !item.missing.supplemental)!
  expect(() => validateDecision(bundle, context, { fingerprint: missing.fingerprint, decision: 'add', value: parsed, reason: 'Attempt to infer permissions.' })).toThrow('wrong_mandatory_item')
})

it.each(['standard', 'subject'])('rejects a %s absent from its own quote', key => {
  const { fact, sources } = standard()
  fact.value = { ...fact.value, [key]: 'invented' }
  expect(verifyFacts([fact], sources).dropped[0].reason).toContain(`literal_not_in_quote:${key}`)
  expect(agree({ facts: [fact] }, { facts: [fact] }, sources).agreed).toEqual([])
})

it.each(['fast', 'mmmeur'])('rejects %s chrome but accepts its body standard as supplemental', async id => {
  const input = (await extractionInputs()).find(input => input.id === id)!
  const fact = input.golden.find(fact => fact.type === 'token_standard')!
  expect(verifyFacts([fact], input.sources).verified).toHaveLength(1)
  const bundle = { facts: [fact], sources: input.sources }
  const item = buildQueue(bundle, context).find(item => item.missing?.type === 'token_standard')!
  expect(() => validateDecision(bundle, context, { fingerprint: item.fingerprint, decision: 'add', value: fact, reason: 'Body text states the standard.' })).not.toThrow()
  const nav = FactSchema.parse({ ...fact, scope: undefined, value: { standard: 'ERC-3643', subject: 'Resources' }, citations: [{ sourceId: id, page: 1, quote: 'How It Works\nResources ERC-3643ERC-3643 Overview\nERC3643 Association\nDINO Distribution Network' }] })
  expect(verifyFacts([nav], input.sources).dropped[0].reason).toBe('site_chrome')
  expect(() => validateDecision(bundle, context, { fingerprint: item.fingerprint, decision: 'add', value: nav, reason: 'Attempt to approve chrome.' })).toThrow('site_chrome')
  expect(renderFact(fact).text).toMatchSnapshot()
})

it('does not infer incorporation from a registered address', () => {
  const { fact, sources } = candidate('address', 'Example has its registered address in Jersey.', 'jurisdiction', { role: 'other', subject: 'Example', basis: 'incorporated_in', place: 'Jersey' })
  expect(verifyFacts([fact], sources).needsReview[0].reason).toBe('enum_cue_missing:basis')
})

it.each(['purchase', 'redemption', 'valuation'])('quotes issuer asides in %s markups', appliesTo => {
  const markup = 'a fee (which, as at the date set out above, is 25 bps)'
  const { fact } = candidate('aside', `The market cost includes ${markup}.`, 'price_source', { appliesTo, kind: 'market', publisher: 'market', frequency: null, markup })
  expect(renderFact(FactSchema.parse(fact)).text).toContain(`plus “${markup}” (as stated in the documents)`)
})

it.each([undefined, null])('omits an empty delivery clause (%s) and discloses the missing field', deliveryLocation => {
  const { fact } = candidate('route', 'The issuer redeems tokens in USDC under these terms.', 'redemption_route', { via: 'issuer', who: null, only: false, payoutAsset: 'USDC', deliveryLocation })
  const parsed = FactSchema.parse(fact)
  expect(renderFact(parsed).text).toBe('Redemption is through the issuer. Redemption pays out in USDC.')
  expect(factDisclosures(parsed)).toContain(`For redemption through the issuer, the documents do not state the delivery location.`)
})

it('moves missing price details into disclosures', () => {
  const { fact } = candidate('price', 'The price uses market pricing under these terms.', 'price_source', { appliesTo: 'purchase', kind: 'market', publisher: null, frequency: null })
  const parsed = FactSchema.parse(fact)
  expect(renderFact(parsed).text).not.toContain('not stated')
  expect(factDisclosures(parsed)).toHaveLength(3)
})

it.each(['United States', 'British Virgin Islands', 'Grand Duchy of Luxembourg', 'United Kingdom', 'Netherlands', 'Cayman Islands', 'the United States', 'Jersey'])('renders articles for %s without changing the copied value', place => {
  const { fact } = candidate('article', `Issuer is domiciled in ${place}.`, 'jurisdiction', { subject: 'Issuer', basis: 'domiciled_in', place })
  const parsed = FactSchema.parse(fact)
  expect(renderFact(parsed).text).toMatchSnapshot()
  expect(parsed.value).toHaveProperty('place', place)
})

it.each(['v2', 'v3'])('still parses and replays recorded %s bundles', async version => {
  const dir = `evals/agentic/facts/recorded/2026-12-11-extraction-${version}`
  for (const input of await decisionInputs([`${dir}/run-a`, `${dir}/run-b`])) {
    const bundle = FactBundleSchema.parse(input.bundle)
    const result = agree(bundle.extraction!.runA, bundle.extraction!.runB, bundle.sources)
    expect(result.needsReview.some(item => item.reason === 'extraction_schema')).toBe(false)
  }
}, 30000)

it('exports exactly the v6 model input with prepared chrome and no outputs', async () => {
  for (const { id, input } of await extractionInputs()) {
    const saved = JSON.parse(await readFile(`evals/agentic/facts/recorded/2026-12-11-extraction-${id === 'martelinvest' ? 'real' : 'v6'}/inputs/${id}.json`, 'utf8'))
    expect(saved).toEqual({ assetId: id, ...input })
    expect(saved.promptVersion).toBe(id === 'martelinvest' ? 'facts-extract-v7' : 'facts-extract-v6')
    expect(saved.schema.length).toBeLessThanOrEqual(8000)
    if (['fast', 'mmmeur'].includes(id)) expect(saved.sources[0].chrome.length).toBeGreaterThan(0)
  }
})
