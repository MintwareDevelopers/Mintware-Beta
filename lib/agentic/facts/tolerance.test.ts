import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { pair, polarityPairs, toleranceBadPairs } from '../../../evals/agentic/facts/tolerance-cases'
import { agree, extractionInput, factsMatch, reviewFactBundle, valuesMatch } from './extract'
import { anchorFact } from './spans'
import { FactBundleSchema, FactSchema } from './schema'
import { verifyFacts } from './verify'
import { factsPrompt, factsPromptV1 } from '../prompts/facts'
import { extractionInputs, scoreFacts } from '../../../evals/agentic/facts/extraction'
import { scopeMarkers } from './markers'

it.each(polarityPairs)('rejects qualifier loss in either direction: %s', (longer, shorter) => {
  expect(valuesMatch(longer, shorter, true, 'condition')).toBe(false)
  expect(valuesMatch(shorter, longer, true, 'condition')).toBe(false)
  expect(valuesMatch(longer, longer, true, 'condition')).toBe(true)
})
it.each([...scopeMarkers, 'not', 'no', 'non', 'never', 'neither', 'nor', 'without', 'excluding',
  'other than', 'before', 'after', 'until', 'within', 'up to', 'at least', 'minimum', 'maximum'])(
  'protects marker %s at both ends and preserves equal values', marker => {
    for (const longer of [`${marker} approved`, `approved ${marker}`]) {
      expect(valuesMatch(longer, 'approved', true, 'condition')).toBe(false)
      expect(valuesMatch(longer, longer, false, 'condition')).toBe(true)
    }
  })
it('keeps both individually verified polarity variants for review, never investor display', () => {
  for (const test of toleranceBadPairs.filter(p => /non-U.S.|not available|unless|within 1|up to 5|if approved/.test(p.name))) {
    const { a, b, sources } = test
    const result = agree({ facts: [a] }, { facts: [b] }, sources)
    expect(result.runs.a.verified, test.name).toHaveLength(1)
    expect(result.runs.b.verified, test.name).toHaveLength(1)
    expect(result.agreed).toEqual([])
    expect(result.needsReview).toMatchObject([{ reason: 'two_run_disagreement',
      runA: [{ value: a.value }], runB: [{ value: b.value }] }])
    const bundle = FactBundleSchema.parse({ sources, facts: [a], extraction: {
      promptVersion: 'facts-extract-v2', runA: { facts: [a] }, runB: { facts: [b] } } })
    expect(reviewFactBundle(bundle).verified).toEqual([])
  }
})
it('retains qualifiers inside the unchanged value while allowing harmless surrounding text', () => {
  expect(valuesMatch('non-US', 'no', true, 'condition')).toBe(false)
  expect(valuesMatch('Paxos Trust Company', 'Paxos Trust', true, 'name')).toBe(true)
  expect(valuesMatch('terms: not available', 'not available', true, 'condition')).toBe(true)
})

