import { canonicalJson } from '../canonical'
import { prepareFactSources } from './chrome'
import { applyDecisions, type ReviewContext } from './review'
import { z } from 'zod/v4'
import { FactBundleSchema, FactSchema, hasCurrentFields, type Fact, type FactType, type FactBundle } from './schema'
import { verifyFacts } from './verify'
import { normalize, snapshotText } from './spans'
import { safeContainment } from './markers'
import { SourceSchema, sha256, type Source } from '../sources'
import { FACTS_PROMPT_VERSION, factsPrompt, factsFieldReference, realEstateFieldReference } from '../prompts/facts'

export const ExtractionSchema = z.object({ facts: z.array(FactSchema).max(100) }).strict()
export const extractionJsonSchema = z.toJSONSchema(ExtractionSchema)
export function extractionInput(sources: Source[], realEstate = false) {
  sources = prepareFactSources(sources)
  sources.forEach(s => SourceSchema.parse(s))
  if (new Set(sources.map(s => s.sourceId)).size !== sources.length) throw Error('duplicate_source')
  return { promptVersion: realEstate ? 'facts-extract-v7' as const : FACTS_PROMPT_VERSION, prompt: factsPrompt, schema: realEstate ? realEstateFieldReference : factsFieldReference,
    sources, snapshotTexts: sources.map(s => ({ sourceId: s.sourceId, text: snapshotText(s) })) }
}
export interface FactProvider { extract(input: ReturnType<typeof extractionInput>): Promise<unknown> }
export const factFixtureProvider = (output: unknown): FactProvider => ({ extract: async () => structuredClone(output) })
export function canonical(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(normalize(value))
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}:${canonical(v)}`).join(',')}}`
  return JSON.stringify(value)
}
export const factKey = (fact: Fact) => canonical([fact.field, fact.type, fact.status,
  fact.status === 'conflicting' ? fact.sides.map(s => s.value) : fact.value])
export const mandatory: { type: FactType; field: Fact['field']; label: string; supplemental?: boolean }[] = [
  { type: 'holder_right', field: 'claim', label: 'what you own' },
  { type: 'eligible_holders', field: 'eligibility', label: 'who may hold the token' },
  { type: 'redemption_route', field: 'redemption', label: 'redemption route' },
  { type: 'party', field: 'issuer', label: 'the issuer' },
  { type: 'issuer_powers', field: 'transferRestrictions', label: 'issuer powers' },
  { type: 'price_source', field: 'markOrNavSource', label: 'how the price is set' },
  { type: 'jurisdiction', field: 'jurisdiction', label: 'the issuer’s jurisdiction' },
]
export const covers = (fact: Fact, item: Pick<typeof mandatory[number], 'type' | 'field'>) => fact.type === item.type && fact.field === item.field
  && fact.status !== 'unknown'
  && (fact.type !== 'jurisdiction' || (fact.status === 'conflicting' ? fact.sides : [fact]).every(side => side.value.role === 'issuer' && ['domiciled_in', 'incorporated_in'].includes(side.value.basis ?? '')))
  && (fact.type !== 'price_source' || (fact.status === 'stated' && fact.value.appliesTo === 'valuation')) && (item.type !== 'party' || (fact.status === 'stated' && 'role' in fact.value && fact.value.role === 'issuer'))

// Decimal normalization is textual: no floating-point rounding or unit conversion.
const decimal = (text: string) => text.replace(/^(\d+)\.(\d+)$/, (_, whole, fraction) => {
  const tail = fraction.replace(/0+$/, '')
  return tail ? `${whole}.${tail}` : whole
}).replace(/^0+(?=\d)/, '')
const normalizedLiteral = (text: string) => normalize(text).replace(/\d+(?:\.\d+)?/g, decimal)
const lockedKeys = new Set(['right', 'role', 'who', 'via', 'action', 'power', 'kind', 'bound', 'basis', 'appliesTo'])
export function valuesMatch(a: unknown, b: unknown, overlap: boolean, key = ''): boolean {
  if (typeof a !== typeof b || a === null || b === null) return a === b
  if (typeof a === 'string' && typeof b === 'string') {
    if (lockedKeys.has(key)) return a === b
    const left = normalizedLiteral(a), right = normalizedLiteral(b)
    if (/^[+-]?\d+(?:\.\d+)?%?$/.test(left) || /^[+-]?\d+(?:\.\d+)?%?$/.test(right)) return left === right
    // Never allow containment to hide added/changed quantities, including in conditions.
    const numbers = (s: string) => JSON.stringify(s.match(/[+-]?\d+(?:\.\d+)?/g) ?? [])
    return numbers(left) === numbers(right) && (left === right || (overlap &&
      (left.length > right.length ? safeContainment(left, right) : safeContainment(right, left))))
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const used = new Set<number>()
    return a.length === b.length && a.every(x => {
      const index = b.findIndex((y, i) => !used.has(i) && valuesMatch(x, y, overlap, key))
      if (index < 0) return false
      used.add(index)
      return true
    })
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>, right = b as Record<string, unknown>
    return canonical(Object.keys(left)) === canonical(Object.keys(right))
      && Object.keys(left).every(k => valuesMatch(left[k], right[k], overlap, k))
  }
  return a === b
}
export const overlaps = (a: Fact['citations'], b: Fact['citations']) => a.some(x => b.some(y => x.span && y.span
  && x.span.sourceId === y.span.sourceId && x.span.start < y.span.end && y.span.start < x.span.end))
