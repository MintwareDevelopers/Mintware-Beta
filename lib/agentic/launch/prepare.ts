import { createTaskRepository } from '../taskRepository'
import { createAssetRepository } from '../assetRepository'
import { LaunchProposalSchema } from './types'
import { readLaunchFacts } from './facts'
import { validateLaunch } from './validate'
import { dossierDigest, storeLaunchArtifact } from './artifact'
/** Trusted operator entry point for a human-filled or fixture-proposed package. No public intake. */
export async function prepareLaunchTask(args:{credentials:{accessToken:string;wallet:string};tenantId:string;taskId:string;assetId:string;assetVersion:number;expiresAt:string;proposal:unknown;issuerWallet?:string}) {
  const assets=createAssetRepository()
  const asset=await assets.read(args.credentials,{tenantId:args.tenantId,assetId:args.assetId,version:args.assetVersion})
  if(!asset)throw Error('dossier_unavailable')
  const proposal=LaunchProposalSchema.parse(args.proposal)
  const validation=validateLaunch(proposal.package,asset,await readLaunchFacts(proposal.package.chainId,proposal.package,{issuerWallet:args.issuerWallet}))
  if(!validation.ok)return {validation,task:null}
  const inputDigest=await storeLaunchArtifact({tenantId:args.tenantId,assetId:args.assetId,assetVersion:args.assetVersion,dossierDigest:dossierDigest(asset),proposal,...(proposal.package.engineKind==='opening'&&args.issuerWallet?{issuerWallet:args.issuerWallet}:{})})
  const task=await createTaskRepository().mutate(args.credentials,{tenantId:args.tenantId,taskId:args.taskId},{operation:'create',expectedRevision:0,plan:{action:'prepare_issuer_package',assetId:args.assetId,assetVersion:args.assetVersion,chainId:proposal.package.chainId,inputDigest,templateVersion:'launch-v1',policyVersion:'preparation-v1',expiresAt:args.expiresAt,executable:false}})
  return {validation,task}
}
