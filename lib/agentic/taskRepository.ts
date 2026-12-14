import { authenticateAssetActor } from './access'
import { TaskMutationSchema, TaskScopeSchema, TaskSnapshotSchema } from './tasks'

/** No request-controlled RPC names or actor identities. Reauthenticate every operation. */
export function createTaskRepository() {
  async function call(credentials: { accessToken: string; wallet: string }, scope: unknown, request: unknown) {
    if (typeof window !== 'undefined') throw new Error('Task repository is server-only')
    const parsed = TaskScopeSchema.parse(scope)
    const actor = await authenticateAssetActor(credentials.accessToken, credentials.wallet)
    const { getServiceClient } = await import('@/lib/web2/supabase')
    const { data, error } = await getServiceClient().rpc('agentic_task_user', {
      p_tenant: parsed.tenantId, p_task: parsed.taskId, p_actor: actor, p_request: request,
    })
    if (error) throw new Error('Task operation failed')
    const result = TaskSnapshotSchema.parse(data)
    if (result.tenant_id !== parsed.tenantId || result.task_id !== parsed.taskId) throw new Error('Task scope mismatch')
    return result
  }
  return {
    read: (credentials: { accessToken: string; wallet: string }, scope: unknown) => call(credentials, scope, { operation: 'read' }),
    mutate: (credentials: { accessToken: string; wallet: string }, scope: unknown, input: unknown) => call(credentials, scope, TaskMutationSchema.parse(input)),
  }
}
