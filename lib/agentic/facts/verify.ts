import { prepareFactSources } from './chrome'
import type { Source } from '../sources'
import { loadBearingTokens } from '../journey/faithful'
import { FactSchema, normalizeLegacyFact, hasCurrentFields, type Fact } from './schema'
import { shortPayout, shortFrequency } from './shapes'
import { scopeMarkers, priceMarkers } from './markers'

import { anchorFact, normalize, snapshotText } from './spans'
// Small, auditable lexical cues. Presence is not semantic entailment; publication still requires review.
const cues: Record<string, RegExp> = {
  llc_membership: /ownership interest|limited liability company units/i, acquisition: /acquisition/i, asset_management: /asset management/i, disposition: /disposition/i,
  refuse_transfer: /refuse a transfer/i, fixed_offering: /fixed offering price/i, manager_valuation: /valued by the Managing Members/i,
  beneficial_ownership: /beneficial owner(?:ship)?/i, debt_claim: /\bdebt\b|bearer note/i,
  fund_share: /\bfund\b[\s\S]*\bshares\b|\bshares\b[\s\S]*\bfund\b/i,
  price_tracker: /economic exposure|tracks? (?:the )?price/i, other: /other rights/i,
  issuer: /\bissu(?:er|ed|es)\b|from us|paxos platform|with ondo/i,
  manager: /manager/i, sponsor: /sponsor/i, custodian: /custod|held by/i, attestor: /attest/i, administrator: /administrat/i, transfer_agent: /transfer agent/i,
  domiciled_in: /\bdomicile(?:d)?\b|based in|[a-z]+-based/i, regulated_in: /regulated (?:under|by|in)/i,
  governing_law: /governed by[\s\S]*law/i, incorporated_in: /incorporated|organi[sz]ed in/i,
  residents_of: /residents? of/i,
  anyone: /anyone|all holders|every holder/i, verified_customers: /verified customers/i,
  accredited_investors: /accredited investors/i, qualified_purchasers: /qualified purchasers/i,
  non_us_persons: /non-?u\.?s\.?|regulation s|not[^.]*u\.?s\.? persons/i, institutions: /institution(?:s|al investors)/i,
  secondary_market: /secondary market/i, none: /no redemption|cannot redeem|not redeemable/i,
  redeem: /redeem|redemption|conversion/i, subscribe: /subscri|purchase/i, transfer: /transfer/i,
  freeze: /freez/i, seize: /seiz/i, refuse_redemption: /refuse[^.]*redeem|refuse[^.]*redemption/i,
  mint_for_fees: /(?:storage )?fees[^.]*issuing|mint[^.]*fees/i, pause: /paus/i, allowlist: /allowlist|whitelist/i,
  nav: /\bnav\b|net asset value/i, oracle: /oracle|price feed/i, market: /market|streaming price quote/i, accrual: /accru/i,
}
const purchase = /\b(?:purchase|buy|acquire|subscribe|issued? to)\b/i
const redemption = /\b(?:redeem|redemption|convert)\b/i
const holding = /\b(?:hold|holders?|own|held by|available to|offer(?:ed)? (?:this product )?to|sold to|transfer(?:red)? to)\b/i
const forward = /\b(?:will|shall(?! not be liable)|plans to|intends to|expects to|is expected to|aims to|to be launched|upcoming|coming soon)\b/i
function actionCue(action: unknown, text: string) {
  if (action === 'invest') return /\binvest(?:ors?|ment|ing)?\b/i.test(text)
  if (action === 'hold') return holding.test(text)
  if (action === 'buy_from_issuer' || action === 'subscribe') return purchase.test(text)
  if (action === 'redeem_with_issuer') return redemption.test(text)
  return action === 'transact_with_issuer' && purchase.test(text) && redemption.test(text)
}
// Associate tense with the clause naming this fact, rather than an unrelated sentence in a long quote.
function planned(value: Record<string, unknown>, scopes: string[]) {
  const anchors = ['name', 'publisher', 'underlying', 'place', 'of', 'hours', 'within', 'schedule', 'amount', 'rate', 'frequency', 'payout', 'payoutAsset', 'deliveryLocation', 'subject', 'region', 'markup']
    .flatMap(key => typeof value[key] === 'string' ? [normalize(value[key] as string)] : [])
  if (Array.isArray(value.places)) anchors.push(...value.places.map(p => normalize(String(p))))
  return scopes.some(scope => [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(scope)]
    .flatMap(s => s.segment.split(/;|,?\s+but\s+|,\s+(?:and|while|whereas)\s+/i)).some(clause => {
      const text = normalize(clause)
      const relevant = anchors.length ? anchors.some(a => text.includes(a))
        : Object.entries(value).some(([k, v]) => enumKeys.has(k) && cues[String(v)]?.test(text))
      return relevant && forward.test(text)
    }))
}
const limiter = /\bonly\b|solely|exclusively|restricted to|may not[^.]*other than|requires?[^.]*to be/i
const directions = { min: /\bminimum\b|at least|not less than/i, max: /\bmaximum\b|up to|not more than|no more than/i }
const enumKeys = new Set(['right', 'role', 'who', 'via', 'action', 'power', 'kind', 'basis'])
export type Diagnostic = { factId: string; reason: string; fact?: unknown }
export type Verification = { verified: Fact[]; needsReview: Diagnostic[]; dropped: Diagnostic[] }