export function factsMatch(a: Fact, b: Fact): boolean {
  if (a.field !== b.field || a.type !== b.type || a.status !== b.status || a.status === 'unknown' || b.status === 'unknown') return false
  const left = a.status === 'conflicting' ? a.sides : [a]
  const right = b.status === 'conflicting' ? b.sides : [b]
  const match = (x: typeof left[number], y: typeof right[number]) => overlaps(x.citations, y.citations) && valuesMatch(x.value, y.value, true)
  return left.length === right.length && left.every(x => right.filter(y => match(x, y)).length === 1)
    && right.every(y => left.filter(x => match(x, y)).length === 1)
}
const literalLength = (value: unknown): number => typeof value === 'string' ? normalize(value).length
  : value && typeof value === 'object' ? Object.values(value).reduce<number>((sum, v) => sum + literalLength(v), 0) : 0
const factLength = (fact: Fact) => literalLength(fact.status === 'conflicting' ? fact.sides.map(s => s.value) : fact.value)

/** Agreement never uses fact IDs as semantic identity. Both original versions stay in reviewer diagnostics. */
export function agree(runA: unknown, runB: unknown, sources: Source[], requireCurrentFields: boolean | 'legacy' = false) {
  const parse = (raw: unknown) => {
    // Validate the envelope separately so one malformed fact doesn't erase good candidates.
    const envelope = z.object({ facts: z.array(z.unknown()).max(100) }).strict().safeParse(raw)
    return envelope.success ? verifyFacts(envelope.data.facts, sources, [], requireCurrentFields)
      : { verified: [] as Fact[], needsReview: [], dropped: [{ factId: '', reason: 'extraction_schema', fact: raw }] }
  }
  const a = parse(runA), b = parse(runB)
  const agreed: Fact[] = []
  const needsReview: { reason: string; runA: unknown[]; runB: unknown[] }[] = []
  for (const d of [...a.needsReview, ...a.dropped]) needsReview.push({ reason: d.reason, runA: [d.fact], runB: [] })
  for (const d of [...b.needsReview, ...b.dropped]) needsReview.push({ reason: d.reason, runA: [], runB: [d.fact] })
  const all = [...a.verified, ...b.verified].filter(f => f.status !== 'unknown')
  const matches: { factId: string; runA: Fact; runB: Fact }[] = []
  const left = a.verified.filter(f => f.status !== 'unknown'), right = b.verified.filter(f => f.status !== 'unknown')
  const paired = new Set<Fact>()
  for (const first of left) {
    const candidates = right.filter(second => factsMatch(first, second))
    if (candidates.length !== 1 || left.filter(f => factsMatch(f, candidates[0])).length !== 1) continue
    const second = candidates[0]
    const shorter = factLength(first) <= factLength(second) ? first : second
    const factId = `agreed-${sha256(factKey(shorter)).slice(2, 22)}`
    agreed.push({ ...shorter, factId })
    matches.push({ factId, runA: first, runB: second })
    paired.add(first); paired.add(second)
  }
  const unresolved = [...left, ...right].filter(f => !paired.has(f))
  const groups = new Set<string>()
  for (const sample of unresolved) {
    const group = `${sample.field}:${sample.type}`
    if (groups.has(group)) continue
    groups.add(group)
    needsReview.push({ reason: 'two_run_disagreement',
      runA: left.filter(f => !paired.has(f) && f.field === sample.field && f.type === sample.type),
      runB: right.filter(f => !paired.has(f) && f.field === sample.field && f.type === sample.type) })
  }
  // If either run explicitly records a conflict, never show a settled alternative for that field/type.
  const conflictedInputs = [runA, runB].flatMap(raw => {
    const envelope = z.object({ facts: z.array(z.unknown()).max(100) }).safeParse(raw)
    return envelope.success ? envelope.data.facts.flatMap(f => {
      const parsed = FactSchema.safeParse(f)
      return parsed.success && parsed.data.status === 'conflicting' ? [parsed.data] : []
    }) : []
  })
  const conflicting = [...all.filter(f => f.status === 'conflicting'), ...conflictedInputs]
  const safe = agreed.filter(f => {
    if (agreed.filter(other => other.factId === f.factId).length !== 1) {
      needsReview.push({ reason: 'two_run_ambiguous', runA: left.filter(x => factKey(x) === factKey(f)), runB: right.filter(x => factKey(x) === factKey(f)) })
      return false
    }
    if (f.status === 'stated' && conflicting.some(c => c.field === f.field && c.type === f.type)) {
      needsReview.push({ reason: 'conflict_not_preserved', runA: [f], runB: conflicting }); return false
    }
    return true
  })
  const missing = mandatory.filter(item => !safe.some(f => covers(f, item)))
  return { status: 'two_run_checked' as const, agreed: safe, needsReview, matches: matches.filter(m => safe.some(f => f.factId === m.factId)),
    missing: missing.map(item => ({ ...item, text: `Not stated in the documents: ${item.label}.`, reason: 'no_agreed_fact' as const })),
    conflicts: [...new Set(conflicting.map(f => f.field))], runs: { a, b } }
}
export async function extractFacts(sources: Source[], providers: readonly [FactProvider, FactProvider]) {
  const input = extractionInput(sources)
  sources = input.sources
  const run = async (provider: FactProvider) => { try { return await provider.extract(input) } catch { return null } }
  const runA = await run(providers[0]), runB = await run(providers[1])
  const result = agree(runA, runB, sources, true)
  const unresolved: Fact[] = result.missing.map(m => FactSchema.parse({ factId: `missing-${m.type}`, field: m.field, type: m.type, status: 'unknown', value: null, citations: [] }))
  const conflicts = [runA, runB].flatMap(raw => {
    const parsed = ExtractionSchema.safeParse(raw)
    return parsed.success ? parsed.data.facts.filter(f => f.status === 'conflicting' && hasCurrentFields(f, true)) : []
  }).map((f, index) => ({ ...f, factId: `review-conflict-${index}` }))
  const bundle = FactBundleSchema.parse({ schemaVersion: 3, sources, facts: [...result.agreed, ...unresolved, ...conflicts],
    extraction: { promptVersion: FACTS_PROMPT_VERSION, runA, runB } })
  return { promptVersion: FACTS_PROMPT_VERSION, sourceDigest: sha256(canonicalJson(sources)), runA, runB, bundle, ...result }
}

