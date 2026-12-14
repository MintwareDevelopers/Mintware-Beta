import { z } from 'zod'

export const TaskScopeSchema = z.object({ tenantId: z.string().uuid(), taskId: z.string().uuid() }).strict()
const positive = z.number().int().positive().max(2147483647)
export const TaskPlanSchema = z.object({
  action: z.enum(['prepare_issuer_package', 'prepare_investor_plan']),
  assetId: z.string().trim().min(1).max(200), assetVersion: positive,
  chainId: z.number().int().positive().safe(),
  inputDigest: z.string().regex(/^[a-f0-9]{64}$/),
  templateVersion: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
  policyVersion: z.literal('preparation-v1'),
  expiresAt: z.string().datetime({ offset: true }),
  // Explicitly no spending or signing authority, including paid model calls in this slice.
  executable: z.literal(false),
}).strict()
export const TaskMutationSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('create'), expectedRevision: z.literal(0), plan: TaskPlanSchema }).strict(),
  z.object({ operation: z.literal('revise'), expectedRevision: positive, plan: TaskPlanSchema }).strict(),
  z.object({ operation: z.literal('approve'), expectedRevision: positive, planDigest: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.string().datetime({ offset: true }) }).strict(),
  z.object({ operation: z.literal('revoke'), expectedRevision: positive }).strict(),
  z.object({ operation: z.literal('cancel'), expectedRevision: positive }).strict(),
])
export const PreparationResultSchema = z.object({
  artifactDigest: z.string().regex(/^[a-f0-9]{64}$/),
  // No prompts, documents, credentials, arbitrary logs or provider responses in traces.
  inputTokens: z.number().int().nonnegative().max(2147483647),
  outputTokens: z.number().int().nonnegative().max(2147483647),
  costMicrousd: z.number().int().nonnegative().safe().nullable(),
  pricingStatus: z.literal('pricing_unknown').optional(),
  provider: z.enum(['deterministic', 'anthropic']),
  model: z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/).optional(),
  promptVersion: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional(),
  cacheReadTokens: z.number().int().nonnegative().max(2147483647).optional(),
  cacheWriteTokens: z.number().int().nonnegative().max(2147483647).optional(),
  implementationVersion: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
}).strict().superRefine((value, ctx) => {
  if ((value.costMicrousd === null) !== (value.pricingStatus === 'pricing_unknown')) ctx.addIssue({ code: 'custom', message: 'Unknown cost requires pricing_unknown' })
  if ((value.provider === 'deterministic' && value.costMicrousd !== 0) ||
      (value.provider === 'anthropic' && (!value.model || !value.promptVersion || value.cacheReadTokens === undefined || value.cacheWriteTokens === undefined))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid provider usage metadata' })
  }
})
export const TaskSnapshotSchema = z.object({
  tenant_id: z.string().uuid(), task_id: z.string().uuid(), principal: z.string(),
  state: z.enum(['awaiting_approval', 'ready', 'running', 'result_ready', 'failed', 'canceled']),
  revision: positive, plan_version: positive, fence: z.number().int().nonnegative(),
  lease_until: z.string().nullable(), worker_id: z.string().nullable(),
  plan: TaskPlanSchema, plan_digest: z.string().regex(/^[a-f0-9]{64}$/),
  attempt_id: z.string().uuid().nullable(),
  approvals: z.array(z.object({ approvalId: z.string().uuid(), planVersion: positive,
    planDigest: z.string().regex(/^[a-f0-9]{64}$/), approver: z.string(), expiresAt: z.string(), revokedAt: z.string().nullable() }).strict()),
  events: z.array(z.object({ revision: positive, kind: z.enum(['create','revise','approve','revoke','cancel','claim','heartbeat','result','fail']),
    planVersion: positive, fence: z.number().int().nonnegative(), createdAt: z.string() }).strict()),
  result: PreparationResultSchema.nullable(),
}).strict()
export type TaskSnapshot = z.infer<typeof TaskSnapshotSchema>
