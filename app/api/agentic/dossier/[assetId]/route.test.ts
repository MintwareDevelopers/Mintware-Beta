import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { POST } from './route'
const mock=vi.hoisted(()=>({ authenticate:vi.fn(),read:vi.fn(),review:vi.fn(),publish:vi.fn() }))
vi.mock('@/lib/agentic/access',()=>({ authenticateAssetActor:mock.authenticate }))
vi.mock('@/lib/agentic/assetRepository',()=>({ createAssetRepository:()=>mock }))
beforeEach(()=>{vi.stubEnv('AGENTIC_DOSSIER_ENABLED','true');vi.resetAllMocks();mock.authenticate.mockResolvedValue('reviewer');mock.read.mockResolvedValue({ assetId:'gold' })})
afterEach(()=>vi.unstubAllEnvs())
const ctx={ params:Promise.resolve({ assetId:'gold' }) }
const request=(body:unknown={},headers:Record<string,string>={})=>new Request('https://mintware.test/api/agentic/dossier/gold',{ method:'POST',headers:{ origin:'https://mintware.test',authorization:'Bearer test','x-wallet-address':'wallet',...headers },body:JSON.stringify(body) })
const scope={ tenantId:'00000000-0000-4000-8000-000000000001',version:2,operation:'read' }
it('defaults to disabled',async()=>{vi.stubEnv('AGENTIC_DOSSIER_ENABLED','');expect((await POST(request(scope),ctx)).status).toBe(404);expect(mock.read).not.toHaveBeenCalled()})
it('requires auth and matching origin',async()=>{expect((await POST(request(scope,{ authorization:'' }),ctx)).status).toBe(401);expect((await POST(request(scope,{ origin:'https://other.test' }),ctx)).status).toBe(403)})
it('reauthenticates and passes exact scope to repository',async()=>{const r=await POST(request(scope),ctx);expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toContain('no-store');expect(mock.read).toHaveBeenCalledWith({ accessToken:'test',wallet:'wallet' },{ tenantId:scope.tenantId,assetId:'gold',version:2 })})
it('denies unauthenticated and oversized requests',async()=>{mock.authenticate.mockRejectedValueOnce(Error('denied'));expect((await POST(request(scope),ctx)).status).toBe(403);expect((await POST(request({ text:'x'.repeat(3000) }),ctx)).status).toBe(413)})
it('does not permit draft creation or arbitrary extra properties',async()=>{expect((await POST(request({ ...scope,operation:'create' }),ctx)).status).toBe(403);expect((await POST(request({ ...scope,actor:'admin' }),ctx)).status).toBe(403)})
it('calls review/publish through scoped repository and sanitizes errors',async()=>{mock.review.mockRejectedValue(Error('private SQL'));const r=await POST(request({ ...scope,operation:'review' }),ctx);expect(await r.text()).not.toContain('private SQL');mock.publish.mockResolvedValue({status:'published'});expect((await POST(request({ ...scope,operation:'publish' }),ctx)).status).toBe(200)})
