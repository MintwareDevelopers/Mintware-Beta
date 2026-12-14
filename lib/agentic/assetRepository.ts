import { canonicalJson } from './canonical'
import { DecisionSchema } from './facts/review'
import { z } from 'zod'
import { PreparationResultSchema, TaskScopeSchema } from './tasks'
import { sha256 } from './sources'
import { authenticateAssetActor } from './access'
import { AssetVersionSchema, type AssetVersion } from './domain'

const CompletionSchema = z.object({
  scope: TaskScopeSchema, lease: z.object({ workerId: z.string().uuid(), attemptId: z.string().uuid(), fence: z.number().int().positive() }).strict(),
  result: PreparationResultSchema,
}).strict()
const ScopeSchema = z.object({
  tenantId: z.string().uuid(), assetId: z.string().trim().min(1).max(200),
  version: z.number().int().positive().max(2147483647),
}).strict()
type Scope = z.infer<typeof ScopeSchema>
type Credentials = { accessToken: string; wallet: string }

/** Server-only, explicit-credential repository. No caller-supplied actor, status promotion or generic RPC access. */
export function createAssetRepository() {
  async function request(operation: 'read' | 'create' | 'review' | 'publish', credentials: Credentials, scope: Scope, payload?: AssetVersion, completion?: z.infer<typeof CompletionSchema>) {
    if (typeof window !== 'undefined') throw new Error('Asset repository is server-only')
    const parsed = ScopeSchema.parse(scope)
    const actor = await authenticateAssetActor(credentials.accessToken, credentials.wallet)
    const { getServiceClient } = await import('@/lib/web2/supabase')
    const { data, error } = completion
      ? await getServiceClient().rpc('agentic_dossier_complete', { p_tenant: parsed.tenantId, p_task: completion.scope.taskId, p_actor: actor, p_payload: payload,
        p_request: { operation: 'result', ...completion.lease, result: completion.result } })
      : await getServiceClient().rpc('agentic_asset_access', {
      p_operation: operation, p_tenant: parsed.tenantId, p_asset: parsed.assetId,
      p_version: parsed.version, p_actor: actor, p_payload: payload ?? null,
    })
    if (error) throw new Error('Asset operation failed') // never expose SQL/private document errors
    if (data === null) return null
    const asset = AssetVersionSchema.parse(data)
    if (asset.tenantId !== parsed.tenantId || asset.assetId !== parsed.assetId || asset.version !== parsed.version) {
      throw new Error('Asset scope mismatch')
    }
    if (operation === 'read' && asset.typedFacts) {
      const result = await getServiceClient().rpc('agentic_fact_access', { p_operation: 'read', p_tenant: parsed.tenantId, p_asset: parsed.assetId, p_version: parsed.version, p_actor: actor })
      if (result.error) throw Error('Fact decisions unavailable')
      asset.factDecisions = DecisionSchema.array().parse(result.data?.decisions)
    }
    return asset
  }
  return {
    read: (credentials: Credentials, scope: Scope) => request('read', credentials, scope),
    createDraft: (credentials: Credentials, input: unknown, taskCompletion?: unknown) => {
      const asset = AssetVersionSchema.parse(input)
      if (asset.factDecisions !== undefined || asset.status !== 'draft' || asset.review || asset.evidence.some(item => item.review)) {
        throw new Error('New versions must be unreviewed drafts')
      }
      const completion = taskCompletion === undefined ? undefined : CompletionSchema.parse(taskCompletion)
      if (completion && (completion.scope.tenantId !== asset.tenantId || completion.result.artifactDigest !== sha256(canonicalJson(asset)).slice(2))) throw new Error('Artifact scope mismatch')
      return request('create', credentials, { tenantId: asset.tenantId, assetId: asset.assetId, version: asset.version }, asset, completion)
    },
    review: (credentials: Credentials, scope: Scope) => request('review', credentials, scope),
    publish: (credentials: Credentials, scope: Scope) => request('publish', credentials, scope),
  }
}
