import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTaskRepository } from './taskRepository'
import { createPreparationWorker } from './attempts'
import { TaskPlanSchema, PreparationResultSchema } from './tasks'

const mocks=vi.hoisted(()=>({ session:vi.fn(), rpc:vi.fn() }))
vi.mock('@/lib/auth/session',()=>({ verifyPrivySession:mocks.session }))
vi.mock('@/lib/web2/supabase',()=>({ getServiceClient:()=>({ rpc:mocks.rpc }) }))
const wallet=`0x${'a'.repeat(40)}`
const credentials={ accessToken:'fixture-token',wallet }
const scope={ tenantId:'00000000-0000-4000-8000-000000000001', taskId:'00000000-0000-4000-8000-000000000002' }
const workerId='00000000-0000-4000-8000-000000000003'
const plan={ action:'prepare_issuer_package',assetId:'gold',assetVersion:1,chainId:84532,inputDigest:'a'.repeat(64),templateVersion:'fixture-v1',policyVersion:'preparation-v1',expiresAt:'2099-01-01T00:00:00Z',executable:false }
const snapshot={ tenant_id:scope.tenantId,task_id:scope.taskId,principal:wallet,state:'awaiting_approval',revision:1,plan_version:1,fence:0,lease_until:null,worker_id:null,plan,plan_digest:'b'.repeat(64),attempt_id:null,approvals:[],events:[],result:null }
const repo=createTaskRepository()
beforeEach(()=>{
  vi.resetAllMocks()
  mocks.session.mockResolvedValue({ walletAddresses:[wallet] })
  mocks.rpc.mockResolvedValue({ data:snapshot,error:null })
})
describe('task schemas and server boundaries',()=>{
  it('authenticates and binds tenant/task/actor on creation',async()=>{
    await repo.mutate(credentials,scope,{ operation:'create',expectedRevision:0,plan })
    expect(mocks.rpc).toHaveBeenCalledWith('agentic_task_user',expect.objectContaining({ p_tenant:scope.tenantId,p_task:scope.taskId,p_actor:wallet }))
  })
  it('reauthenticates reads and writes',async()=>{
    await repo.read(credentials,scope)
    mocks.session.mockResolvedValue(null)
    await expect(repo.mutate(credentials,scope,{ operation:'cancel',expectedRevision:1 })).rejects.toThrow('Asset access denied')
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })
  it.each(['tenant_id','task_id'])('rejects a mismatched returned %s',async key=>{
    mocks.rpc.mockResolvedValue({ data:{ ...snapshot,[key]:workerId },error:null })
    await expect(repo.read(credentials,scope)).rejects.toThrow('Task scope mismatch')
  })
  it('does not expose database details',async()=>{
    mocks.rpc.mockResolvedValue({ data:null,error:{ message:'private document URL' } })
    await expect(repo.read(credentials,scope)).rejects.toThrow(/^Task operation failed$/)
  })
  it.each([{ action:'execute_swap' },{ executable:true },{ recipient:wallet },{ amountAtomic:'1' },{ inputDigest:'no-hash' },{ policyVersion:'model-policy' }])('rejects financial/unsupported plan fields %j',bad=>{
    expect(()=>TaskPlanSchema.parse({ ...plan,...bad })).toThrow()
  })
  it('rejects client-supplied principal or approver',()=>{
    expect(()=>repo.mutate(credentials,scope,{ operation:'create',expectedRevision:0,plan,principal:wallet })).toThrow()
    expect(()=>repo.mutate(credentials,scope,{ operation:'approve',expectedRevision:1,planDigest:'b'.repeat(64),expiresAt:plan.expiresAt,approver:wallet })).toThrow()
  })
  it('exposes no user-callable worker operation',()=>{
    expect(()=>repo.mutate(credentials,scope,{ operation:'claim',expectedRevision:1,workerId })).toThrow()
  })
  it('rejects arbitrary trace data and paid providers',()=>{
    const result={ artifactDigest:'a'.repeat(64),inputTokens:0,outputTokens:0,costMicrousd:0,provider:'deterministic',implementationVersion:'fixture-v1' }
    expect(PreparationResultSchema.parse(result)).toEqual(result)
    for(const extra of [{ prompt:'secret' },{ costMicrousd:1 },{ provider:'unconfigured' },{ inputTokens:-1 }]) expect(()=>PreparationResultSchema.parse({ ...result,...extra })).toThrow()
  })
  it('binds worker claims to scope and validates returned scope',async()=>{
    await createPreparationWorker().claim(scope,workerId)
    expect(mocks.rpc).toHaveBeenCalledWith('agentic_task_worker',{ p_tenant:scope.tenantId,p_task:scope.taskId,p_request:{ operation:'claim',workerId } })
    mocks.rpc.mockResolvedValue({ data:{ ...snapshot,tenant_id:workerId },error:null })
    await expect(createPreparationWorker().claim(scope,workerId)).rejects.toThrow('Task scope mismatch')
  })
  it('rejects a fabricated completion state',async()=>{
    mocks.rpc.mockResolvedValue({ data:{ ...snapshot,state:'completed' },error:null })
    await expect(repo.read(credentials,scope)).rejects.toThrow()
  })
})