function checkValue(value: Record<string, unknown>, quotes: string[], type: Fact['type']): string | null {
  let cueFailure: string | null = null
  for (const [key, literal] of Object.entries(value)) {
    if (literal === null) continue
    if (key === 'bound') {
      const text = quotes.filter(q => normalize(q).includes(normalize(String(value.amount))) && normalize(q).includes(normalize(String(value.unit)))).join(' ')
      const bound = literal as 'min' | 'max'
      if (!directions[bound].test(text) || directions[bound === 'min' ? 'max' : 'min'].test(text)) cueFailure = 'review_direction'
      continue
    }
    if (key === 'appliesTo' && type === 'price_source') continue
    if (key === 'action' && type === 'eligible_holders') continue
    if (key === 'role' && type === 'jurisdiction' && ['issuer', 'other'].includes(String(literal))) continue
    if (enumKeys.has(key)) {
      if (!quotes.some(q => cues[String(literal)]?.test(normalize(q)))) cueFailure = key === 'power' ? 'review_power_cue' : `enum_cue_missing:${key}`
      continue
    }
    if (typeof literal === 'boolean') {
      const text = quotes.join(' ')
      if (key === 'only' && literal && !limiter.test(text)) cueFailure = 'review_only'
      if (key === 'only' && !literal && limiter.test(text)) cueFailure = 'review_only_false'
      if (key === 'present') {
        const negative = /\b(?:not|no|cannot|never)\b/i.test(text)
        if (negative === literal) cueFailure = 'review_polarity'
      }
      continue
    }
    for (const part of Array.isArray(literal) ? literal : [literal]) {
      const tokens = loadBearingTokens(String(part))
      const found = quotes.some(quote => {
        const available = loadBearingTokens(key === 'place' && value.basis === 'domiciled_in' ? quote.replace(/-based\b/gi, ' based') : quote)
        if (![...tokens].every(t => available.has(t))) return false
        // Number normalization permits 1/one; all other literal text must occur intact, not as a bag of words.
        if (typeof part === 'number') return tokens.size > 0
        const escaped = normalize(String(part)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(normalize(quote))
      })
      if (!found) return `literal_not_in_quote:${key}:${JSON.stringify(part)}`
    }
  }
  return cueFailure
}

function scopeFailure(fact: Fact, value: Record<string, unknown>, citations: Fact['citations'], sources: Source[]): string | null {
  const quotedText = citations.map(c => normalize(c.quote)).join(' ')
  if (fact.type === 'jurisdiction' && /\bnot\b[^.]*\b(?:regulated|domiciled|incorporated|governed|based|organised|organized)\b/i.test(quotedText)) return 'review_polarity'
  if (fact.type === 'eligible_holders') {
    if (value.who === 'residents_of' && /\bnon[- ]residents?|\b(?:not|never)\b[^.]*\b(?:require|residents?)\b|\b(?:don't|doesn't) require/i.test(quotedText)) return 'review_polarity'
    if (!value.action) return 'review_action_missing'
    if (!actionCue(value.action, citations.map(c => normalize(c.quote)).join(' '))) return 'review_action_cue_missing'
  }
  if (fact.type === 'redemption_route' && value.payoutAsset === undefined && value.payout === undefined) return 'review_payout_not_asset'
  if (typeof value.payout === 'string' && !shortPayout(value.payout)) return 'legacy_payout_unclear'
  if (typeof value.payoutAsset === 'string' && !shortPayout(value.payoutAsset)) return 'review_payout_not_asset'
  if (fact.type === 'jurisdiction' && fact.status !== 'conflicting' && (!value.basis || !value.subject)) return 'review_jurisdiction_basis_missing'
  if (fact.type === 'price_source' && !value.appliesTo) return 'review_price_appliesTo_missing'
  if (fact.type === 'price_source' && value.appliesTo === 'valuation' && citations.some(c => /cost to (?:purchase|acquire)|purchase cost/i.test(c.quote)) && !citations.some(c => /valuation|net asset value|\bNAV\b|price feed/i.test(c.quote))) return 'review_price_valuation_unproven'
  if (fact.type === 'price_source' && value.appliesTo !== 'valuation') {
    const text = citations.map(c => c.quote).join(' ')
    if (!(value.appliesTo === 'purchase' ? purchase : redemption).test(text)) return 'review_price_action_cue_missing'
  }
  if (typeof value.frequency === 'string' && !shortFrequency(value.frequency)) return 'review_scope_frequency_unclear'
  const scopes = citations.map(c => {
    const source = sources.find(s => s.sourceId === c.sourceId)!
    return snapshotText(source).slice(c.scope!.start, c.scope!.end)
  })
  if (fact.type === 'fee' && typeof value.appliesTo === 'string') {
    for (const scope of scopes.map(normalize)) {
      const chargedFor = scope.match(/fee (?:for|on) ([^,;.]+)/)?.[1]?.split(/\bin addition\b|\bplus\b|\band\b/)[0]
      if (/in addition|additional cost/.test(scope) && chargedFor && !chargedFor.includes(normalize(value.appliesTo))) return 'fee_scope_mismatch'
    }
  }
  const prospective = planned(value, scopes)
  if (prospective && value.prospective !== true) return 'review_prospective_missing'
  if (!prospective && value.prospective === true) return 'review_prospective_without_marker'
  if (fact.type === 'minimum' && !value.bound) return 'review_direction_missing'
  if (fact.type === 'redemption_route' && typeof value.only !== 'boolean') return 'review_only_missing'
  if (['minimum', 'fee', 'timing', 'market_hours'].includes(fact.type)) {
    if (value.appliesTo === undefined) return 'review_appliesTo_missing'
    if (value.appliesTo === null && !citations.some(c => /\b(?:all|every|any) (?:redemptions?|methods?|transfers?|subscriptions?|payouts?)\b/i.test(c.quote))) return 'review_scope_all_not_stated'
  }
  for (const citation of citations) {
    const source = sources.find(s => s.sourceId === citation.sourceId)!
    const scope = normalize(snapshotText(source).slice(citation.scope!.start, citation.scope!.end))
    const represented = normalize([value.condition, value.appliesTo].filter(v => typeof v === 'string').join(' '))
    if (fact.type === 'price_source' || fact.type === 'fee') {
      const condition = normalize([value.condition, value.markup].filter(Boolean).join(' '))
      for (const match of scope.matchAll(new RegExp(`\\b(${priceMarkers.join('|')})\\b`, 'g'))) {
        const phrase = scope.slice(match.index).split(/[.;,:!?]/)[0].trim()
        if (!condition.includes(phrase)) return `review_scope_marker:${phrase}`
      }
    }
    for (const match of scope.matchAll(new RegExp(`\\b(${scopeMarkers.join('|')})\\b`, 'g'))) {
      const marker = match[1]
      // Only is represented by the typed flag; other markers must retain their governed phrase.
      if (['only', 'solely', 'exclusively'].includes(marker) && value.only === true) {
        const governed = scope.slice(match.index + match[0].length).split(/[.;]/)[0]
        if ((value.who && cues[String(value.who)]?.test(governed)) || (typeof value.payout === 'string' && governed.includes(normalize(value.payout)))) continue
      }
      const tail = scope.slice(match.index + match[0].length).split(/[.;,:!?]/)[0].trim()
      if (!tail || !represented.includes(tail)) return `review_scope:${marker}:${tail}`
    }
  }
  return null
}

/** Reject each bad fact independently. Review overrides never bypass v2 scope/direction checks. */
export function verifyFacts(inputs: unknown[], sources: Source[], confirmedEnumFactIds: readonly string[] = [], requireCurrentFields: boolean | 'legacy' = false, contextFacts: unknown[] = inputs): Verification {
  sources = prepareFactSources(sources)
  const result: Verification = { verified: [], needsReview: [], dropped: [] }
  const parties = contextFacts.flatMap(input => {
    const p = FactSchema.safeParse(input)
    return p.success && p.data.type === 'party' && p.data.status === 'stated' && p.data.value.role === 'issuer' ? [p.data] : []
  })
  const issuers = parties.length ? verifyFacts([...new Map(parties.map(p => [JSON.stringify(p), p])).values()], sources, [], false, []).verified : []
  const ids = inputs.map(f => f && typeof f === 'object' && 'factId' in f ? String(f.factId) : '')
  if (new Set(sources.map(s => s.sourceId)).size !== sources.length) throw Error('duplicate_source')
  for (const [index, input] of inputs.entries()) {
    const parsed = FactSchema.safeParse(input)
    const factId = ids[index]
    if (!parsed.success || ids.filter(id => id === factId).length !== 1) {
      result.dropped.push({ factId, reason: 'schema_or_duplicate_id', fact: input }); continue
    }
    let fact: Fact
    try { fact = anchorFact(normalizeLegacyFact(parsed.data), sources) }
    catch (error) {
      result.dropped.push({ factId, reason: (error as Error).message, fact: input }); continue
    }
    if (fact.status === 'unknown') { result.verified.push(fact); continue }
    const sides = fact.status === 'conflicting' ? fact.sides : [{ value: fact.value, citations: fact.citations }]
    const failures: string[] = []
    if (requireCurrentFields && !hasCurrentFields(fact, requireCurrentFields === true)) failures.push('review_scope_legacy_fields')
    if (sides.some(s => s.citations.some(c => sources.find(source => source.sourceId === c.sourceId)?.chrome?.some(span => c.span && span.start <= c.span.start && span.end >= c.span.end)))) failures.push('site_chrome')
    if (sides.some(s => s.citations.some(c => sources.find(source => source.sourceId === c.sourceId)?.trust))) failures.push('source_untrusted')
    if (fact.status === 'conflicting' && new Set(sides.map(s => JSON.stringify(s.value))).size < 2) failures.push('duplicate_conflict_sides')
    if (fact.status === 'conflicting' && new Set(sides.flatMap(s => s.citations.map(c => JSON.stringify(c.span)))).size < 2) failures.push('duplicate_conflict_evidence')
    for (const side of sides) {
      if (fact.type === 'jurisdiction' && 'place' in side.value) {
        const value = side.value
        const matched = issuers.some(p => p.type === 'party' && p.status === 'stated' && normalize(p.value.name) === normalize(value.subject ?? ''))
        if (!value.role) {
          value.role = matched ? 'issuer' : 'other'
          if (!matched) failures.push('legacy_jurisdiction_role')
        } else if (value.role === 'issuer' && !matched && !side.citations.some(c => {
          const subject = normalize(value.subject ?? '')
          const escaped = subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const linked = new RegExp(`\\b(?:issued by ${escaped}\\b|(?:the )?issuer[,:]? ${escaped}\\b|${escaped}[, ]+(?:(?:is )?(?:the |an? )?)issuer\\b)`)
          return subject && normalize(c.quote).split(/[.;]/).some(clause => !/\bnot\b/i.test(clause) && (subject === 'issuer' ? /\bissuer\b/.test(clause) : linked.test(clause)))
        })) failures.push('jurisdiction_role_unsupported')
      }
      if (!side.citations.length) { failures.push('citation_not_verified'); continue }
      const valueFailure = checkValue(side.value, side.citations.map(c => c.quote), fact.type)
      if (valueFailure && !(valueFailure.startsWith('enum_') && confirmedEnumFactIds.includes(factId))) failures.push(valueFailure)
      const scope = scopeFailure(fact, side.value, side.citations, sources)
      if (scope) failures.push(scope)
    }
    const hard = failures.find(f => !f.startsWith('enum_') && !f.startsWith('review_') && !['legacy_payout_unclear', 'legacy_jurisdiction_role', 'jurisdiction_role_unsupported', 'fee_scope_mismatch'].includes(f))
    const failure = hard ?? failures.find(f => f === 'fee_scope_mismatch') ?? failures[0]
    if (!failure) result.verified.push(fact)
    else {
      // Preserve the diagnostic, but never present a place or markup clause as a typed payout/schedule.
      if (!hard) for (const side of sides) {
        if ('payoutAsset' in side.value && side.value.payoutAsset && !shortPayout(side.value.payoutAsset)) side.value.payoutAsset = null
        if ('frequency' in side.value && side.value.frequency && !shortFrequency(side.value.frequency)) side.value.frequency = null
      }
      const diagnostics = hard ? result.dropped : result.needsReview
      diagnostics.push({ factId, reason: failure, fact })
    }
  }
  return result
}
