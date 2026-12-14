import { canonicalJson } from '../canonical'
import { z } from 'zod/v4'
import { FactSchema, type Fact, type FactBundle } from './schema'
import { automaticReview, covers, factKey, mandatory, overlaps, canonical } from './extract'
import { verifyFacts } from './verify'
import { snapshotText, sourceParts } from './spans'
import { shortPayout, shortFrequency } from './shapes'
import { renderFact } from './render'
import { fieldNames } from '../dossier/schema'
import { sha256 } from '../sources'

export const ReviewScopeSchema = z.object({ tenantId: z.string().uuid(), assetId: z.string().min(1).max(200), version: z.number().int().positive().max(2147483647) }).strict()
export const DecisionInputSchema = z.object({
  fingerprint: z.string().regex(/^0x[a-f0-9]{64}$/), decision: z.enum(['approve', 'edit', 'reject', 'pick', 'add', 'confirm_absent']),
  value: FactSchema.optional(), choice: z.object({ run: z.enum(['A', 'B']), index: z.number().int().nonnegative() }).strict().optional(),
  reason: z.string().trim().max(280).default(''),
}).strict().refine(d => !['edit', 'reject', 'add', 'confirm_absent'].includes(d.decision) || d.reason.length > 0, 'A short reason is required')
export const DecisionSchema = z.object({
  ...ReviewScopeSchema.shape, ...DecisionInputSchema.shape,
  reviewer: z.string().regex(/^0x[0-9a-f]{40}$/), createdAt: z.string().datetime({ offset: true }),
  reasonCode: z.string(), timeToDecisionMs: z.number().nonnegative(),
}).strict()
export type Decision = z.infer<typeof DecisionSchema>
export type ReviewContext = z.infer<typeof ReviewScopeSchema> & { identityBlocked?: boolean; conflictFields?: Fact['field'][]; decisions?: Decision[] }
export const contextForAsset = (asset: { tenantId: string; assetId: string; version: number; issues?: { blocking: boolean }[]; dossier?: Partial<Record<Fact['field'], { status: string }>>; factDecisions?: Decision[] }): ReviewContext => ({
  tenantId: asset.tenantId, assetId: asset.assetId, version: asset.version, identityBlocked: asset.issues?.some(i => i.blocking),
  conflictFields: fieldNames.filter(f => asset.dossier?.[f]?.status === 'conflicting'), decisions: asset.factDecisions,
})
const reviewable = /^(?:enum_cue_missing|review_(?:action_cue_missing|action_missing|prospective_missing|prospective_without_marker|scope.*|polarity|direction.*|only.*|power_cue|payout_not_asset|appliesTo_missing)|legacy_payout_unclear|legacy_jurisdiction_role|jurisdiction_role_unsupported|fee_scope_mismatch|review_jurisdiction_basis_missing|review_price_.*|two_run_disagreement|two_run_ambiguous|payout_not_asset|one_run_only|unkeyed|automatic|missing_mandatory)(?::|$)/
export const isReviewable = (reason: string) => reviewable.test(reason)
const citations = (f: Fact) => f.status === 'conflicting' ? f.sides.flatMap(s => s.citations) : f.citations
const rawFacts = (bundle: FactBundle) => [bundle.facts, ...[bundle.extraction?.runA, bundle.extraction?.runB].map(r => r && typeof r === 'object' && 'facts' in r && Array.isArray(r.facts) ? r.facts : [])].flat()
const conflict = (bundle: FactBundle, context: ReviewContext, fact: Fact) => context.conflictFields?.includes(fact.field) || rawFacts(bundle).some(raw => {
  const p = FactSchema.safeParse(raw)
  return p.success && p.data.status === 'conflicting' && p.data.field === fact.field && p.data.type === fact.type
})
function checked(bundle: FactBundle, context: ReviewContext, input: unknown) {
  if (context.identityBlocked) throw Error('identity_blocked')
  const parsed = FactSchema.parse(input)
  if (parsed.status === 'unknown') throw Error('unknown_not_approvable')
  if (parsed.status === 'stated' && conflict(bundle, context, parsed)) throw Error('conflict_not_preserved')
  const result = verifyFacts([parsed], bundle.sources, [], false, rawFacts(bundle))
  if (result.dropped.length) throw Error(result.dropped[0].reason)
  if (result.needsReview.some(d => !isReviewable(d.reason))) throw Error(result.needsReview[0].reason)
  return (result.verified[0] ?? result.needsReview[0]?.fact) as Fact
}
export function reasonText(reason: string, fact?: Fact | null) {
  if (reason.startsWith('enum_cue_missing')) return `We couldn't find the wording for the selected ${fact?.status === 'stated' ? String((fact.value as Record<string, unknown>)[reason.split(':')[1]] ?? 'category').replaceAll('_', ' ') : 'category'} in the quote.`
  if (reason === 'site_chrome') return 'Shared site navigation, headers and footers cannot be evidence or approved.'
  if (reason.startsWith('review_scope')) return 'The quote has a condition or limit that the fact may have omitted.'
  const messages: Record<string, string> = { two_run_disagreement: 'The two extraction runs disagree or only one supplied this fact.', two_run_ambiguous: 'More than one version matches; choose the supported version.', missing_mandatory: 'No agreed fact covers this required item.', automatic: 'Both runs agreed and automatic checks passed.', review_prospective_missing: 'The source may describe a plan rather than something in effect.', review_action_cue_missing: 'The quote may support a different action.', conflict_not_preserved: 'The documents disagree; a settled fact cannot replace the conflict.' }
  return messages[reason] ?? `Check ${reason.replaceAll('_', ' ')} against the source.`
}
export function buildQueue(bundle: FactBundle, context: ReviewContext) {
  const base = automaticReview(bundle)
  // Canonical serialization, including both runs and snapshot text: any extraction/source change invalidates every decision.
  const revision = sha256(canonicalJson([context.tenantId, context.assetId, context.version, bundle, context.identityBlocked, context.conflictFields]))
  const rows = base.agreementReview.length ? base.agreementReview : [...base.needsReview, ...base.dropped].map(d => ({ reason: d.reason, runA: [d.fact], runB: [] as unknown[] }))
  const entries = [...base.verified.filter(f => f.status !== 'unknown').map(f => ({ reason: 'automatic', runA: [f] as unknown[], runB: [] as unknown[] })), ...rows]
  const items = entries.map(entry => {
    const versions = (raw: unknown[]) => raw.map(input => {
      const parsed = FactSchema.safeParse(input)
      let blocked: string | null = null, fact = parsed.success ? parsed.data : null
      try { fact = checked(bundle, context, input) } catch (e) { blocked = (e as Error).message }
      return { fact, raw: input, blocked, sentence: fact ? renderFact(fact).text : 'Invalid fact schema', passages: fact ? citations(fact).map(c => {
        const source = bundle.sources.find(s => s.sourceId === c.sourceId)
        const text = source ? snapshotText(source) : ''
        return { ...c, text: c.scope ? text.slice(c.scope.start, c.scope.end) : c.quote }
      }) : [] }
    })
    const runA = versions(entry.runA), runB = versions(entry.runB)
    const field = [...runA, ...runB].find(v => v.fact)?.fact?.field ?? 'claim'
    return { fingerprint: sha256(canonicalJson([revision, entry.reason, [...runA, ...runB].map(v => v.fact ? [factKey(v.fact), citations(v.fact)] : v.raw)])), field, reason: entry.reason, explanation: reasonText(entry.reason, [...runA, ...runB].find(v => v.fact)?.fact), runA, runB, missing: null as typeof mandatory[number] | null }
  })
  for (const missing of mandatory.filter(m => !base.verified.some(f => covers(f, m)))) items.push({
    fingerprint: sha256(canonicalJson([revision, missing])), field: missing.field, reason: 'missing_mandatory', explanation: reasonText('missing_mandatory'), runA: [], runB: [], missing,
  })
  for (const type of ['jurisdiction', 'price_source', 'token_standard'] as const) {
    const topic = type === 'token_standard' ? { type, field: 'claim' as const } : mandatory.find(m => m.type === type)!
    const missing = { ...topic, supplemental: true, label: `additional ${type.replaceAll('_', ' ')} fact` }
    items.push({ fingerprint: sha256(canonicalJson([revision, missing])), field: missing.field, reason: 'missing_mandatory', explanation: 'Add a separate fact; this does not imply required-item coverage.', runA: [], runB: [], missing })
  }
  return items.filter((item, i) => items.findIndex(other => other.fingerprint === item.fingerprint) === i)
    .sort((a, b) => Number(!!b.missing) - Number(!!a.missing) || fieldNames.indexOf(a.field) - fieldNames.indexOf(b.field))
}
// Connected components retain agreement buckets, including transitive overlap across review rows.
export function factGroups(queue: ReturnType<typeof buildQueue>, extra: Fact[] = [], links: Fact[][] = []) {
  const buckets = queue.map(i => [...i.runA, ...i.runB].flatMap(v => v.fact ? [v.fact] : []))
  buckets.push(...links)
  const facts = [...buckets.flat(), ...extra], parent = facts.map((_, i) => i)
  const root = (i: number): number => parent[i] === i ? i : (parent[i] = root(parent[i]))
  const legacyJurisdiction = (f: Fact) => f.type === 'jurisdiction' && (f.status === 'conflicting' ? f.sides : f.status === 'stated' ? [f] : []).some(s => !s.value.basis)
  const enums = (f: Fact) => canonical((f.status === 'conflicting' ? f.sides : [f]).map(s =>
    Object.fromEntries(Object.entries(s.value ?? {}).filter(([k]) => ['right', 'role', 'who', 'via', 'action', 'power', 'kind', 'bound', 'basis', 'appliesTo'].includes(k)))))
  for (let i = 0; i < facts.length; i++) for (let j = 0; j < i; j++) {
    const a = facts[i], b = facts[j]
    if (a.field === b.field && a.type === b.type && (a === b || buckets.some(bucket => bucket.includes(a) && bucket.includes(b))
      || (a.status === b.status && overlaps(citations(a), citations(b)) && (enums(a) === enums(b) || legacyJurisdiction(a) || legacyJurisdiction(b))))) parent[root(i)] = root(j)
  }
  return (fact: Fact) => root(facts.indexOf(fact))
}
const latestDecisions = (context: ReviewContext) => [...new Map((context.decisions ?? []).filter(d =>
  d.tenantId === context.tenantId && d.assetId === context.assetId && d.version === context.version).map(d => [d.fingerprint, d])).values()]
