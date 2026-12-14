import { z } from 'zod/v4'
import { WrapperPackageSchema } from './wrapper'
import { FactSchema } from '../facts/schema'
import { LaunchPackageSchema, type LaunchPackage } from '../launch/types'

export const fingerprint = z.string().regex(/^[a-f0-9]{64}$/)
export const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .refine((v) => !/^0x0{40}$/i.test(v))
  .transform((v) => v.toLowerCase())
export const SourceRefSchema = z
  .object({ sourceId: z.string().min(1), contentHash: z.string().regex(/^0x[a-f0-9]{64}$/) })
  .strict()
export const keys = [
  'token_address',
  'transfer_policy',
  'price_policy',
  'claim',
  'backing',
  'eligibility',
  'appraisal_policy',
  'launch_settings',
  'redemption',
] as const
export const QuestionSchema = z
  .object({
    id: fingerprint,
    intakeFingerprint: fingerprint,
    type: z.literal('issuer_question'),
    field: z.enum(keys),
    text: z.string().min(1),
  })
  .strict()
export const OperationsTaskSchema = QuestionSchema.extend({ type: z.literal('operations_task') })
export const AnswerSchema = z
  .object({
    questionId: fingerprint,
    intakeFingerprint: fingerprint,
    value: z.string().trim().min(1).max(4000),
  })
  .strict()
export type Answer = z.infer<typeof AnswerSchema>
export const AssetIntakeSchema = z
  .object({
    assetId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    chainId: z.number().int().positive().safe(),
    tokenAddresses: z.array(address).max(10),
    poolChoice: z.enum(['existing_third_party', 'liquid']).optional(),
    documents: z.array(SourceRefSchema).max(20),
    answers: z.array(AnswerSchema).max(20).optional(),
  })
  .strict()
  .refine(
    (i) =>
      new Set(i.documents.map((d) => d.sourceId)).size === i.documents.length &&
      new Set(i.tokenAddresses).size === i.tokenAddresses.length,
    'Duplicate intake identity',
  )
export type AssetIntake = z.infer<typeof AssetIntakeSchema>
export const RoutingEntrySchema = z
  .object({
    step: z.string().min(1),
    outcome: z.enum(['auto', 'ask', 'escalate']),
    reason: z.string().min(1),
    evidence: z.array(z.string()),
  })
  .strict()
export type RoutingEntry = z.infer<typeof RoutingEntrySchema>
export const PolicyFactSchema = z
  .object({
    factId: z.string(),
    field: z.enum(keys),
    status: z.enum(['verified', 'stated', 'unknown', 'conflicting']),
    value: z.string().nullable(),
    evidence: z.array(z.string()),
    reviewed: z.boolean(),
    provenance: z.enum(['document', 'onchain', 'issuer_answer']),
    questionId: fingerprint.optional(),
    intakeFingerprint: fingerprint.optional(),
    label: z.string().optional(),
  })
  .strict()
export type PolicyFact = z.infer<typeof PolicyFactSchema>
export const ForkTestSchema = z
  .object({
    status: z.enum(['passed', 'failed', 'not_run']),
    reason: z.string(),
    launchFingerprint: fingerprint,
    chainId: z.number().int().positive(),
    block: z.string().optional(),
    evidence: z.array(z.string()),
  })
  .strict()
export type ForkTest = z.infer<typeof ForkTestSchema>
export const OnboardingPackageSchema = z
  .object({
    version: z.literal('onboarding-v1'),
    assetId: z.string(),
    chainId: z.number().int().positive(),
    intakeFingerprint: fingerprint,
    packageFingerprint: fingerprint,
    evidenceFingerprint: fingerprint,
    fixture: z.boolean(),
    profile: z
      .object({
        facts: z.array(FactSchema),
        policyFacts: z.array(PolicyFactSchema),
        notices: z.array(z.string()),
      })
      .strict(),
    template: z.enum(['A_open_oracle', 'B_permissioned_pool', 'C_issuer_wrapper', 'escalate']),
    templateReasons: z.array(z.string()),
    launchPackage: z
      .custom<LaunchPackage>((v) => LaunchPackageSchema.safeParse(v).success)
      .optional(),
    wrapperPackage: WrapperPackageSchema.optional(),
    forkTest: ForkTestSchema.optional(),
    monitoring: z
      .object({
        approvalRequired: z.literal(true),
        live: z.literal(false),
        checks: z.array(z.object({ kind: z.string(), route: z.array(z.string()) }).strict()),
        policies: z.array(
          z
            .object({
              path: z.string(),
              contentHash: fingerprint,
              action: z.literal('approve engine-specific policy'),
            })
            .strict(),
        ),
      })
      .strict()
      .optional(),
    routing: z.array(RoutingEntrySchema),
    questions: z.array(QuestionSchema).max(5),
    operationsTasks: z.array(OperationsTaskSchema),
    questionNotice: z.string().optional(),
    escalations: z.array(
      z.object({ step: z.string(), reason: z.string(), evidence: z.array(z.string()) }).strict(),
    ),
    status: z.enum(['ready_for_signoff', 'needs_answers', 'escalated']),
    executable: z.literal(false),
  })
  .strict()
export type OnboardingPackage = z.infer<typeof OnboardingPackageSchema>
