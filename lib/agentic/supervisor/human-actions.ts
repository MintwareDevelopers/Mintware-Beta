import { z } from 'zod'
import type { SupervisorStore } from '../ops/journal'
import { humanActionTypes } from './weekly'

export const HumanActionSchema = z.object({
  id: z.string().min(1), entry: z.string().min(1), action: z.enum(humanActionTypes),
  at: z.number().int().nonnegative(), evidence: z.array(z.string().min(1)).min(1),
}).strict()
/** Record an already observed human step, never authorize/sign/answer on their behalf.
 * Callers supply a stable action ID so retries do not inflate counts.
 */
export async function recordHumanAction(store: SupervisorStore, input: z.infer<typeof HumanActionSchema>) {
  const action = HumanActionSchema.parse(input)
  const release = await store.lock('human-actions')
  try {
    const existing = (await store.entries()).find(e => e.kind === 'human_action' && e.id === action.id)
    if (existing) {
      if (existing.entry !== action.entry || existing.action !== action.action || existing.at !== action.at)
        throw Error('human_action_id_conflict')
      return
    }
    await store.append({kind: 'human_action', ...action})
  } finally { await release() }
}
