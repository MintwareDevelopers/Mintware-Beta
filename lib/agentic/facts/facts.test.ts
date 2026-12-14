import { sourceDescribe as describe, sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tensePairs } from '../../../evals/agentic/facts/tense-cases'
import { scopeBadFacts } from '../../../evals/agentic/facts/scope-cases'
import { FactSchema, FactBundleSchema } from './schema'
import { verifyFacts } from './verify'
import { renderFact } from './render'
import { compose, checkFraming, framing, isSafetyFact } from './compose'
import { badFacts, badFraming, minimum, renderCases, source } from '../../../evals/agentic/facts/cases'
import { inputs, buildBundles } from '../../../evals/agentic/facts/inputs'
import { evaluate } from '../../../evals/agentic/facts/evaluate'
import { explain, journeyFixtureProvider } from '../journey/explain'
import { AssetVersionSchema } from '../domain'
import { draftArtifactDigest } from '../dossier/map'
import { fixture } from '../../../evals/agentic/journey/fixtures'
import { prepare } from '../journey/prepare'

describe('typed fact verification', () => {
  it.each(badFacts)('does not verify $name', ({ fact }) => {
    const result = verifyFacts([fact], [source])
    expect(result.verified).toEqual([])
    expect(result.dropped.length + result.needsReview.length).toBe(1)
  })
  it('accepts literals, normalized numbers, full rows and two distinct conflict sides', () => {
    expect(verifyFacts([minimum], [source]).verified).toMatchObject([minimum])
    const conflict = FactSchema.parse(renderCases.at(-1))
    expect(verifyFacts([conflict], [source]).needsReview[0].reason).toBe('legacy_jurisdiction_role')
    expect(verifyFacts([renderCases[1]], [source]).verified).toHaveLength(1)
  })
  it('does not salvage either side of a broken conflict', () => {
    const conflict = FactSchema.parse(renderCases.at(-1))
    if (conflict.status !== 'conflicting') throw Error('fixture')
    conflict.sides[1].citations[0].quote = 'Invented but sufficiently long evidence for another country.'
    expect(verifyFacts([conflict], [source])).toMatchObject({ verified: [], dropped: [{ reason: 'citation_not_verified' }] })
  })
  it('requires explicit enum confirmation and cannot confirm missing literals or provenance', () => {
    const wrongRole = badFacts.find(c => c.name === 'wrong party role')!.fact
    expect(verifyFacts([wrongRole], [source]).needsReview).toHaveLength(1)
    expect(verifyFacts([wrongRole], [source], ['bad']).verified).toHaveLength(1)
    for (const name of ['invented name', 'fake quote', 'conflict one side']) {
      expect(verifyFacts([badFacts.find(c => c.name === name)!.fact], [source], ['bad', 'min']).verified).toEqual([])
    }
    const both = { ...(wrongRole as object), value: { role: 'custodian', name: 'Invented Trust' } }
    expect(verifyFacts([both], [source], ['bad'])).toMatchObject({ verified: [], dropped: [{ reason: 'literal_not_in_quote:name:"Invented Trust"'  }] })
  })
  it('rejects duplicate IDs, extra schema keys and empty values', () => {
    expect(verifyFacts([minimum, minimum], [source]).dropped).toHaveLength(2)
    expect(FactBundleSchema.safeParse({ facts: [minimum, minimum], sources: [source] }).success).toBe(false)
    expect(FactSchema.safeParse({ ...minimum, verified: true }).success).toBe(false)
    expect(FactSchema.safeParse({ ...minimum, value: {} }).success).toBe(false)
  })
  it('requires full literals, not substrings or values found in another source section', () => {
    const fact = { factId: 'place', field: 'jurisdiction', type: 'jurisdiction', status: 'stated',
      value: { place: 'land' }, citations: [{ sourceId: 'test', page: 1, quote: 'The issuer has its registered office in Iceland under local law.' }] }
    const local = { ...source, sections: [{ page: 1, text: fact.citations[0].quote }] }
    expect(verifyFacts([fact], [local]).verified).toHaveLength(0)
    expect(verifyFacts([{ ...minimum, value: { ...minimum.value, unit: 'gold' }, citations: [{ sourceId: 'test', page: 1, quote: 'The issuer is incorporated in Canada under the applicable company law.' }] }], [source]).verified).toHaveLength(0)
  })
})

