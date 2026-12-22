import { createTaskRepository } from '../taskRepository'
import { createAssetRepository } from '../assetRepository'
import { readLaunchArtifact, dossierDigest } from './artifact'
import { readLaunchFacts } from './facts'
import { validateLaunch } from './validate'
/** Repository calls authenticate and enforce tenant/reviewer separation. No model or signer on this path. */
export async function reviewLaunch(credentials:{accessToken:string;wallet:string}, scope:{tenantId:string;taskId:string},
  approval?:{expectedRevision:number;planDigest:string},
  deps={tasks:createTaskRepository(),assets:createAssetRepository(),artifact:readLaunchArtifact,facts:readLaunchFacts}) {
  const task=await deps.tasks.read(credentials,scope)
  if(task.plan.action!=='prepare_issuer_package'||task.plan.templateVersion!=='launch-v1')throw Error('not_launch_task')
  const artifact=await deps.artifact(task.plan.inputDigest)
  const asset=await deps.assets.read(credentials,{tenantId:scope.tenantId,assetId:task.plan.assetId,version:task.plan.assetVersion})
  if(!asset || artifact.tenantId!==scope.tenantId || artifact.assetId!==task.plan.assetId || artifact.assetVersion!==task.plan.assetVersion || artifact.dossierDigest!==dossierDigest(asset) || artifact.proposal.package.chainId!==task.plan.chainId)throw Error('launch_binding_mismatch')
  const pkg=artifact.proposal.package
  const facts=pkg.engineKind==='opening'?await deps.facts(task.plan.chainId,pkg,{issuerWallet:artifact.issuerWallet??null}):await deps.facts(task.plan.chainId,pkg)
  const validation=validateLaunch(pkg,asset,facts)
  if(approval){
    if(!validation.ok || task.revision!==approval.expectedRevision || task.plan_digest!==approval.planDigest)throw Error('launch_approval_invalid')
    const updated=await deps.tasks.mutate(credentials,scope,{operation:'approve',...approval,expiresAt:task.plan.expiresAt})
    return {task:updated,artifact,validation}
  }
  return {task,artifact,validation}
}
