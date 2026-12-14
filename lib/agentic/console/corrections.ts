import { z } from 'zod/v4'
import { OpsStore, digest } from '../ops/store'
import { localActor } from '../local-review/session'

export const CandidateSchema = z.object({
  kind: z.literal('eval_candidate'), id: z.string().regex(/^[a-f0-9]{64}$/),
  suite: z.enum(['facts', 'onboarding']), agent: z.enum(['intake', 'wrap']),
  reviewer: z.string(), createdAt: z.string().datetime({ offset: true }),
  input: z.unknown(), agentOutput: z.unknown(), correction: z.unknown(),
}).strict()
export type Candidate = z.infer<typeof CandidateSchema>
export const correctionStore = () => new OpsStore('tmp/agentic-console-corrections')
/** Internal seam only, after existing authentication and scoped decision persistence.
 * These are the two server-derived human identities in the local console, never request fields.
 * No route or MCP tool accepts candidates or a caller-supplied reviewer identity. */
export async function recordCorrection(
  reviewer: string, value: Omit<Candidate, 'kind' | 'id' | 'reviewer'>,
  store = correctionStore(),
) {
  if (![localActor, 'local-session-reviewer'].includes(reviewer)) throw Error('human_reviewer_required')
  const body = { ...value, reviewer }
  const candidate = CandidateSchema.parse({ ...body, kind: 'eval_candidate', id: digest(body) })
  if ((await store.entries()).some(e => e.id === candidate.id)) return candidate
  const unlock = await store.lock('candidates')
  try {
    if (!(await store.entries()).some(e => e.id === candidate.id)) await store.append(candidate)
  } finally { await unlock() }
  return candidate
}
export async function readCandidates(store = correctionStore()) {
  return CandidateSchema.array().parse(await store.entries())
}