it.each(toleranceBadPairs)('withholds $name', ({ a, b, sources }) => {
  expect(agree({ facts: [a] }, { facts: [b] }, sources).agreed).toEqual([])
})
it('matches overlapping names and retains the shorter original plus both reviewer versions', () => {
  const { a, b, sources } = pair()
  if (a.status !== 'stated' || a.type !== 'party') throw Error('fixture')
  a.value.name = 'Paxos Trust'
  const result = agree({ facts: [a] }, { facts: [b] }, sources)
  expect(result.agreed).toHaveLength(1)
  expect(result.agreed[0].value).toEqual(a.value)
  expect(result.matches[0]).toMatchObject({ runA: { value: a.value }, runB: { value: b.value } })
  expect(result.needsReview).toEqual([])
  expect(agree({ facts: [b] }, { facts: [a] }, sources).agreed).toEqual(result.agreed)
  const bundle = FactBundleSchema.parse({ sources, facts: result.agreed,
    extraction: { promptVersion: 'facts-extract-v2', runA: { facts: [a] }, runB: { facts: [b] } } })
  expect(reviewFactBundle(bundle).agreementMatches).toEqual(result.matches)
  const scored = scoreFacts(result.agreed, [anchorFact(b, sources)]).scores[0]
  expect(scored).toMatchObject({ value: true, contradiction: false, unscored_needs_adjudication: false })
})
it('normalizes decimals without accepting quantity changes or guessing units', () => {
  const { a, b, sources } = pair('To redeem gold bars, the minimum is 430 PAXG (430.0 PAXG).')
  const value = { action: 'redeem', bound: 'min', amount: '430', unit: 'PAXG', appliesTo: 'gold bars' }
  const first = { ...a, field: 'redemption', type: 'minimum', value }
  const second = { ...b, field: 'redemption', type: 'minimum', value: { ...value, amount: '430.0' } }
  expect(agree({ facts: [first] }, { facts: [second] }, sources).agreed).toHaveLength(1)
  for (const [x, y] of [['430', '4300'], ['430', '430.1'], ['9007199254740992', '9007199254740993'], ['1 USD', '100 cents'], ['1%', '1'], ['balance -430 USD', '430 USD']]) {
    expect(valuesMatch(x, y, true)).toBe(false)
  }
  expect(valuesMatch({ unit: 'USD', amount: '1' }, { unit: 'cents', amount: '100' }, true)).toBe(false)
})
it('does not relax enum, boolean or direction equality even when spans overlap', () => {
  for (const key of ['right', 'role', 'who', 'via', 'action', 'power', 'kind', 'bound']) {
    expect(valuesMatch({ [key]: 'issuer' }, { [key]: 'issuer_extended' }, true)).toBe(false)
  }
  expect(valuesMatch({ only: true }, { only: false }, true)).toBe(false)
  expect(valuesMatch({ present: true }, { present: false }, true)).toBe(false)
  expect(valuesMatch({ bound: 'min' }, { bound: 'max' }, true)).toBe(false)
})
it('requires real overlap, not merely touching offsets', () => {
  const { a, b, sources } = pair()
  const first = anchorFact(a, sources), second = anchorFact(b, sources)
  second.citations[0].span!.start = first.citations[0].span!.end
  second.citations[0].span!.end++
  expect(factsMatch(first, second)).toBe(false)
})
it('checks literals across own citations without joining text and reports the failing literal', () => {
  const { a, sources } = pair()
  const quote = 'The registered domicile of this company is Canada under these terms.'
  sources[0].sections[0].text += `\n${quote}`
  if (a.status !== 'stated' || a.type !== 'party') throw Error('fixture')
  a.value.domicile = 'Canada'
  expect(verifyFacts([a], sources).dropped[0].reason).toBe('literal_not_in_quote:domicile:"Canada"')
  a.citations.push({ ...a.citations[0], quote })
  expect(verifyFacts([a], sources).verified).toHaveLength(1)
})
it('withholds ambiguous many-to-one containment instead of picking a convenient answer', () => {
  const { a, b, sources } = pair()
  if (a.status !== 'stated' || a.type !== 'party') throw Error('fixture')
  a.value.name = 'Paxos Trust'
  expect(agree({ facts: [a, { ...b, factId: 'extra' }] }, { facts: [b] }, sources).agreed).toEqual([])
})
it('separates unscored facts from contradictions and scored precision', () => {
  const { a, sources } = pair()
  const fact = anchorFact(a, sources)
  expect(scoreFacts([fact], []).scores[0]).toMatchObject({ value: false, contradiction: false, unscored_needs_adjudication: true })
  const changed = FactSchema.parse({ ...fact, value: { role: 'issuer', name: 'Other Trust' } })
  expect(scoreFacts([changed], [fact]).scores[0]).toMatchObject({ value: false, contradiction: true, unscored_needs_adjudication: false })
})
it('keeps v1 replay and full schema validation while the v2 reference stays compact', () => {
  const { a, sources } = pair()
  expect(factsPromptV1).not.toContain('Synthetic worked example')
  expect(factsPrompt).toContain('exact contiguous copy')
  expect(extractionInput(sources).schema.length).toBeLessThanOrEqual(8000)
  const bundle = FactBundleSchema.parse({ sources, facts: [a], extraction: {
    promptVersion: 'facts-extract-v1', runA: { facts: [a] }, runB: { facts: [a] } } })
  expect(reviewFactBundle(bundle).verified).toHaveLength(1)
  expect(verifyFacts([{ ...a, unexpected: true }], sources).verified).toEqual([])
})
it('keys OUSG Instant Redemption fees directly to the saved source', async () => {
  const input = (await extractionInputs()).find(i => i.id === 'ousg')!
  const fee = input.golden.find(f => f.factId === 'instant-redemption-fee')!
  expect(verifyFacts([fee], input.sources).verified).toHaveLength(1)
  expect(fee.value).toEqual({ action: 'redeem', rate: '0%', appliesTo: 'Instant Redemption', condition: '0% Fee' })
})

it('withholds repeated equal values at separate locations without generating duplicate agreed IDs', () => {
  const { a, b, sources } = pair('The issuer is Paxos Trust Company under these terms.', 'Under separate terms the issuer is Paxos Trust Company.')
  const result = agree({ facts: [a, b] }, { facts: [a, b] }, sources)
  expect(result.agreed).toEqual([])
  expect(result.needsReview.some(d => d.reason === 'two_run_ambiguous')).toBe(true)
})
