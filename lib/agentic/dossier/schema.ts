import { z } from 'zod/v4'
export const fieldNames = ['claim','backing','eligibility','redemption','issuer','custodian','markOrNavSource','marketHours','transferRestrictions','jurisdiction'] as const
export const CitationSchema = z.object({ sourceId: z.string().min(1).max(200), page: z.number().int().positive().nullable(), quote: z.string().trim().min(1).max(2000) }).strict()
export const FieldSchema = z.object({ status: z.enum(['stated','unknown','conflicting']), value: z.string().max(3000).nullable(), citations: z.array(CitationSchema).max(20) }).strict()
export const ExtractionSchema = z.object({
  claim: FieldSchema, backing: FieldSchema, eligibility: FieldSchema, redemption: FieldSchema,
  issuer: FieldSchema, custodian: FieldSchema, markOrNavSource: FieldSchema, marketHours: FieldSchema,
  transferRestrictions: FieldSchema, jurisdiction: FieldSchema,
}).strict()
export type Extraction = z.infer<typeof ExtractionSchema>
// Optional validationRule preserves legacy artifact serialization; new verification always records it.
export const VerifiedFieldSchema = FieldSchema.extend({
  // Up to 20 model citations plus one deterministic onchain observation.
  citations: z.array(CitationSchema.extend({ validationRule: z.enum(['text_quote','complete_row','onchain']).optional() })).max(21),
  droppedCitations: z.array(CitationSchema.extend({ reason: z.enum(['citation_not_found','below_length_floor']) })).max(20).optional(),
  reason: z.enum(['citation_not_found','not_stated','document_conflict','onchain_override','onchain_confirmed','verified_quote']),
})
export const VerifiedSchema = z.object({
  claim: VerifiedFieldSchema, backing: VerifiedFieldSchema, eligibility: VerifiedFieldSchema, redemption: VerifiedFieldSchema,
  issuer: VerifiedFieldSchema, custodian: VerifiedFieldSchema, markOrNavSource: VerifiedFieldSchema, marketHours: VerifiedFieldSchema,
  transferRestrictions: VerifiedFieldSchema, jurisdiction: VerifiedFieldSchema,
}).strict()
export type Verified = z.infer<typeof VerifiedSchema>
