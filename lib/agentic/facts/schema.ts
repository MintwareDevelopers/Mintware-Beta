import { shortPayout } from './shapes'
import { z } from 'zod/v4'
import { CitationSchema, fieldNames } from '../dossier/schema'
import { SourceSchema, type Source } from '../sources'

const text = z.string().trim().min(1).max(400)
const condition = { condition: text.optional(), prospective: z.boolean().optional() }
const scoped = { appliesTo: text.nullable().optional(), ...condition }
export const SpanSchema = z.object({ sourceId: z.string().min(1), start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict().refine(s => s.end > s.start)
export const FactCitationSchema = CitationSchema.extend({ span: SpanSchema.optional(), scope: SpanSchema.optional(), normalized: z.boolean().optional() })
const action = z.enum(['redeem', 'subscribe', 'transfer'])
export const holders = z.enum(['anyone', 'verified_customers', 'accredited_investors', 'qualified_purchasers', 'non_us_persons', 'institutions'])
export const values = {
  backing_asset: z.object({ description: text, ...condition }).strict(),
  token_standard: z.object({ standard: text, subject: text, ...condition }).strict(),
  holder_right: z.object({ right: z.enum(['beneficial_ownership', 'debt_claim', 'fund_share', 'price_tracker', 'llc_membership', 'other']), underlying: text, ...condition }).strict(),
  reserve_ratio: z.object({ units: z.number().positive().finite(), of: text, ...condition }).strict(),
  party: z.object({ role: z.enum(['issuer', 'custodian', 'attestor', 'administrator', 'transfer_agent']), name: text, domicile: text.optional(), ...condition }).strict(),
  // Legacy values parse without defaults; verification requires the explicit action before display.
  eligible_holders: z.object({
    who: z.union([holders, z.literal('residents_of')]), region: text.optional(), only: z.boolean(),
    action: z.enum(['hold', 'buy_from_issuer', 'subscribe', 'redeem_with_issuer', 'transact_with_issuer', 'invest']).optional(),
    ...condition,
  }).strict().refine(v => v.who === 'residents_of' ? !!v.region : !v.region, 'Only residency facts require a region'),
  excluded_jurisdictions: z.object({ places: z.array(text).min(1).max(30), ...condition }).strict(),
  redemption_route: z.object({
    via: z.enum(['issuer', 'secondary_market', 'none']), who: holders.nullable(),
    payout: text.nullable().optional(), payoutAsset: text.nullable().optional(), deliveryLocation: text.nullable().optional(),
    only: z.boolean().optional(), ...condition,
  }).strict(),
  minimum: z.object({ action, amount: text, unit: text, bound: z.enum(['min', 'max']).optional(), ...scoped }).strict(),
  fee: z.object({ action: z.enum(['redeem', 'subscribe', 'transfer', 'acquisition', 'asset_management', 'disposition']), rate: text.optional(), amount: text.optional(), unit: text.optional(), ...scoped }).strict()
    .refine(v => !!v.rate || (!!v.amount && !!v.unit), 'Fee requires a rate or amount and unit'),
  timing: z.object({ action, within: text.optional(), schedule: text.optional(), ...scoped }).strict()
    .refine(v => !!v.within || !!v.schedule, 'Timing requires a duration or schedule'),
  issuer_powers: z.object({ power: z.enum(['freeze', 'seize', 'refuse_redemption', 'mint_for_fees', 'pause', 'allowlist', 'refuse_transfer']), present: z.boolean(), ...condition }).strict(),
  price_source: z.object({
    kind: z.enum(['nav', 'oracle', 'market', 'accrual', 'manager_valuation', 'fixed_offering']), publisher: text.nullable(), frequency: text.nullable(),
    appliesTo: z.enum(['valuation', 'purchase', 'redemption']).optional(), markup: text.optional(), ...condition,
  }).strict(),
  market_hours: z.object({ action, hours: text, ...scoped }).strict(),
  jurisdiction: z.object({
    place: text, basis: z.enum(['domiciled_in', 'regulated_in', 'governing_law', 'incorporated_in']).optional(),
    subject: text.optional(), role: z.enum(['issuer', 'manager', 'custodian', 'administrator', 'transfer_agent', 'sponsor', 'other']).optional(), ...condition,
  }).strict(),
} as const
export type FactType = keyof typeof values
const common = { factId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), field: z.enum(fieldNames), scope: SpanSchema.optional(), citations: z.array(FactCitationSchema).max(20) }
function factSchema<T extends FactType>(type: T) {
  const value = values[type]
  return z.union([
    z.object({ ...common, type: z.literal(type), status: z.literal('stated'), value }).strict(),
    z.object({ ...common, type: z.literal(type), status: z.literal('unknown'), value: z.null(), citations: z.array(FactCitationSchema).length(0) }).strict(),
    z.object({ ...common, type: z.literal(type), status: z.literal('conflicting'), value: z.null(),
      sides: z.array(z.object({ value, scope: SpanSchema.optional(), citations: z.array(FactCitationSchema).min(1).max(20) }).strict()).min(2).max(5),
    }).strict(),
  ])
}
export const FactSchema = z.union([
  factSchema('backing_asset'), factSchema('token_standard'), factSchema('holder_right'), factSchema('reserve_ratio'), factSchema('party'), factSchema('eligible_holders'),
  factSchema('excluded_jurisdictions'), factSchema('redemption_route'), factSchema('minimum'), factSchema('fee'),
  factSchema('timing'), factSchema('issuer_powers'), factSchema('price_source'), factSchema('market_hours'), factSchema('jurisdiction'),
])
export type Fact = z.infer<typeof FactSchema>
export type Value<T extends FactType> = z.infer<(typeof values)[T]>
export function hasCurrentFields(fact: Fact, requireRole = false) {
  return (fact.status === 'conflicting' ? fact.sides : fact.status === 'stated' ? [fact] : []).every(side => {
    const value = side.value
    if (fact.type === 'party') return !('domicile' in value)
    if (fact.type === 'jurisdiction') return (!requireRole || 'role' in value && !!value.role) && 'basis' in value && !!value.basis && 'subject' in value && !!value.subject
    if (fact.type === 'price_source') return 'appliesTo' in value && !!value.appliesTo
    return fact.type !== 'redemption_route' || 'payoutAsset' in value && value.payoutAsset !== undefined
  })
}
export const FactBundleSchema = z.object({
  schemaVersion: z.union([z.literal(2), z.literal(3)]).optional(),
  extraction: z.object({ promptVersion: z.enum(['facts-extract-v1', 'facts-extract-v2', 'facts-extract-v3', 'facts-extract-v4', 'facts-extract-v5', 'facts-extract-v6', 'facts-extract-v7']), runA: z.unknown(), runB: z.unknown() }).strict().optional(),
  // Explicit reviewer decision, covered by the immutable asset-version review; never model output.
  confirmedEnumFactIds: z.array(z.string().min(1).max(100)).max(100).optional(),
  facts: z.array(FactSchema).min(1).max(100),
  sources: z.array(z.custom<Source>(v => SourceSchema.safeParse(v).success)).min(1).max(20),
}).strict().refine(v => new Set(v.facts.map(f => f.factId)).size === v.facts.length, 'Duplicate fact ID')
  .refine(v => new Set(v.sources.map(s => s.sourceId)).size === v.sources.length, 'Duplicate source ID')
  .refine(v => v.schemaVersion !== 3 || v.facts.every(f => hasCurrentFields(f, ['facts-extract-v6', 'facts-extract-v7'].includes(v.extraction?.promptVersion ?? ''))), 'New facts require v3 fields')
  .refine(v => (v.confirmedEnumFactIds ?? []).every(id => v.facts.some(f => f.factId === id)), 'Unknown enum confirmation')
  .transform(bundle => ({ ...bundle, facts: bundle.facts.map(normalizeLegacyFact) }))
export type FactBundle = z.infer<typeof FactBundleSchema>

/** Preserve the legacy wording for diagnostics; never reinterpret a place as money. */
export function normalizeLegacyFact(fact: Fact): Fact {
  if (fact.type !== 'redemption_route' || fact.status === 'unknown') return fact
  const result = structuredClone(fact)
  for (const side of result.status === 'conflicting' ? result.sides : [result]) {
    if (side.value.payoutAsset === undefined) side.value.payoutAsset = side.value.payout && shortPayout(side.value.payout) ? side.value.payout : null
    if (!side.value.payout || shortPayout(side.value.payout)) delete side.value.payout
  }
  return result
}
