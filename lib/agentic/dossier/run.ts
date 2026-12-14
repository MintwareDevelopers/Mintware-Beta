import { canonicalJson } from '../canonical'
import { createAssetRepository } from '../assetRepository'
import { createPreparationWorker } from '../attempts'
import { authenticateAssetActor } from '../access'
import { TaskPlanSchema } from '../tasks'
import { AssetVersionSchema, type AssetVersion } from '../domain'
import type { DossierProvider } from '../modelGateway'
import { sha256, SourceSchema, type Source } from '../sources'
import type { OnchainEvidence } from '../onchain'
import { PROMPT_VERSION } from '../prompts/dossier'
import { verify } from './verify'
import { draftArtifactDigest, mapDraft } from './map'
export type DossierInput = { sources: Source[]; onchain: OnchainEvidence; instrument: AssetVersion['instrument']; expiresAt: string }
/** Digest binds complete snapshots (including extracted text), token observation, classification and expiry. */
export const dossierInputDigest = (input: DossierInput) => sha256(canonicalJson(input)).slice(2)
/** Internal operator worker. No scheduler or public model endpoint. Dependencies are trusted test seams. */
export async function runDossier(args: { scope: { tenantId: string; taskId: string }; workerId: string;
  credentials: { accessToken: string; wallet: string }; input: DossierInput; provider: DossierProvider },
  dependencies = { worker: createPreparationWorker(), assets: createAssetRepository(), authenticate: authenticateAssetActor }) {
  const { worker, assets } = dependencies
  const actor = await dependencies.authenticate(args.credentials.accessToken, args.credentials.wallet)
  const initial = await worker.inspect(args.scope,args.workerId)
  const plan = TaskPlanSchema.parse(initial.plan)
  if (initial.principal !== actor || plan.templateVersion !== PROMPT_VERSION || plan.action !== 'prepare_issuer_package' || plan.chainId !== args.input.onchain.chainId
    || plan.inputDigest !== dossierInputDigest(args.input)) throw new Error('dossier_scope_mismatch')
  args.input.sources.forEach(s => SourceSchema.parse(s))
  const scope = { tenantId: args.scope.tenantId, assetId: plan.assetId, version: plan.assetVersion }
  const previous = await assets.read(args.credentials,scope)
  if (!previous || previous.token.address !== args.input.onchain.address.toLowerCase()) throw new Error('token_mismatch')
  if (initial.state === 'result_ready') {
    const recovered = await assets.read(args.credentials,{ ...scope, version: plan.assetVersion+1 })
    if (!recovered || draftArtifactDigest(recovered) !== initial.result?.artifactDigest) throw new Error('artifact_recovery_failed')
    return recovered
  }
  const claimed = await worker.claim(args.scope,args.workerId)
  const lease = { workerId: args.workerId, attemptId: claimed.attempt_id!, fence: claimed.fence }
  let heartbeatFailed = false
  // Serialize heartbeats; no overlapping writes and no unhandled timer rejections.
  let pending = Promise.resolve()
  const timer = setInterval(() => { pending = pending.then(async () => {
    try { await worker.heartbeat(args.scope,lease) } catch { heartbeatFailed = true }
  }) }, 20_000)
  try {
    const model = await args.provider.extract(args.input.sources)
    clearInterval(timer); await pending
    if (heartbeatFailed) throw new Error('worker_lease_lost')
    await worker.heartbeat(args.scope,lease)
    const verified = verify(model.output,args.input.sources,args.input.onchain)
    const draft = AssetVersionSchema.parse(mapDraft({ ...args.input, ...scope, version: plan.assetVersion+1, verified }))
    const { output: _output, ...usage } = model
    return await assets.createDraft(args.credentials,draft,{ scope: args.scope, lease,
      result: { ...usage, implementationVersion: 'dossier-v1', artifactDigest: sha256(canonicalJson(draft)).slice(2) } })
  } catch (error) {
    // A stale worker cannot fail a replacement attempt. Lost successful acknowledgments recover through inspect/read.
    await worker.fail(args.scope,lease).catch(() => undefined)
    throw error
  } finally { clearInterval(timer); await pending }
}
