import { z } from 'zod'
import operations from '../../config/agentic/operations.json'

const audiences = ['operations', 'issuer', 'org_admin', 'engineer', 'owner_signer'] as const
const types = ['ask', 'escalation', 'prepared', 'notice'] as const
const runSchema = z.object({
  id: z.string().uuid(),
  runs: z.array(z.object({ entry: z.string(), status: z.enum(['ok', 'not_due', 'locked', 'progress', 'error']) })),
})
const reportSchema = z.object({
  inbox: z.array(z.object({
    scope: z.string(), audience: z.enum(audiences), type: z.enum(types),
    state: z.enum(['open', 'acknowledged', 'cleared', 'expired']),
  })),
})

/** Construct public output from allowlisted fields; never serialize report objects or errors. */
export function runnerSummary(run: unknown, report: unknown): string {
  const { id, runs } = runSchema.parse(run)
  const open = reportSchema.parse(report).inbox.filter(item => item.state === 'open')
  const byAudience = Object.fromEntries(audiences.map(a => [a, open.filter(i => i.audience === a).length]))
  const byType = Object.fromEntries(types.map(t => [t, open.filter(i => i.type === t).length]))
  const entries = Object.fromEntries(operations.map(({ id: entry }) => {
    const items = open.filter(i => i.scope === entry)
    const attempts = runs.filter(r => r.entry === entry)
    const status = items.some(i => i.type === 'escalation') || attempts.some(r => r.status === 'error')
      ? 'escalation'
      : items.length || !attempts.length || attempts.some(r => ['locked', 'progress'].includes(r.status))
        ? 'notice' : 'ok'
    return [entry, status]
  }))
  return JSON.stringify({ runId: id, open: { byAudience, byType }, entries })
}
