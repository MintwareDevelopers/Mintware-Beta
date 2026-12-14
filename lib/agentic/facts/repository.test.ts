import {beforeEach,expect,it,vi} from 'vitest'
import fixture from '@/tests/fixtures/agentic/pilot-asset.json'
import {createFactRepository} from './repository'
import {buildQueue,contextForAsset} from './review'
import {createAssetRepository} from '../assetRepository'
import {AssetVersionSchema} from '../domain'
import {sha256} from '../sources'
const mock=vi.hoisted(()=>({auth:vi.fn(),rpc:vi.fn(),impact:vi.fn()}))
vi.mock('../monitor/repository',()=>({readImpact:mock.impact}))
vi.mock('../access',()=>({authenticateAssetActor:mock.auth}))
vi.mock('@/lib/web2/supabase',()=>({getServiceClient:()=>({rpc:mock.rpc})}))
const source={sourceId:'doc',contentHash:sha256('text'),url:'https://example.test/doc',fetchedAt:'2026-12-11T00:00:00Z',sections:[{page:1,text:'Example Trust is the issuer of this token.'}]}
const asset=AssetVersionSchema.parse({...fixture,tenantId:'00000000-0000-4000-8000-000000000001',status:'draft',review:null,evidence:fixture.evidence.map(e=>({...e,review:null})).concat([{evidenceId:'doc',sourceId:'doc',contentHash:source.contentHash,locator:source.url,observedAt:source.fetchedAt,expiresAt:'2027-01-01T00:00:00Z',visibility:'public',review:null}]),typedFacts:{sources:[source],facts:[{factId:'test',field:'issuer',type:'party',status:'stated',value:{role:'custodian',name:'Example Trust'},citations:[{sourceId:'doc',page:1,quote:source.sections[0].text}]}]}})
const scope={tenantId:asset.tenantId,assetId:asset.assetId,version:asset.version},credentials={accessToken:'verified-session',wallet:`0x${'a'.repeat(40)}`}
beforeEach(()=>{vi.resetAllMocks();mock.impact.mockResolvedValue([]);mock.auth.mockResolvedValue(credentials.wallet);mock.rpc.mockResolvedValue({data:{asset,decisions:[]},error:null})})
it('reauthenticates every read and refuses database denial for issuer membership alone',async()=>{
 await createFactRepository().queue(credentials,scope)
 expect(mock.auth).toHaveBeenCalledWith(credentials.accessToken,credentials.wallet)
 expect(mock.rpc).toHaveBeenCalledWith('agentic_fact_access',expect.objectContaining({p_actor:credentials.wallet,p_tenant:scope.tenantId,p_operation:'queue'}))
 mock.rpc.mockResolvedValueOnce({error:{message:'issuer only'},data:null})
 await expect(createFactRepository().queue(credentials,scope)).rejects.toThrow('Review access denied')
 mock.auth.mockRejectedValueOnce(Error('unlinked'))
 await expect(createFactRepository().queue(credentials,scope)).rejects.toThrow('unlinked')
})
it('derives reason, checked value and expected snapshot server-side and never writes malformed inputs',async()=>{
 const fingerprint=buildQueue(asset.typedFacts!,contextForAsset(asset)).find(i=>i.runA.length)!.fingerprint
 await createFactRepository().decide(credentials,scope,{fingerprint,decision:'approve'})
 expect(mock.rpc).toHaveBeenLastCalledWith('agentic_fact_access',expect.objectContaining({p_operation:'decide',p_expected:{bundle:asset.typedFacts,decisions:[]},p_payload:expect.objectContaining({reasonCode:'enum_cue_missing:role',value:expect.objectContaining({factId:'test'})})}))
 mock.rpc.mockClear()
 await expect(createFactRepository().decide(credentials,scope,{fingerprint,decision:'approve',reasonCode:'automatic'})).rejects.toThrow()
 expect(mock.rpc).toHaveBeenCalledTimes(1)
})
it('rejects scope mismatch and stale-write races',async()=>{
 mock.rpc.mockResolvedValueOnce({data:{asset:{...asset,assetId:'other'},decisions:[]}})
 await expect(createFactRepository().queue(credentials,scope)).rejects.toThrow('Review scope mismatch')
 mock.rpc.mockResolvedValueOnce({data:{asset,decisions:[]}}).mockResolvedValueOnce({data:null,error:{message:'Stale review'}})
 const fingerprint=buildQueue(asset.typedFacts!,contextForAsset(asset)).find(i=>i.runA.length)!.fingerprint
 await expect(createFactRepository().decide(credentials,scope,{fingerprint,decision:'approve'})).rejects.toThrow('Review access denied')
})
it('asset reads project decisions from the guarded RPC; creation cannot supply approvals',async()=>{
 mock.rpc.mockResolvedValueOnce({data:asset,error:null}).mockResolvedValueOnce({data:{decisions:[]},error:null})
 expect((await createAssetRepository().read(credentials,scope))?.factDecisions).toEqual([])
 expect(mock.rpc).toHaveBeenLastCalledWith('agentic_fact_access',expect.objectContaining({p_operation:'read',p_actor:credentials.wallet}))
 expect(()=>createAssetRepository().createDraft(credentials,{...asset,factDecisions:[]})).toThrow('New versions must be unreviewed drafts')
})
it('checks the current decision history before issuing a write',async()=>{
 const {validateDecision}=await import('./review')
 const fingerprint=buildQueue(asset.typedFacts!,contextForAsset(asset)).find(i=>i.runA.length)!.fingerprint
 const d={...scope,...validateDecision(asset.typedFacts!,contextForAsset(asset),{fingerprint,decision:'approve'}),reviewer:credentials.wallet,createdAt:'2026-12-11T13:00:00Z',timeToDecisionMs:1}
 mock.rpc.mockResolvedValueOnce({data:{asset,decisions:[d]},error:null})
 await expect(createFactRepository().decide(credentials,scope,{fingerprint,decision:'approve'})).rejects.toThrow('fact_group_already_approved')
 expect(mock.rpc).toHaveBeenCalledTimes(1)
})

