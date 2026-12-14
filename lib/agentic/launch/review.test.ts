import {beforeEach,afterEach,it,expect,vi} from 'vitest'
import {reviewLaunch} from './review'
import {dossierDigest,digest} from './artifact'
import {launchPackage,dossier,facts,now,rationale} from '../../../evals/agentic/launch/fixtures'
import type {TaskSnapshot} from '../tasks'
vi.mock('../taskRepository',()=>({createTaskRepository:vi.fn()}))
vi.mock('../assetRepository',()=>({createAssetRepository:vi.fn()}))
const scope={tenantId:dossier.tenantId,taskId:'00000000-0000-4000-8000-000000000002'}
const credentials={accessToken:'test',wallet:'reviewer'}
const artifact={tenantId:dossier.tenantId,assetId:dossier.assetId,assetVersion:1,dossierDigest:dossierDigest(dossier),proposal:{package:launchPackage,rationale}}
const task:TaskSnapshot={tenant_id:scope.tenantId,task_id:scope.taskId,principal:'issuer',state:'awaiting_approval',revision:1,plan_version:1,fence:0,lease_until:null,worker_id:null,attempt_id:null,approvals:[],events:[],result:null,plan_digest:'a'.repeat(64),plan:{action:'prepare_issuer_package',assetId:dossier.assetId,assetVersion:1,chainId:8453,inputDigest:digest(artifact),templateVersion:'launch-v1',policyVersion:'preparation-v1',expiresAt:'2026-12-10T15:00:00Z',executable:false}}
const deps=()=>({tasks:{read:vi.fn().mockResolvedValue(structuredClone(task)),mutate:vi.fn().mockResolvedValue(task)},assets:{read:vi.fn().mockResolvedValue(structuredClone(dossier)),createDraft:vi.fn(),review:vi.fn(),publish:vi.fn()},artifact:vi.fn().mockResolvedValue(structuredClone(artifact)),facts:vi.fn().mockResolvedValue(structuredClone(facts))})
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now*1000)})
afterEach(()=>vi.useRealTimers())
it('reads exact scoped published dossier and refreshes facts before approval',async()=>{
 const d=deps();const result=await reviewLaunch(credentials,scope,{expectedRevision:1,planDigest:task.plan_digest},d)
 expect(result.validation.ok).toBe(true);expect(d.facts).toHaveBeenCalledWith(8453,launchPackage)
 expect(d.tasks.mutate).toHaveBeenCalledWith(credentials,scope,{operation:'approve',expectedRevision:1,planDigest:task.plan_digest,expiresAt:task.plan.expiresAt})
})
it('propagates authorization denial without reading private artifact',async()=>{const d=deps();d.tasks.read.mockRejectedValue(Error('denied'));await expect(reviewLaunch(credentials,scope,undefined,d)).rejects.toThrow('denied');expect(d.artifact).not.toHaveBeenCalled()})
it('denies swapped dossier and cross-tenant artifact',async()=>{
 for(const change of [{tenantId:'other'},{dossierDigest:'0'.repeat(64)},{assetVersion:2}]){const d=deps();d.artifact.mockResolvedValue({...artifact,...change});await expect(reviewLaunch(credentials,scope,undefined,d)).rejects.toThrow('launch_binding_mismatch');expect(d.tasks.mutate).not.toHaveBeenCalled()}
})
it('denies stale prices and revised or substituted plans',async()=>{
 for(const variant of ['stale','revision','digest']){const d=deps();if(variant==='stale'){const f=structuredClone(facts);f.feeds[0].updatedAt=now-90001;d.facts.mockResolvedValue(f)}
 await expect(reviewLaunch(credentials,scope,{expectedRevision:variant==='revision'?2:1,planDigest:variant==='digest'?'b'.repeat(64):task.plan_digest},d)).rejects.toThrow('launch_approval_invalid');expect(d.tasks.mutate).not.toHaveBeenCalled()}
})
it('different rationale changes the bound input digest',()=>{expect(digest({...artifact,proposal:{...artifact.proposal,rationale:'changed'}})).not.toBe(task.plan.inputDigest)})

it('approves owned packages through the same digest-bound task and revalidates report evidence',async()=>{
 const {landPackage,landDossier,landFacts,landRationale}=await import('../../../evals/agentic/launch/land-note')
 const d=deps();const ownedArtifact={...artifact,assetId:landDossier.assetId,dossierDigest:dossierDigest(landDossier),proposal:{package:landPackage,rationale:landRationale}}
 const ownedTask={...task,plan:{...task.plan,assetId:landDossier.assetId,chainId:landPackage.chainId,inputDigest:digest(ownedArtifact)}}
 d.tasks.read.mockResolvedValue(ownedTask);d.assets.read.mockResolvedValue(landDossier)
 // Mocks accept both discriminated package variants at runtime.
 d.artifact.mockImplementation(async()=>ownedArtifact as unknown as typeof artifact);d.facts.mockResolvedValue(landFacts)
 const r=await reviewLaunch(credentials,scope,{expectedRevision:1,planDigest:task.plan_digest},d)
 expect(r.validation.ok).toBe(true);expect(d.facts).toHaveBeenCalledWith(84532,landPackage)
 const bad=structuredClone(ownedArtifact);bad.proposal.package.initialAppraisal.reportHash=`0x${'2'.repeat(64)}`
 d.artifact.mockImplementation(async()=>bad as unknown as typeof artifact);d.tasks.mutate.mockClear()
 await expect(reviewLaunch(credentials,scope,{expectedRevision:1,planDigest:task.plan_digest},d)).rejects.toThrow('launch_approval_invalid')
 expect(d.tasks.mutate).not.toHaveBeenCalled()
})