export function validateDecision(bundle: FactBundle, context: ReviewContext, input: unknown, queue = buildQueue(bundle, context)) {
  const command = DecisionInputSchema.parse(input)
  if (context.identityBlocked) throw Error('identity_blocked')
  const item = queue.find(i => i.fingerprint === command.fingerprint)
  if (!item) throw Error('stale_fingerprint')
  // Keep the persisted reason in the existing database allowlist; retain the precise queue diagnostic.
  const reasonCode = item.reason === 'legacy_payout_unclear' ? 'review_payout_not_asset'
    : /^review_(price_|jurisdiction_)/.test(item.reason) || ['legacy_jurisdiction_role', 'jurisdiction_role_unsupported', 'fee_scope_mismatch'].includes(item.reason) ? `review_scope:${item.reason}` : item.reason
  const { decision } = command
  if (decision !== 'reject' && (decision === 'add' || decision === 'confirm_absent') !== !!item.missing) throw Error('wrong_operation')
  if (decision === 'confirm_absent') {
    if (item.missing?.supplemental) throw Error('supplemental_not_absence')
    if (command.value || command.choice || context.conflictFields?.includes(item.field) || rawFacts(bundle).some(raw => { const p = FactSchema.safeParse(raw); return p.success && p.data.status === 'conflicting' && covers(p.data, item.missing!) })) throw Error('conflict_not_preserved')
    return { ...command, reasonCode }
  }
  if (decision === 'reject' && item.missing) return { ...command, value: command.value ? checked(bundle, context, command.value) : undefined, reasonCode }
  let original: Fact | undefined
  if (!item.missing) {
    const versions = [...item.runA, ...item.runB]
    const selected = command.choice ? (command.choice.run === 'A' ? item.runA : item.runB)[command.choice.index] : versions.length === 1 ? versions[0] : undefined
    if (!selected || selected.blocked || !selected.fact || !isReviewable(item.reason)) throw Error(selected?.blocked ?? 'choose_run_version')
    original = checked(bundle, context, selected.fact)
    if (decision === 'reject') { if (command.value) throw Error('unexpected_value'); return { ...command, reasonCode } }
  }
  if (decision === 'approve' && (command.value || command.choice)) throw Error('use_pick_or_edit')
  if (decision === 'pick' && !command.choice) throw Error('choose_run_version')
  if (['edit', 'add'].includes(decision) && !command.value) throw Error('value_required')
  if (command.value?.type === 'jurisdiction' && command.value.status !== 'unknown') {
    const sides = command.value.status === 'conflicting' ? command.value.sides : [command.value]
    if (sides.some(s => !s.value.role)) throw Error('jurisdiction_role_required')
  }
  const value = checked(bundle, context, command.value ?? original)
  if (item.missing && !(item.missing.supplemental ? value.type === item.missing.type && value.field === item.field : covers(value, item.missing))) throw Error('wrong_mandatory_item')
  if (original) {
    if (original.type !== value.type || original.field !== value.field || original.status !== value.status) throw Error('fact_identity_changed')
    if (citations(value).some(c => !citations(original!).some(o => o.scope && c.span && o.sourceId === c.sourceId && o.scope.start <= c.span.start && o.scope.end >= c.span.end))) throw Error('quote_outside_original_passage')
  }
  for (const side of value.status === 'conflicting' ? value.sides : [value]) {
    if (side.value && 'payout' in side.value && side.value.payout && !shortPayout(side.value.payout)) throw Error('legacy_payout_unclear')
    if (side.value && 'payoutAsset' in side.value && side.value.payoutAsset && !shortPayout(side.value.payoutAsset)) throw Error('review_payout_not_asset')
    if (side.value && 'frequency' in side.value && side.value.frequency && !shortFrequency(side.value.frequency)) throw Error('review_scope_frequency_unclear')
  }
  const enforcement = verifyFacts([value], bundle.sources, [], false, rawFacts(bundle))
  const unsafe = enforcement.needsReview.find(d => ['jurisdiction_role_unsupported', 'legacy_jurisdiction_role', 'fee_scope_mismatch'].includes(d.reason))
  if (unsafe) throw Error(unsafe.reason)
  const active = latestDecisions(context).filter(d => d.value && !['reject', 'confirm_absent'].includes(d.decision) && queue.some(i => i.fingerprint === d.fingerprint))
  const values = active.map(d => checked(bundle, context, d.value))
  const originalsFor = (fingerprint: string) => queue.filter(i => i.fingerprint === fingerprint).flatMap(i => [...i.runA, ...i.runB].flatMap(v => v.fact ? [v.fact] : []))
  const group = factGroups(queue, [value, ...values], [[value, ...originalsFor(command.fingerprint)], ...values.map((v, i) => [v, ...originalsFor(active[i].fingerprint)])])
  if (values.some(v => group(v) === group(value)) || active.some(d => d.fingerprint === command.fingerprint)) throw Error('fact_group_already_approved')
  return { ...command, value, reasonCode }
}
/** Decisions are trusted repository records, never model output. Every stored approval is still re-verified. */
export function applyDecisions(bundle: FactBundle, context: ReviewContext, base: ReturnType<typeof automaticReview>) {
  const queue = buildQueue(bundle, context), flags: { fingerprint: string; reason: string }[] = []
  const latest = new Map<string, Decision>()
  for (const raw of context.decisions ?? []) {
    const parsed = DecisionSchema.safeParse(raw)
    if (!parsed.success) { flags.push({ fingerprint: raw?.fingerprint ?? '', reason: 'invalid_decision' }); continue }
    const d = parsed.data
    if (d.tenantId !== context.tenantId || d.assetId !== context.assetId || d.version !== context.version) { flags.push({ fingerprint: d.fingerprint, reason: 'needs_re_review' }); continue }
    latest.set(d.fingerprint, d) // Repository supplies append order, including deterministic tie breaking.
  }
  const shown = new Map(base.verified.filter(f => !context.identityBlocked).map(f => [factKey(f), f]))
  const provenance: Record<string, { kind: 'auto' | 'reviewer'; reviewer?: string; createdAt?: string }> = Object.fromEntries([...shown.values()].map(f => [f.factId, { kind: 'auto' }]))
  const absent = new Set<string>(), applied: Decision[] = [], rejected = new Set<string>()
  for (const d of latest.values()) {
    try {
      const { reviewer: _r, createdAt: _t, reasonCode: _c, timeToDecisionMs: _ms, tenantId: _tenant, assetId: _asset, version: _v, ...input } = d
      // approve records retain the checked value for audit, but approval must use the current original.
      const checkedInput = d.decision === 'approve' ? { ...input, value: undefined } : input
      const valid = validateDecision(bundle, { ...context, decisions: applied }, checkedInput, queue)
      const item = queue.find(i => i.fingerprint === d.fingerprint)!
      const originals = [...item.runA, ...item.runB].flatMap(v => v.fact ? [v.fact] : [])
      if (d.decision === 'confirm_absent') absent.add(item.missing!.type)
      else {
        if (d.decision === 'reject' && valid.value) rejected.add(factKey(valid.value))
        for (const f of originals) { shown.delete(factKey(f)); if (d.decision === 'reject') rejected.add(factKey(f)) }
        if (valid.value && d.decision !== 'reject') {
          const value = { ...valid.value, factId: `reviewed-${d.fingerprint.slice(2, 22)}` }
          rejected.delete(factKey(value)); shown.set(factKey(value), value); provenance[value.factId] = { kind: 'reviewer', reviewer: d.reviewer, createdAt: d.createdAt }
        }
      }
      applied.push(d)
    } catch (e) { flags.push({ fingerprint: d.fingerprint, reason: `needs_re_review:${(e as Error).message}` }) }
  }
  const candidates = [...shown].filter(([key]) => !rejected.has(key)).map(([, value]) => value)
  const links = applied.filter(d => !['reject', 'confirm_absent'].includes(d.decision)).map(d => [
    ...candidates.filter(f => f.factId === `reviewed-${d.fingerprint.slice(2, 22)}`),
    ...queue.filter(i => i.fingerprint === d.fingerprint).flatMap(i => [...i.runA, ...i.runB].flatMap(v => v.fact ? [v.fact] : [])),
  ])
  const group = factGroups(queue, candidates, links), winners = new Map<number, Fact>()
  for (const f of candidates) if (!winners.has(group(f)) || provenance[f.factId]?.kind === 'reviewer') winners.set(group(f), f)
  const verified = [...winners.values()]
  for (const id of Object.keys(provenance)) if (!verified.some(f => f.factId === id)) delete provenance[id]
  const missing = mandatory.filter(m => !verified.some(f => covers(f, m))).map(m => ({ ...m, text: `Not stated in the documents: ${m.label}.`, reason: 'no_agreed_fact' as const, reviewed: absent.has(m.type) }))
  const metrics = [...new Set(queue.map(i => i.reason.split(':')[0]))].map(reason => {
    const items = queue.filter(i => i.reason.split(':')[0] === reason), decisions = applied.filter(d => items.some(i => i.fingerprint === d.fingerprint))
    const rate = (kind: string[]) => decisions.length ? decisions.filter(d => kind.includes(d.decision)).length / decisions.length : null
    return { reason, count: items.length, decided: decisions.length, approveRate: rate(['approve', 'pick']), editRate: rate(['edit', 'add']), rejectRate: rate(['reject']), timeToDecisionMs: decisions.map(d => d.timeToDecisionMs) }
  })
  return { ...base, verified, provenance, missing, flags, metrics, identityBlocked: !!context.identityBlocked, history: context.decisions ?? [], sources: bundle.sources.map(s => ({ sourceId: s.sourceId, trust: s.trust, passages: sourceParts(s) })), queue: queue.map(i => ({ ...i, superseded: [...i.runA, ...i.runB].some(v => v.fact && winners.has(group(v.fact)) && provenance[winners.get(group(v.fact))!.factId]?.kind === 'reviewer') && !applied.some(d => d.fingerprint === i.fingerprint && d.decision !== 'reject'), decision: applied.find(d => d.fingerprint === i.fingerprint) ?? null })), progress: { decided: applied.length, total: queue.length }, coverage: { total: mandatory.length, shown: mandatory.length - missing.length, confirmedAbsent: missing.filter(m => m.reviewed).length } }
}