/** Called at display time; stored facts and model-supplied statuses cannot bypass agreement. */
export function automaticReview(bundle: FactBundle) {
  if (!bundle.extraction) return { ...verifyFacts(bundle.facts, bundle.sources, bundle.confirmedEnumFactIds), missing: [], conflicts: [], agreementReview: [], agreementMatches: [] }
  const currentFields = ['facts-extract-v6', 'facts-extract-v7'].includes(bundle.extraction.promptVersion) ? true
    : ['facts-extract-v4', 'facts-extract-v5'].includes(bundle.extraction.promptVersion) ? 'legacy' : false
  const result = agree(bundle.extraction.runA, bundle.extraction.runB, bundle.sources, currentFields)
  return { verified: result.agreed, needsReview: [...result.runs.a.needsReview, ...result.runs.b.needsReview],
    dropped: [...result.runs.a.dropped, ...result.runs.b.dropped], missing: result.missing, conflicts: result.conflicts, agreementReview: result.needsReview, agreementMatches: result.matches }
}

export function reviewFactBundle(bundle: FactBundle, context?: ReviewContext) {
  const base = automaticReview(bundle)
  return context ? applyDecisions(bundle, context, base) : { ...base, provenance: Object.fromEntries(base.verified.map(f => [f.factId, { kind: 'auto' as const }])) }
}
