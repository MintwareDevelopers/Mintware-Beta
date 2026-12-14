import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { POST } from './route'
const mock=vi.hoisted(()=>({authenticate:vi.fn(),queue:vi.fn(),decide:vi.fn()}))
vi.mock('@/lib/agentic/access',()=>({authenticateAssetActor:mock.authenticate}))
vi.mock('@/lib/agentic/facts/repository',()=>({createFactRepository:()=>mock}))
let actor=0
beforeEach(()=>{vi.stubEnv('AGENTIC_DOSSIER_ENABLED','true');vi.resetAllMocks();mock.authenticate.mockResolvedValue(`reviewer-${actor++}`);mock.queue.mockResolvedValue({queue:[]});mock.decide.mockResolvedValue({queue:[]})})
afterEach(()=>vi.unstubAllEnvs())
const ctx={params:Promise.resolve({assetId:'gold'})}
const request=(body:unknown={},headers:Record<string,string>={})=>new Request('https://mintware.test/api/agentic/review/gold',{method:'POST',headers:{origin:'https://mintware.test',authorization:'Bearer test','x-wallet-address':'wallet',...headers},body:JSON.stringify(body)})
const scope={tenantId:'00000000-0000-4000-8000-000000000001',version:2,operation:'queue'}
it('defaults off, requires session and same origin',async()=>{
 vi.stubEnv('AGENTIC_DOSSIER_ENABLED','');expect((await POST(request(scope),ctx)).status).toBe(404)
 vi.stubEnv('AGENTIC_DOSSIER_ENABLED','true');expect((await POST(request(scope,{authorization:''}),ctx)).status).toBe(401)
 expect((await POST(request(scope,{origin:'https://evil.test'}),ctx)).status).toBe(403)
 mock.authenticate.mockRejectedValueOnce(Error('private session'));expect((await POST(request(scope),ctx)).status).toBe(403);expect(mock.queue).not.toHaveBeenCalled()
})
it('scopes queue, disables caching and rejects caller identities',async()=>{
 const response=await POST(request(scope),ctx);expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('no-store')
 expect(mock.queue).toHaveBeenCalledWith({accessToken:'test',wallet:'wallet'},{tenantId:scope.tenantId,version:2,assetId:'gold'})
 expect((await POST(request({...scope,actor:'admin'}),ctx)).status).toBe(403)
})
it('limits streamed bytes and per-actor requests',async()=>{
 expect((await POST(request({x:'x'.repeat(8192)}),ctx)).status).toBe(413)
 for(let i=0;i<29;i++)expect((await POST(request(scope),ctx)).status).toBe(200)
 expect((await POST(request(scope),ctx)).status).toBe(429)
})
it('decides only typed commands and sanitizes issuer/non-reviewer denial',async()=>{
 const decision={fingerprint:`0x${'a'.repeat(64)}`,decision:'reject',reason:'Unsupported'}
 expect((await POST(request({...scope,operation:'decide',decision}),ctx)).status).toBe(200)
 expect(mock.decide).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({assetId:'gold'}),decision)
 for(const bad of [{...decision,reason:''},{...decision,reason:'a'.repeat(281)},{...decision,reviewer:'admin'}])expect((await POST(request({...scope,operation:'decide',decision:bad}),ctx)).status).toBe(403)
 for(const operation of ['queue','decide']){mock[operation as 'queue'|'decide'].mockRejectedValueOnce(Error('private SQL no reviewer grant'));const response=await POST(request({...scope,operation,...(operation==='decide'?{decision}:{})}),ctx);expect(response.status).toBe(403);expect(await response.text()).toBe('{"error":"Review access denied"}')}
})
