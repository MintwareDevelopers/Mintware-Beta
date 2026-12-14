import { z } from 'zod'
import { PreparationResultSchema, TaskScopeSchema, TaskSnapshotSchema } from './tasks'
export { PreparationResultSchema } from './tasks'

const LeaseSchema = z.object({
  workerId: z.string().uuid(), fence: z.number().int().positive().max(2147483647), attemptId: z.string().uuid(),
}).strict()
/** Trusted internal worker only. Never expose this object as a user/model tool. No scheduler is enabled. */
export function createPreparationWorker() {
  async function call(scope: unknown, request: unknown) {
    if (typeof window !== 'undefined') throw new Error('Task worker is server-only')
    const parsed = TaskScopeSchema.parse(scope)
    const { getServiceClient } = await import('@/lib/web2/supabase')
    const { data, error } = await getServiceClient().rpc('agentic_task_worker', {
      p_tenant: parsed.tenantId, p_task: parsed.taskId, p_request: request,
    })
    if (error) throw new Error('Task worker operation failed')
    const result = TaskSnapshotSchema.parse(data)
    if (result.tenant_id !== parsed.tenantId || result.task_id !== parsed.taskId) throw new Error('Task scope mismatch')
    return result
  }
  return {
    inspect: (scope: unknown, workerId: string) => call(scope, { operation: 'inspect', workerId: z.string().uuid().parse(workerId) }),
    claim: (scope: unknown, workerId: string) => call(scope, { operation: 'claim', workerId: z.string().uuid().parse(workerId) }),
    heartbeat: (scope: unknown, lease: unknown) => call(scope, { operation: 'heartbeat', ...LeaseSchema.parse(lease) }),
    recordResult: (scope: unknown, lease: unknown, result: unknown) => call(scope, { operation: 'result', ...LeaseSchema.parse(lease), result: PreparationResultSchema.parse(result) }),
    fail: (scope: unknown, lease: unknown) => call(scope, { operation: 'fail', ...LeaseSchema.parse(lease) }),
  }
}
