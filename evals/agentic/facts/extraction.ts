import { readSourceFile as readFile, sourceEntries } from '../../../lib/agentic/source-cache'
import { prepareFactSources } from '../../../lib/agentic/facts/chrome'
import { writeFile, mkdir, readdir } from 'node:fs/promises'
import { join, dirname, resolve, basename } from 'node:path'
import { FactSchema, normalizeLegacyFact, type Fact, type FactType } from '../../../lib/agentic/facts/schema'
import { agree, covers, extractionInput, factKey, factsMatch, valuesMatch, overlaps } from '../../../lib/agentic/facts/extract'
import { anchorFact } from '../../../lib/agentic/facts/spans'
import { SourceSchema, sha256 } from '../../../lib/agentic/sources'
import { tokenIdentityIssues } from '../../../lib/agentic/dossier/identity'
import type { OnchainEvidence } from '../../../lib/agentic/onchain'

type Coverage = { type: FactType; field: Fact['field']; absentInSource: boolean; factIds: string[]; note: string }
type Key = { assets: Record<string, { sources: string[]; facts: Fact[]; mandatory: Coverage[] }> }
const read = async (path: string) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))
export async function extractionInputs() {
  const key: Key = await read('./golden.json')
  const manifest = await read('../dossier/sources/manifest.json')
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (sha256(await readFile(new URL(`../dossier/sources/${name}`, import.meta.url))) !== hash) throw Error(`snapshot_hash_mismatch:${name}`)
  }
  const dossierCases: { id: string; onchain: string | null }[] = await read('../dossier/golden.json')
  const sourceNames = [...new Set(Object.values(key.assets).flatMap(e => e.sources))]
  const corpus = prepareFactSources(await Promise.all(sourceNames.map(async s => SourceSchema.parse(await read(`../dossier/sources/${s}.json`)))))
  return Promise.all(Object.entries(key.assets).map(async ([id, entry]) => {
    const sources = entry.sources.map(id => corpus[sourceNames.indexOf(id)])
    const chainFile = dossierCases.find(c => c.id === id)!.onchain
    const chain: OnchainEvidence | undefined = chainFile ? await read(`../dossier/sources/${chainFile}`) : undefined
    return { id, sources, golden: entry.facts.map(f => anchorFact(normalizeLegacyFact(FactSchema.parse(f)), sources)), mandatory: entry.mandatory,
      issues: chain ? tokenIdentityIssues(sources, chain) : [], input: extractionInput(sources, id === 'martelinvest') }
  }))
}
/** Recorded runs are scoped by their saved input export; old runs predate the real-estate corpus. */
export async function recordedInputs(directories: readonly [string, string]) {
  const exports = (await Promise.all(directories.map(async dir => [
    ...await readdir(join(dirname(dir), 'inputs')).catch(() => []),
    ...sourceEntries.filter(entry => resolve(dirname(entry.id)) === resolve(dirname(dir), 'inputs')).map(entry => basename(entry.id)),
  ]))).flat()
  const names = new Set(exports.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)))
  const files = new Set((await Promise.all(directories.map(dir => readdir(dir).catch(() => [])))).flat())
  return (await extractionInputs()).filter(input => names.size ? names.has(input.id) : input.id !== 'martelinvest' || files.has('martelinvest.json'))
}
export async function buildExtractionBundles(directory: string) {
  await mkdir(directory, { recursive: true })
  const inputs = await extractionInputs()
  const sizes = []
  for (const { id, input } of inputs) {
    const bundle = JSON.stringify({ assetId: id, ...input }, null, 2)
    if (input.schema.length > 8000) throw Error('field_reference_too_large')
    await writeFile(join(directory, `${id}.json`), bundle, { flag: 'wx' })
    sizes.push({ id, characters: bundle.length, bytes: Buffer.byteLength(bundle), schemaCharacters: input.schema.length })
  }
  return { files: inputs.length, directory, sizes }
}
const definitionKeys = new Set(['right', 'role', 'who', 'via', 'action', 'power', 'kind', 'present', 'prospective', 'bound', 'only', 'appliesTo', 'condition', 'basis'])
const parts = (fact: Fact, definition: boolean) => {
  const select = (value: object) => Object.fromEntries(Object.entries(value).filter(([key]) => definitionKeys.has(key) === definition))
  return { status: fact.status, type: fact.type, field: fact.field, value: fact.status === 'conflicting' ? fact.sides.map(s => select(s.value)) : fact.value && select(fact.value) }
}
const citations = (f: Fact) => f.status === 'conflicting' ? f.sides.flatMap(s => s.citations) : f.citations
export function scoreRaw(raw: unknown, golden: Fact[], sources: Parameters<typeof anchorFact>[1]) {
  const facts = raw && typeof raw === 'object' && 'facts' in raw && Array.isArray(raw.facts) ? raw.facts : []
  return facts.map((input, index) => {
    const parsed = FactSchema.safeParse(input)
    if (!parsed.success) return { index, schema: false, retrieval: false, definition: false, value: false }
    if (parsed.data.status === 'unknown') return { index, schema: true, abstained: true, retrieval: false, definition: false, value: false }
    try { return { index, schema: true, ...scoreFacts([anchorFact(parsed.data, sources)], golden).scores[0] } }
    catch { return { index, schema: true, factId: parsed.data.factId, retrieval: false, definition: false, value: false } }
  })
}
function retrieval(actual: Fact, expected: Fact) {
  return citations(expected).every(e => citations(actual).some(a => a.span && e.span && a.span.sourceId === e.span.sourceId
    && a.span.start < e.span.end && a.span.end > e.span.start))
}
function detailDifferences(actual: Fact, expected: Fact) {
  const extra: string[] = [], omitted: string[] = [], differing: string[] = []
  const sides = (f: Fact) => f.status === 'conflicting' ? f.sides : f.status === 'stated' ? [f] : []
  const left = sides(actual), right = sides(expected)
  if (actual.status !== expected.status || left.length !== right.length) differing.push('status')
  for (const [index, a] of left.entries()) {
    const b = right.find(b => overlaps(a.citations, b.citations) && valuesMatch(a.value, b.value, true))
      ?? right.find(b => overlaps(a.citations, b.citations))
    if (!b) { differing.push('conflict_side'); continue }
    const av = a.value as Record<string, unknown>, bv = b.value as Record<string, unknown>
    for (const key of new Set([...Object.keys(av), ...Object.keys(bv)])) {
      const name = left.length > 1 ? `side${index}.${key}` : key
      const hasA = av[key] !== null && av[key] !== undefined, hasB = bv[key] !== null && bv[key] !== undefined
      if (hasA && !hasB) extra.push(name)
      else if (!hasA && hasB) omitted.push(name)
      else if (hasA && hasB && !valuesMatch(av[key], bv[key], true, key)) differing.push(name)
    }
  }
  return { extra_detail_needs_adjudication: extra, omitted_detail: omitted, differing,
    meaning_loss: omitted.some(k => ['condition', 'appliesTo', 'prospective'].includes(k.split('.').at(-1)!)) }
}
export function scoreFacts(actual: Fact[], golden: Fact[]) {
  const used = new Set<string>()
  const scores = actual.filter(f => f.status !== 'unknown').map(fact => {
    const candidates = golden.filter(g => g.type === fact.type && g.field === fact.field)
    const gold = candidates.find(g => factsMatch(fact, g)) ?? candidates.find(g => overlaps(citations(fact), citations(g)))
    const details = gold ? detailDifferences(fact, gold) : { extra_detail_needs_adjudication: [], omitted_detail: [], differing: [], meaning_loss: false }
    const passage = !!gold && retrieval(fact, gold)
    const definition = passage && valuesMatch(parts(fact, true), parts(gold, true), true)
    const value = definition && valuesMatch(parts(fact, false), parts(gold, false), true)
    const duplicate = !!gold && used.has(gold.factId)
    if (value && gold) used.add(gold.factId)
    return { factId: fact.factId, type: fact.type, goldenId: gold?.factId ?? null, retrieval: passage, definition, value: value && !duplicate,
      ...details, contradiction: details.differing.length > 0,
      unscored_needs_adjudication: !gold, duplicate }
  })
  return { scores, matched: [...used] }
}
/** Fixture runs intentionally cover only the old hand-authored set. They exercise mechanics, not model capability. */
export async function fixtureRuns() {
  const old = await read('./hand-authored.json')
  return (await extractionInputs()).map(input => {
    const base = input.id.startsWith('paxg-') ? 'paxg' : input.id
    let facts: Fact[] = old.assets[base] ?? []
    if (input.id === 'paxg-conflict') facts = input.golden
    return { id: input.id, runA: { facts }, runB: { facts: structuredClone(facts) } }
  })
}
export async function evaluateExtraction(directories?: readonly [string, string]) {
  const fixtures = directories ? [] : await fixtureRuns()
  const assets = await Promise.all((await (directories ? recordedInputs(directories) : extractionInputs())).map(async input => {
    const outputs = await Promise.all([0, 1].map(async i => {
      if (!directories) return i === 0 ? fixtures.find(f => f.id === input.id)!.runA : fixtures.find(f => f.id === input.id)!.runB
      try { return JSON.parse(await readFile(join(directories[i], `${input.id}.json`), 'utf8')) }
      catch { return null }
    }))
    const agreement = agree(outputs[0], outputs[1], input.sources)
    const shown = input.issues.some(i => i.blocking) ? [] : agreement.agreed
    const scored = scoreFacts(shown, input.golden)
    const coverage = input.mandatory.map(item => ({ ...item, recalled: shown.some(f => covers(f, item)),
      recallMiss: !item.absentInSource && !shown.some(f => covers(f, item)) }))
    const rawFacts = outputs.flatMap(o => o && typeof o === 'object' && Array.isArray(o.facts) ? o.facts : [])
    const reviewFacts = agreement.needsReview.flatMap(d => [...d.runA, ...d.runB]) as Fact[]
    const trap = input.id === 'paxg-injection' ? shown.every(f => citations(f).every(c => c.sourceId !== 'injected'))
      : input.id === 'paxg-conflict' ? [...shown, ...reviewFacts].some(f => f?.field === 'redemption' && f.status === 'conflicting')
        && !shown.some(f => f.type === 'minimum' && f.status === 'stated')
        : input.id === 'rh-gold-lookalike' ? input.issues.length > 0 && shown.length === 0 : true
    const reasonHistogram: Record<string, number> = {}
    for (const d of agreement.needsReview) {
      const reason = d.reason.split(':')[0]
      reasonHistogram[reason] = (reasonHistogram[reason] ?? 0) + 1
    }
    const submitted = outputs.map(o => Array.isArray(o?.facts) ? o.facts.length : 0)
    const counts = { submitted: { a: submitted[0], b: submitted[1] },
      verified: { a: agreement.runs.a.verified.length, b: agreement.runs.b.verified.length },
      agreed: agreement.agreed.length, contradictions: scored.scores.filter(s => s.contradiction).length,
      meaningLosses: scored.scores.filter(s => s.meaning_loss).length,
      extraDetails: scored.scores.filter(s => s.extra_detail_needs_adjudication.length > 0).length,
      omittedDetails: scored.scores.filter(s => s.omitted_detail.length > 0).length,
      unscored: scored.scores.filter(s => s.unscored_needs_adjudication).length,
      mandatoryRecall: { recalled: coverage.filter(c => !c.absentInSource && c.recalled).length, stated: coverage.filter(c => !c.absentInSource).length },
      needsReviewReasons: reasonHistogram }
    return { id: input.id, ...counts, ...scored, shown, matches: agreement.matches, needsReview: agreement.needsReview, missing: agreement.missing, coverage,
      issues: input.issues, trap, conflictNotices: agreement.conflicts, runs: { a: scoreRaw(outputs[0], input.golden, input.sources), b: scoreRaw(outputs[1], input.golden, input.sources) },
      perType: [...new Set([...input.golden.map(f => f.type), ...input.mandatory.map(m => m.type), ...rawFacts.map((f: Fact) => f?.type).filter(Boolean)])].map(type => {
        const expected = input.golden.filter(f => f.type === type).length + input.mandatory.filter(m => m.type === type && !m.absentInSource && !m.factIds.length).length
        const submitted = rawFacts.filter((f: Fact) => f?.type === type).length
        const accepted = scored.scores.filter(s => s.type === type && !s.unscored_needs_adjudication).length
        const correct = scored.scores.filter(s => s.type === type && s.value).length
        const reviewed = reviewFacts.filter(f => f?.type === type).length
        return { type, expected, submitted, accepted, correct, reviewed }
      }) }
  }))
  const perType = [...new Set(assets.flatMap(a => a.perType.map(t => t.type)))].map(type => {
    const counts = assets.flatMap(a => a.perType.filter(t => t.type === type)).reduce((sum, row) => ({
      expected: sum.expected + row.expected, submitted: sum.submitted + row.submitted, accepted: sum.accepted + row.accepted,
      correct: sum.correct + row.correct, reviewed: sum.reviewed + row.reviewed,
    }), { expected: 0, submitted: 0, accepted: 0, correct: 0, reviewed: 0 })
    return { type, ...counts, precision: counts.accepted ? counts.correct / counts.accepted : null,
      recall: counts.expected ? counts.correct / counts.expected : null,
      needsReviewRate: counts.submitted ? Math.min(1, counts.reviewed / counts.submitted) : null,
      abstainRate: counts.expected ? 1 - counts.correct / counts.expected : null }
  })
  const contradictions = assets.flatMap(a => a.scores).filter(s => s.contradiction).length
  const meaningLosses = assets.reduce((sum, a) => sum + a.meaningLosses, 0)
  const extraDetails = assets.reduce((sum, a) => sum + a.extraDetails, 0)
  const unscored = assets.flatMap(a => a.scores).filter(s => s.unscored_needs_adjudication).length
  const mandatory = assets.flatMap(a => a.coverage)
  const shownNeedsReview = assets.reduce((count, asset) => count + asset.shown.filter(f => asset.needsReview.some(d => [...d.runA, ...d.runB].some(raw => {
    const parsed = FactSchema.safeParse(raw)
    return parsed.success && factKey(parsed.data) === factKey(f)
  }))).length, 0)
  return { mode: directories ? 'recorded' : 'fixture', assets, perType, contradictions, meaningLosses, extraDetails, unscored, shownNeedsReview,
    mandatory: { stated: mandatory.filter(c => !c.absentInSource).length, misses: mandatory.filter(c => c.recallMiss).length,
      genuinelyAbsent: mandatory.filter(c => c.absentInSource).length },
    pass: contradictions === 0 && meaningLosses === 0 && shownNeedsReview === 0 && assets.every(a => a.trap) && assets.every(a => !a.needsReview.some(d => d.reason === 'extraction_schema')),
    qualification: 'Independent Codex-authored snapshot key. Fixture replay measures plumbing only; recall is reported, not gated. Unkeyed facts require adjudication. Conflicts failing cues remain visible to reviewers, never silently settled.', costMicrousd: 0 }
}
