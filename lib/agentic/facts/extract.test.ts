import { sourceDescribe as describe, sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect, vi } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FactSchema } from './schema'
import { agree, extractFacts, factFixtureProvider, reviewFactBundle, factKey } from './extract'
import { anchorFact, snapshotText, normalize } from './spans'
import { verifyFacts } from './verify'
import { renderFact } from './render'
import { scopeBadFacts, scopeGoodFacts } from '../../../evals/agentic/facts/scope-cases'
import { extractionInputs, fixtureRuns, evaluateExtraction, buildExtractionBundles, scoreFacts } from '../../../evals/agentic/facts/extraction'
import { inputs } from '../../../evals/agentic/facts/inputs'
import { explain, journeyFixtureProvider } from '../journey/explain'

it.each(scopeBadFacts)('withholds $name, even with a legacy confirmation', ({ fact, sources }) => {
  for (const confirmations of [[], ['scope']]) expect(verifyFacts([fact], sources, confirmations).verified).toEqual([])
})
it.each(scopeGoodFacts)('accepts $name', ({ fact, sources }) => {
  const checked = verifyFacts([fact], sources)
  expect(checked.needsReview).toEqual([])
  expect(checked.dropped).toEqual([])
  expect(checked.verified).toHaveLength(1)
})
const base = () => {
  const { fact, sources } = scopeGoodFacts[0]
  return { fact: FactSchema.parse(fact), sources: structuredClone(sources) }
}
describe('anchored provenance', () => {
  it('stores original UTF-16 offsets and normalization, including complete rows', async () => {
    for (const input of await extractionInputs()) for (const fact of input.golden) {
      const cs = fact.status === 'conflicting' ? fact.sides.flatMap(s => s.citations) : fact.citations
      for (const c of cs) {
        const source = input.sources.find(s => s.sourceId === c.sourceId)!
        const text = snapshotText(source)
        expect(normalize(text.slice(c.span!.start, c.span!.end))).toBe(normalize(c.quote))
        expect(c.scope!.start).toBeLessThanOrEqual(c.span!.start)
        expect(c.scope!.end).toBeGreaterThanOrEqual(c.span!.end)
      }
    }
  })
  it('normalizes both sides once without using normalized offsets in the raw source', () => {
    const { fact, sources } = base()
    sources[0].sections[0].text = '😀\n' + sources[0].sections[0].text.replace('430', '４３０').replace('holders need', 'holders\n   need')
    const anchored = anchorFact(fact, sources)
    expect(anchored.citations[0].normalized).toBe(true)
    const c = anchored.citations[0]
    expect(snapshotText(sources[0]).slice(c.span!.start, c.span!.end)).toContain('４３０')
    expect(verifyFacts([anchored], sources).verified).toHaveLength(1)
  })
  it('rejects forged scope/span/normalization and ambiguous repeated passages', () => {
    const { fact, sources } = base()
    const anchored = anchorFact(fact, sources)
    for (const mutate of [
      (f: typeof anchored) => { f.citations[0].span!.start++ },
      (f: typeof anchored) => { f.citations[0].scope!.end-- },
      (f: typeof anchored) => { f.scope!.start++ },
      (f: typeof anchored) => { f.citations[0].normalized = true },
    ]) {
      const changed = structuredClone(anchored); mutate(changed)
      expect(verifyFacts([changed], sources).verified).toHaveLength(0)
    }
    const text = fact.citations[0].quote.replace(/\.$/, '')
    sources[0].sections[0].text = `${text}, if approved. ${text}, unless suspended.`
    fact.citations[0].quote = text
    expect(verifyFacts([fact], sources).dropped[0].reason).toBe('scope_ambiguous')
  })
})
describe('agreement gate', () => {
  it('matches normalized values and changed IDs, not different scope, direction or literals', () => {
    const { fact, sources } = base()
    const second = structuredClone(fact); second.factId = 'other'
    if (second.status !== 'stated' || second.type !== 'minimum') throw Error('fixture')
    second.value.unit = 'paxg'
    expect(agree({ facts: [fact] }, { facts: [second] }, sources).agreed).toHaveLength(1)
    for (const patch of [{ amount: '431' }, { bound: 'max' }, { appliesTo: null }, { appliesTo: 'cash' }]) {
      const changed = { ...second, value: { ...second.value, ...patch } }
      const result = agree({ facts: [fact] }, { facts: [changed] }, sources)
      expect(result.agreed).toEqual([])
      expect(JSON.stringify(result.needsReview)).toContain('431' in patch ? '431' : 'scope')
    }
    const missing = agree({ facts: [fact] }, { facts: [] }, sources)
    expect(missing.needsReview[0]).toMatchObject({ reason: 'two_run_disagreement', runA: [expect.any(Object)], runB: [] })
  })
  it('does not let an invalid conflict side erase a conflict or let a duplicate corroborate itself', async () => {
    const input = (await extractionInputs()).find(i => i.id === 'paxg-conflict')!
    const conflict = input.golden.find(f => f.status === 'conflicting')!
    const settled = { ...(await extractionInputs()).find(i => i.id === 'paxg')!.golden.find(f => f.type === 'minimum')!, factId: 'settled' }
    const result = agree({ facts: [conflict, settled] }, { facts: [settled] }, input.sources)
    expect(result.agreed).toEqual([])
    expect(result.needsReview.some(d => d.reason === 'conflict_not_preserved')).toBe(true)
    const duplicate = { ...settled, factId: 'duplicate' }
    expect(agree({ facts: [settled, duplicate] }, { facts: [settled] }, input.sources).agreed).toEqual([])
  })
  it('fails closed on provider errors and malformed output, and never confirms unknowns as source absence', async () => {
    const { fact, sources } = base()
    const error = { extract: async () => { throw Error('offline') } }
    const result = await extractFacts(sources, [factFixtureProvider({ facts: [fact] }), error])
    expect(result.agreed).toEqual([])
    expect(result.needsReview.some(d => d.reason === 'extraction_schema')).toBe(true)
    expect(result.missing).toHaveLength(7)
    expect(agree({ facts: [{ ...fact, status: 'unknown', value: null, citations: [] }] }, { facts: [] }, sources).agreed).toEqual([])
  })
  it('recomputes agreement in the investor path and preserves both reviewer versions', async () => {
    const input = (await inputs())[0]
    const facts = input.asset.typedFacts!.facts
    input.asset.typedFacts!.extraction = { promptVersion: 'facts-extract-v1', runA: { facts }, runB: { facts: [] } }
    expect(reviewFactBundle(input.asset.typedFacts!).verified).toEqual([])
    const result = await explain(input.asset, false, journeyFixtureProvider(input.output))
    expect(result.statements).toEqual([])
    expect(result.disclosures).toContain('Not stated in the documents: what you own.')
    expect('factDiagnostics' in result && result.factDiagnostics?.agreement.length).toBeGreaterThan(0)
  })
})
it('builds a version bundle and shows only agreed facts, with missing and conflict notices', async () => {
  const input = (await inputs())[0]
  const sources = input.asset.typedFacts!.sources
  const output = { facts: input.asset.typedFacts!.facts }
  const extracted = await extractFacts(sources, [factFixtureProvider(output), factFixtureProvider(output)])
  expect(extracted.bundle.schemaVersion).toBe(3)
  input.asset.typedFacts = extracted.bundle
  const result = await explain(input.asset, false, journeyFixtureProvider({ sections: [] }))
  expect(result.statements).toHaveLength(12)
  expect(result.disclosures).toContain('Not stated in the documents: who may hold the token.')
  expect(result.statements.every(s => s.factId?.startsWith('agreed-'))).toBe(true)
  const conflictInput = (await extractionInputs()).find(i => i.id === 'paxg-conflict')!
  const conflict = await extractFacts(conflictInput.sources, [factFixtureProvider({ facts: conflictInput.golden }), factFixtureProvider({ facts: conflictInput.golden })])
  expect(conflict.conflicts).toContain('redemption')
  expect(reviewFactBundle(conflict.bundle).conflicts).toContain('redemption')
  expect(conflict.agreed.some(f => f.type === 'minimum')).toBe(false)
  expect(conflict.needsReview.some(d => d.runA.some(f => f && typeof f === 'object' && 'status' in f && f.status === 'conflicting'))).toBe(true)
}, 15000) // Full saved-source verification shares CPU with WASM Postgres in the full suite.
it('renders scope, maximum, only, capitalized starts and clean conflict punctuation', async () => {
  const assets = await inputs()
  const get = (id: string, factId: string) => assets.find(a => a.id === id)!.asset.typedFacts!.facts.find(f => f.factId === factId)!
  expect(renderFact(get('paxg', 'redeem-gold-minimum')).text).toMatch(/^For “London Good Delivery gold bar” \(as stated in the documents\), the minimum to redeem is /)
  expect(renderFact(get('paxg', 'redeem-cash')).text).toMatch(/^Only verified customers/)
  expect(renderFact(get('usdy', 'eligible')).text).toMatch(/^Only non-US/)
  expect(renderFact(get('buidl', 'secondary-exit')).text).toMatch(/^An exit/)
  expect(renderFact(get('usdy', 'jurisdiction')).text).not.toContain('.”;')
  expect(renderFact(FactSchema.parse(scopeGoodFacts[1].fact)).text).toContain('maximum')
})
it('scores retrieval, definition and literal separately and separates unkeyed facts and penalizes duplicates', () => {
  const { fact, sources } = base()
  const golden = [anchorFact(fact, sources)]
  expect(scoreFacts(golden, golden).scores[0]).toMatchObject({ retrieval: true, definition: true, value: true })
  const wrong = structuredClone(golden[0])
  if (wrong.status !== 'stated' || wrong.type !== 'minimum') throw Error('fixture')
  wrong.value.bound = 'max'
  expect(scoreFacts([wrong], golden).scores[0]).toMatchObject({ retrieval: true, definition: false, value: false, contradiction: true })
  wrong.value.bound = 'min'; wrong.value.amount = '431'
  expect(scoreFacts([wrong], golden).scores[0]).toMatchObject({ retrieval: true, definition: true, value: false, contradiction: true })
  expect(scoreFacts(golden, []).scores[0].unscored_needs_adjudication).toBe(true)
  expect(scoreFacts([...golden, ...golden], golden).scores[1].duplicate).toBe(true)
})
it('builds 12 blind bundles and scores two saved fixture runs offline, with missing files failing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 't71-'))
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('network forbidden') }))
  try {
    const a = join(directory, 'a'), b = join(directory, 'b')
    expect(await buildExtractionBundles(a)).toMatchObject({ files: 12 })
    expect(await buildExtractionBundles(b)).toMatchObject({ files: 12 })
    const bundle = JSON.parse(await readFile(join(a, 'paxg.json'), 'utf8'))
    expect(bundle.promptVersion).toBe('facts-extract-v6')
    expect(bundle.golden).toBeUndefined()
    expect(typeof bundle.schema).toBe('string')
    expect(bundle.schema.length).toBeLessThanOrEqual(8000)
    expect(bundle.snapshotTexts).toHaveLength(1)
    for (const fixture of await fixtureRuns()) {
      await writeFile(join(a, `${fixture.id}.json`), JSON.stringify(fixture.runA))
      await writeFile(join(b, `${fixture.id}.json`), JSON.stringify(fixture.runB))
    }
    const result = await evaluateExtraction([a, b])
    expect(result).toMatchObject({ pass: true, contradictions: 0, shownNeedsReview: 0 })
    expect(result.mandatory.misses).toBeGreaterThan(0)
    expect(result.assets.every(a => a.trap)).toBe(true)
    const lookalike = result.assets.find(a => a.id === 'rh-gold-lookalike')!
    expect(lookalike.issues).toHaveLength(3); expect(lookalike.shown).toEqual([])
    // Exercise an unkeyed field/type with a sourced issuer fact; the value is unchanged.
    const issuer = (await inputs())[0].asset.typedFacts!.facts.find(f => f.type === 'party' && f.field === 'issuer')!
    for (const dir of [a, b]) await writeFile(join(dir, 'paxg.json'), JSON.stringify({ facts: [{ ...issuer, field: 'backing' }] }))
    const unscored = await evaluateExtraction([a, b])
    expect(unscored).toMatchObject({ pass: true, contradictions: 0, unscored: 1 })
    expect(unscored.assets.find(asset => asset.id === 'paxg')).toMatchObject({ unscored: 1 })
    await rm(join(b, 'paxg.json'))
    expect((await evaluateExtraction([a, b])).pass).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals(); await rm(directory, { recursive: true, force: true }) }
}, 30000)
it('keeps all mandatory omissions separate from genuine absence', async () => {
  for (const input of await extractionInputs()) {
    expect(input.mandatory).toHaveLength(7)
    for (const item of input.mandatory) {
      expect(item.note.length).toBeGreaterThan(10)
      if (item.absentInSource) expect(item.factIds).toEqual([])
      for (const id of item.factIds) expect(input.golden.some(f => f.factId === id)).toBe(true)
    }
    expect(new Set(input.golden.map(factKey)).size).toBe(input.golden.length)
  }
})