it.each(renderCases.map((fact, index) => ({ fact, index })))('renders snapshot $index', ({ fact }) => {
  expect(renderFact(FactSchema.parse(fact))).toMatchSnapshot()
})

describe('composer boundary', () => {
  it.each(badFraming)('rejects framing: %s', async text => {
    expect(checkFraming(text)).toBe(false)
    const result = await compose([minimum], 'deposit', { compose: async () => ({ sections: [{ heading: text, items: [{ connector: text }, 'min'] }] }) })
    expect(result.rejected.map(r => r.reason)).toEqual(text.length > 120 ? ['schema_or_provider'] : ['heading', 'connector'])
    expect(result.sections[0].items).toEqual([{ fact: renderFact(minimum) }])
  })
  it.each(framing)('accepts neutral phrase: %s', text => expect(checkFraming(text)).toBe(true))
  it.each(['deposit', 'withdraw'])('appends every omitted safety fact for %s', async intent => {
    for (const input of await inputs()) {
      const facts = input.asset.typedFacts!.facts
      for (const omitted of facts.filter(isSafetyFact)) {
        const result = await compose(facts, intent, { compose: async () => ({ sections: [{ heading: 'Overview', items: facts.filter(f => f.factId !== omitted.factId).map(f => f.factId) }] }) })
        expect(result.sections.at(-1)).toMatchObject({ heading: 'Also important', items: [{ fact: { factId: omitted.factId } }] })
      }
    }
  })
  it.each([null, {}, [], { sections: [{ heading: 'Overview', items: [{ factId: 'min', text: 'Changed fact' }] }] }])('fails closed on malformed output %j', async output => {
    const result = await compose([minimum], 'deposit', { compose: async () => output })
    expect(result.rejected[0].reason).toBe('schema_or_provider')
    expect(result.sections[0].items).toEqual([{ fact: renderFact(minimum) }])
  })
  it('drops invented IDs, deduplicates and preserves model order without rewriting', async () => {
    const facts = (await inputs())[0].asset.typedFacts!.facts
    const result = await compose(facts, 'withdraw', { compose: async () => ({ sections: [{ heading: 'Overview', items: ['seize', 'ownership', 'seize', 'invented', { connector: 'Here are the details.' }] }] }) })
    expect(result.sections[0].items.slice(0, 2)).toEqual([{ fact: renderFact(facts.find(f => f.factId === 'seize')!) }, { fact: renderFact(facts[0]) }])
    expect(result.rejected).toContainEqual({ index: 0, reason: 'unknown_fact_id' })
  })
  it('renders all verified facts if the provider fails', async () => {
    const result = await compose([minimum], 'withdraw', { compose: async () => { throw Error('offline') } })
    expect(result.sections[0].items).toEqual([{ fact: renderFact(minimum) }])
  })
})

it('runs all three assets offline with no fallback, retains sources and the USDY conflict', async () => {
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('network forbidden') }))
  try {
    const report = await evaluate()
    expect(report.badFacts).toMatchObject({ count: 37 + scopeBadFacts.length + tensePairs.length, verified: 0 })
    expect(report.framing).toMatchObject({ count: 33, accepted: 0 })
    // BUIDL's redundant unknown jurisdiction is hidden beside its shown jurisdiction fact.
    expect(report.assets.map(a => [a.id, a.plain, a.fallback])).toEqual([['paxg', 15, 0], ['usdy', 11, 0], ['buidl', 10, 0]])
    const usd = report.assets.find(a => a.id === 'usdy')!
    expect(JSON.stringify(usd.sections)).toContain('The documents disagree')
    expect(JSON.stringify(usd.sections)).toContain('United States')
    expect(JSON.stringify(usd.sections)).toContain('British Virgin Islands')
    expect(fetch).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})
