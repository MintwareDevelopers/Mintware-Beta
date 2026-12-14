import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const read=vi.fn(),decide=vi.fn()
vi.mock('@/lib/agentic/onboarding/store',()=>({OnboardingStore:class{read=read;decide=decide}}))
import { POST } from './route'
const token='t'.repeat(40),context={params:Promise.resolve({assetId:'paxg'})}
function request(body:unknown,headers:Record<string,string>={}) {return new Request('http://127.0.0.1:3000/api/agentic/onboarding/paxg',{method:'POST',headers:{host:'127.0.0.1:3000',origin:'http://127.0.0.1:3000',authorization:`Bearer ${token}`,...headers},body:JSON.stringify(body)})}
beforeEach(()=>{vi.stubEnv('AGENTIC_ONBOARDING_ENABLED','true');vi.stubEnv('AGENTIC_ONBOARDING_TOKEN',token);vi.clearAllMocks()})
afterEach(()=>vi.unstubAllEnvs())
it('fails closed when disabled',async()=>{vi.stubEnv('AGENTIC_ONBOARDING_ENABLED','false');expect((await POST(request({action:'read'}),context)).status).toBe(404);expect(read).not.toHaveBeenCalled()})
it('requires session credentials',async()=>{expect((await POST(request({action:'read'},{authorization:'Bearer wrong'}),context)).status).toBe(401);expect(read).not.toHaveBeenCalled()})
it('rejects cross-origin requests',async()=>{expect((await POST(request({action:'approve'},{origin:'https://evil.invalid'}),context)).status).toBe(403);expect(decide).not.toHaveBeenCalled()})
it('rejects forwarded public host',async()=>{expect((await POST(request({action:'read'},{host:'public.invalid'}),context)).status).toBe(403)})
it('rejects oversized bodies',async()=>{expect((await POST(request({action:'return',reason:'x'.repeat(9000)}),context)).status).toBe(413);expect(decide).not.toHaveBeenCalled()})
it('loads current package without caching',async()=>{read.mockResolvedValue({package:{assetId:'paxg'}});const r=await POST(request({action:'read'}),context);expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('private, no-store')})
it('surfaces stale package refusal',async()=>{decide.mockRejectedValue(Error('stale_package'));const r=await POST(request({action:'approve',packageFingerprint:'0'.repeat(64)}),context);expect(r.status).toBe(409);expect(await r.json()).toEqual({error:'stale_package'})})
