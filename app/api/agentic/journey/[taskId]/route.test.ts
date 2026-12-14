import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { POST } from './route'
const mock=vi.hoisted(()=>({ authenticate:vi.fn(),review:vi.fn() }))
vi.mock('@/lib/agentic/access',()=>({ authenticateAssetActor:mock.authenticate }))
vi.mock('@/lib/agentic/journey/tasks',()=>({ reviewJourney:mock.review }))
beforeEach(()=>{vi.stubEnv('AGENTIC_JOURNEY_ENABLED','true');vi.resetAllMocks();mock.authenticate.mockResolvedValue('reviewer');mock.review.mockResolvedValue({validation:{ok:true}})})
afterEach(()=>vi.unstubAllEnvs())
const ctx={ params:Promise.resolve({ taskId:'00000000-0000-4000-8000-000000000002' }) }
const request=(body:unknown={},headers:Record<string,string>={})=>new Request('https://mintware.test/api/agentic/journey/00000000-0000-4000-8000-000000000002',{ method:'POST',headers:{ origin:'https://mintware.test',authorization:'Bearer test','x-wallet-address':'wallet',...headers },body:JSON.stringify(body) })
const scope={ tenantId:'00000000-0000-4000-8000-000000000001',operation:'read' }
it('defaults to disabled',async()=>{vi.stubEnv('AGENTIC_JOURNEY_ENABLED','');expect((await POST(request(scope),ctx)).status).toBe(404);expect(mock.review).not.toHaveBeenCalled()})
it('requires auth and matching origin',async()=>{expect((await POST(request(scope,{ authorization:'' }),ctx)).status).toBe(401);expect((await POST(request(scope,{ origin:'https://other.test' }),ctx)).status).toBe(403)})
it('reauthenticates and passes exact scope to repository',async()=>{const r=await POST(request(scope),ctx);expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toContain('no-store');expect(mock.review).toHaveBeenCalledWith({ accessToken:'test',wallet:'wallet' },{ tenantId:scope.tenantId,taskId:'00000000-0000-4000-8000-000000000002' },{kind:'read'})})
it('denies unauthenticated and oversized requests',async()=>{mock.authenticate.mockRejectedValueOnce(Error('denied'));expect((await POST(request(scope),ctx)).status).toBe(403);expect((await POST(request({ text:'x'.repeat(3000) }),ctx)).status).toBe(413)})
it('does not permit draft creation or arbitrary extra properties',async()=>{expect((await POST(request({ ...scope,operation:'create' }),ctx)).status).toBe(403);expect((await POST(request({ ...scope,actor:'admin' }),ctx)).status).toBe(403)})
it('requires exact revision and digest for approval',async()=>{expect((await POST(request({...scope,operation:'approve'}),ctx)).status).toBe(400);const r=await POST(request({...scope,operation:'approve',expectedRevision:1,planDigest:'a'.repeat(64)}),ctx);expect(r.status).toBe(200)})
it('sanitizes denied approval errors',async()=>{mock.review.mockRejectedValue(Error('private SQL'));const r=await POST(request(scope),ctx);expect(r.status).toBe(403);expect(await r.text()).not.toContain('private SQL')})
