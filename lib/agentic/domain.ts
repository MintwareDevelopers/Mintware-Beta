import { DecisionSchema, type Decision } from './facts/review'
import { z } from 'zod'
import { FactBundleSchema, type FactBundle } from './facts/schema'
import { VerifiedSchema, fieldNames, type Verified } from './dossier/schema'

const id = z.string().trim().min(1).max(200)
const timestamp = z.string().datetime({ offset: true })
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
  .refine(value => !/^0x0{40}$/i.test(value), 'Zero address is not an asset or market')
  .transform(value => value.toLowerCase())

export const TokenIdentitySchema = z.object({
  chainId: z.number().int().positive().safe(),
  address,
  decimals: z.number().int().min(0).max(255),
}).strict()

// Amounts stay in base units. Never coerce a floating-point number into money.
export const MoneySchema = z.object({
  token: TokenIdentitySchema,
  amountAtomic: z.string().regex(/^(0|[1-9][0-9]*)$/)
    .refine(value => value.length <= 78 && /^(0|[1-9][0-9]*)$/.test(value)
      && BigInt(value) < 2n ** 256n, 'Amount must be a canonical uint256'),
}).strict()

const ReviewSchema = z.object({ reviewerId: id, reviewedAt: timestamp }).strict()

export const EvidenceSchema = z.object({
  evidenceId: id,
  sourceId: id,
  contentHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  locator: z.string().trim().min(1).max(2000),
  observedAt: timestamp,
  expiresAt: timestamp,
  visibility: z.enum(['issuer_private', 'public']),
  review: ReviewSchema.nullable(),
}).strict().superRefine((value, ctx) => {
  if (Date.parse(value.expiresAt) <= Date.parse(value.observedAt)) {
    ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: 'Evidence expiry must follow observation' })
  }
  if (value.review && Date.parse(value.review.reviewedAt) < Date.parse(value.observedAt)) {
    ctx.addIssue({ code: 'custom', path: ['review'], message: 'Review cannot precede observation' })
  }
})

const FactSchema = z.object({
  summary: z.string().trim().min(1).max(4000),
  evidenceIds: z.array(id).min(1),
}).strict()

export const AssetVersionSchema = z.object({
  assetId: id,
  tenantId: id,
  version: z.number().int().positive().safe(),
  status: z.enum(['draft', 'reviewed', 'published']),
  token: TokenIdentitySchema,
  instrument: z.enum(['allocated_asset', 'fund_share', 'debt_claim', 'strategy_share', 'synthetic', 'unknown']),
  facts: z.object({ claim: FactSchema, backing: FactSchema, eligibility: FactSchema, redemption: FactSchema }).strict(),
  evidence: z.array(EvidenceSchema).min(1),
  review: ReviewSchema.nullable(),
  issues: z.array(z.object({ code: z.literal('token_identity_mismatch'), blocking: z.literal(true), detail: z.string() }).strict()).optional(),
  factDecisions: z.custom<Decision[]>(v => DecisionSchema.array().safeParse(v).success).optional(), // Repository-only read projection.
  typedFacts: z.custom<FactBundle>(value => FactBundleSchema.safeParse(value).success).optional(),
  dossier: z.custom<Verified>(value => VerifiedSchema.safeParse(value).success).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.status !== 'draft' && value.issues?.some(i => i.blocking)) ctx.addIssue({ code: 'custom', path: ['issues'], message: 'token_identity_mismatch' })
  const evidence = new Map(value.evidence.map(item => [item.evidenceId, item]))
  if (value.typedFacts) {
    for (const field of fieldNames) {
      if (value.dossier?.[field].status === 'conflicting'
        && !value.typedFacts.facts.some(f => f.field === field && f.status === 'conflicting')) {
        ctx.addIssue({ code: 'custom', path: ['typedFacts'], message: 'Typed facts must preserve dossier conflicts' })
      }
    }
    for (const source of value.typedFacts.sources) {
      const stored = value.evidence.find(e => e.sourceId === source.sourceId)
      if (!stored || stored.contentHash !== source.contentHash || stored.locator !== source.url || stored.observedAt !== source.fetchedAt
        || (value.status !== 'draft' && (!stored.review || stored.visibility !== 'public'))) {
        ctx.addIssue({ code: 'custom', path: ['typedFacts'], message: 'Typed facts require matching reviewed public evidence' })
      }
    }
  }
  if (value.dossier) {
    for (const field of Object.values(value.dossier)) {
      if (field.citations.some(c => !value.evidence.some(e => e.sourceId === c.sourceId))) {
        ctx.addIssue({ code: 'custom', path: ['dossier'], message: 'Dossier citation requires stored evidence' })
      }
    }
  }
  if (evidence.size !== value.evidence.length) {
    ctx.addIssue({ code: 'custom', path: ['evidence'], message: 'Duplicate evidence ID' })
  }
  if (value.status !== 'draft' && (!value.review || value.instrument === 'unknown')) {
    ctx.addIssue({ code: 'custom', path: ['review'], message: 'Reviewed assets require a known instrument and review' })
  }
  for (const [name, fact] of Object.entries(value.facts)) {
    if (new Set(fact.evidenceIds).size !== fact.evidenceIds.length) {
      ctx.addIssue({ code: 'custom', path: ['facts', name], message: 'Duplicate evidence reference' })
    }
    for (const evidenceId of fact.evidenceIds) {
      const source = evidence.get(evidenceId)
      if (!source || (value.status !== 'draft' && !source.review)) {
        ctx.addIssue({ code: 'custom', path: ['facts', name], message: 'Fact requires existing reviewed evidence' })
      }
      if (source?.review && value.review && Date.parse(source.review.reviewedAt) > Date.parse(value.review.reviewedAt)) {
        ctx.addIssue({ code: 'custom', path: ['review'], message: 'Asset review must include the referenced evidence reviews' })
      }
    }
  }
})

export const CapabilityQuerySchema = z.object({
  tenantId: id,
  assetId: id,
  assetVersion: z.number().int().positive().safe(),
  chainId: z.number().int().positive().safe(),
  marketAddress: address,
  operation: z.enum(['market_deposit', 'market_withdraw']),
}).strict()

export type AssetVersion = z.infer<typeof AssetVersionSchema>
export type CapabilityQuery = z.infer<typeof CapabilityQuerySchema>
export type TokenIdentity = z.infer<typeof TokenIdentitySchema>

/** This is a projection, not an authorization boundary. Input must come from a trusted scoped repository. */
export function publicAssetSummary(input: unknown) {
  const asset = AssetVersionSchema.parse(input)
  if (asset.status !== 'published') return null
  const usedIds = new Set(Object.values(asset.facts).flatMap(fact => fact.evidenceIds))
  const evidence = asset.evidence.filter(item => usedIds.has(item.evidenceId))
  // Whitelist public fields. Never spread the internal asset/evidence record into a response.
  return {
    assetId: asset.assetId,
    version: asset.version,
    token: asset.token,
    instrument: asset.instrument,
    // Metadata is not a claim of current freshness; consumers compare it to their clock.
    reviewedAt: asset.review!.reviewedAt,
    evidenceObservedAt: new Date(Math.min(...evidence.map(item => Date.parse(item.observedAt)))).toISOString(),
    evidenceExpiresAt: new Date(Math.min(...evidence.map(item => Date.parse(item.expiresAt)))).toISOString(),
    facts: {
      claim: asset.facts.claim.summary,
      backing: asset.facts.backing.summary,
      eligibility: asset.facts.eligibility.summary,
      redemption: asset.facts.redemption.summary,
    },
  }
}