it('binds facts to the asset digest and matching reviewed public evidence', async () => {
  const asset = (await inputs())[1].asset
  const original = draftArtifactDigest(asset)
  const changed = structuredClone(asset)
  changed.typedFacts!.facts[0].factId = 'changed'
  expect(draftArtifactDigest(changed)).not.toBe(original)
  for (const mutate of [
    (a: typeof asset) => { a.typedFacts!.sources[0].contentHash = `0x${'b'.repeat(64)}` },
    (a: typeof asset) => { a.evidence[0].visibility = 'issuer_private' },
    (a: typeof asset) => { a.evidence[0].review = null },
    (a: typeof asset) => { a.typedFacts!.facts = a.typedFacts!.facts.filter(f => f.field !== 'jurisdiction') },
  ]) {
    const broken = structuredClone(asset); mutate(broken)
    expect(AssetVersionSchema.safeParse(broken).success).toBe(false)
  }
})
it('wires v5 through prepare on both configured test chains and preserves v4 without facts', async () => {
  const { chainIds } = await import('../chains')
  for (const chainId of [chainIds.baseSepolia, chainIds.robinhoodTestnet]) {
    const f = fixture(chainId)
    const input = (await inputs())[0]
    f.input.asset = { ...input.asset, token: f.input.asset.token }
    // Fixture clock predates the captured sources; align only the test clock/evidence envelope.
    f.input.asset.evidence = f.input.asset.evidence.map(e => ({ ...e, observedAt: '2026-12-09T00:00:00Z', review: { reviewerId: 'fixture', reviewedAt: '2026-12-09T01:00:00Z' } }))
    f.input.asset.typedFacts!.sources[0].fetchedAt = '2026-12-09T00:00:00Z'
    f.input.asset.review = { reviewerId: 'fixture', reviewedAt: '2026-12-09T02:00:00Z' }
    const provider = { explain: vi.fn().mockResolvedValue(input.output) }
    const prepared = await prepare(f.input, provider, f.options)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) throw Error(prepared.eligibility.reason)
    expect(prepared.plan.explanation.promptVersion).toBe('journey-explain-v5')
    expect(provider.explain.mock.calls[0][0].composition.intent).toBe('deposit')
    expect(provider.explain.mock.calls[0][0].composition.facts).toHaveLength(15)
    delete f.input.asset.typedFacts
    expect((await explain(f.input.asset, false, journeyFixtureProvider([]))).promptVersion).toBe('journey-explain-v4')
  }
}, 15_000) // Prepares on two chains; slow under full-suite load (same as the bundle replay test).
it('does not expose rejected facts and reports needs-review separately', async () => {
  const input = (await inputs())[0]
  const fact = input.asset.typedFacts!.facts.find(f => f.factId === 'issuer')!
  if (fact.status !== 'stated') throw Error('fixture')
  fact.value = { role: 'attestor', name: 'Paxos Trust' }
  const result = await explain(input.asset, false, journeyFixtureProvider(input.output))
  expect(result.statements.some(s => s.factId === 'issuer')).toBe(false)
  expect(result.disclosures.some(d => d.includes('needs review'))).toBe(true)
  expect('factDiagnostics' in result && result.factDiagnostics?.needsReview).toHaveLength(1)
})
it('builds self-contained v5 bundles and replays saved composer outputs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 't7-bundles-'))
  try {
    expect(await buildBundles(directory)).toMatchObject({ files: 3 })
    for (const input of await inputs()) {
      const bundle = JSON.parse(await readFile(join(directory, `${input.id}.json`), 'utf8'))
      expect(bundle.promptVersion).toBe('journey-explain-v5')
      expect(bundle.schema.properties.sections).toBeDefined()
      expect(bundle.facts.every((f: { text: string }) => !!f.text)).toBe(true)
      await writeFile(join(directory, `${input.id}.json`), JSON.stringify(input.output))
    }
    expect((await evaluate(directory)).assets.map(a => a.plain)).toEqual([15, 11, 10])
    await writeFile(join(directory, 'paxg.json'), '{}')
    expect((await evaluate(directory)).assets[0].plain).toBe(15)
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 15_000) // Replays every saved bundle; slow under full-suite load (same as T8.1's extract test).