it('document findings withhold prior approvals and block new decisions on stale source versions',async()=>{
 const {validateDecision}=await import('./review')
 const fingerprint=buildQueue(asset.typedFacts!,contextForAsset(asset)).find(i=>i.runA.length)!.fingerprint
 const decision={...scope,...validateDecision(asset.typedFacts!,contextForAsset(asset),{fingerprint,decision:'approve'}),reviewer:credentials.wallet,createdAt:'2026-12-11T13:00:00Z',timeToDecisionMs:1}
 mock.rpc.mockResolvedValue({data:{asset,decisions:[decision]},error:null})
 expect((await createFactRepository().queue(credentials,scope)).verified).toHaveLength(1)
 mock.impact.mockResolvedValue([{kind:'documents'}])
 const stale=await createFactRepository().queue(credentials,scope)
 expect(stale.documentsStale).toBe(true);expect(stale.verified).toEqual([])
 expect(stale.history).toEqual([decision])
 mock.rpc.mockClear()
 await expect(createFactRepository().decide(credentials,scope,{fingerprint,decision:'approve'})).rejects.toThrow('Documents changed')
 expect(mock.rpc).toHaveBeenCalledTimes(1)
})
it('console capabilities exactly pass the existing validator and vanish with stale documents', async () => {
 const repo=createFactRepository()
 const queue=await repo.queue(credentials,scope)
 const {validateDecision}=await import('./review')
 expect(Object.values(queue.simpleActions ?? {}).flat()).toContain('approve')
 for(const [fingerprint,actions] of Object.entries(queue.simpleActions ?? {})) for(const decision of actions) {
  expect(()=>validateDecision(asset.typedFacts!,contextForAsset(asset),{fingerprint,decision,reason:decision==='reject'?'Unsupported':''})).not.toThrow()
 }
 mock.impact.mockResolvedValue([{kind:'documents'}])
 expect((await repo.queue(credentials,scope)).simpleActions).toEqual({})
})
