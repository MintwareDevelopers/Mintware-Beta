import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { encodeFunctionData } from 'viem'
import { renderToStaticMarkup } from 'react-dom/server'
import { PREPARED_ACTION_ABI } from '@/lib/web3/artifacts/preparedActions'
const m = vi.hoisted(() => ({ headers: new Headers(), cookie: 'token' as string | undefined, session: {} as unknown, events: [] as Record<string, unknown>[], entries: vi.fn(), append: vi.fn(), call: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => m.headers, cookies: async () => ({ get: () => m.cookie ? {value: m.cookie} : undefined }) }))
vi.mock('next/navigation', () => ({ notFound: () => { throw Error('404') }, useRouter: () => ({ refresh() {} }) }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: async () => m.session, PRIVY_TOKEN_COOKIE: 'token' }))
vi.mock('../ops/supabase-store', () => ({ SupabaseOpsStore: class { root = '/tmp/t54'; entries = m.entries; append = m.append; lock = async () => async () => {} } }))
vi.mock('@/app/app/agentic/console/review/sign-action', () => ({ SignAction: () => null }))
vi.mock('viem', async original => ({ ...await original<object>(), createPublicClient: () => ({ getChainId: async () => 84532, getBlock: async () => ({ number: 10n, timestamp: BigInt(Math.floor(Date.now() / 1000)), hash: '0x1234' }), call: m.call }) }))
import { ConsoleSignIn } from '@/app/app/agentic/console/sign-in'
import List from '@/app/app/agentic/console/review/page'
import Detail from '@/app/app/agentic/console/review/[id]/page'
import { POST as simulate } from '@/app/api/agentic/console/actions/[id]/simulate/route'
import { POST as submitted } from '@/app/api/agentic/console/actions/[id]/submitted/route'
import { POST as approve } from '@/app/api/agentic/console/actions/[id]/approve/route'
import { reviewActions } from './actions'
const from = '0x0000000000000000000000000000000000001234', to = '0x0000000000000000000000000000000000005678'
const p = () => ({ chainId: 84532, from, to, value: 0, reason: 'Update approved appraisal', expiresAt: new Date(Date.now() + 900000).toISOString(), simulation: {ok: true, block: '1'}, snapshotBlock: '1', data: encodeFunctionData({abi: PREPARED_ACTION_ABI, functionName: 'recenter', args: [1n]}) })
const context = () => ({ params: Promise.resolve({id: reviewActions(m.events)[0]?.id ?? 'a'.repeat(64)}) })
const request = (body: unknown, origin = 'https://mintware.test') => new Request('https://mintware.test/api/agentic/console/actions/action/simulate', {method: 'POST', headers: {origin}, body: JSON.stringify(body)})
const input = () => { const {chainId,to,data,value} = p(); return {account: from,chainId,to,data,value} }
beforeEach(() => {
  vi.clearAllMocks(); m.cookie = 'token'; m.headers = new Headers()
  vi.stubEnv('AGENTIC_CONSOLE_WALLETS', `${from},${to}`)
  m.session = { userId: 'admin', role: null, walletAddresses: [from] }
  vi.stubEnv('AGENTIC_UI_ENABLED', 'true'); vi.stubEnv('AGENTIC_CONSOLE_ENABLED', 'true'); vi.stubEnv('AGENTIC_STORE', 'supabase')
  m.events = [{kind:'inbox',item:{id:'a'.repeat(64),scope:'engine',type:'prepared',title:'Recenter market liquidity',state:'open',transaction:p(),evidence:['recorded snapshot']}}]
  m.entries.mockImplementation(async () => m.events); m.append.mockImplementation(async e => {m.events.push(e)}); m.call.mockResolvedValue({})
})
afterEach(() => vi.unstubAllEnvs())
it.each(['ui-off','console-off','local-store','org-admin-not-listed','missing','no-token'])('gates list/detail and both routes before store access: %s', async mode => {
  if (mode === 'ui-off') vi.stubEnv('AGENTIC_UI_ENABLED','false')
  if (mode === 'console-off') vi.stubEnv('AGENTIC_CONSOLE_ENABLED','false')
  if (mode === 'local-store') vi.stubEnv('AGENTIC_STORE','local')
  if (mode === 'org-admin-not-listed') m.session = { role: 'admin', walletAddresses: [`0x${'9'.repeat(40)}`] }
  if (mode === 'missing') m.session = null
  if (mode === 'no-token') m.cookie = undefined
  for (const open of [List, () => Detail(context())]) {
    if (['org-admin-not-listed','missing','no-token'].includes(mode)) expect((await open()).type).toBe(ConsoleSignIn)
    else await expect(open()).rejects.toThrow('404')
  }
  for (const route of [simulate, submitted, approve]) expect((await route(request(input()),context())).status).toBe(404)
  expect(m.entries).not.toHaveBeenCalled(); expect(m.append).not.toHaveBeenCalled(); expect(m.call).not.toHaveBeenCalled()
})
it('renders one action with named arguments, target, chain, evidence, simulation, expiry and unsigned Safe output', async () => {
  expect(renderToStaticMarkup(await List())).toContain('Recenter market liquidity')
  const html = renderToStaticMarkup(await Detail(context()))
  for (const value of ['minLiquidity', to, 'Base Sepolia', 'recorded snapshot', 'Succeeded', 'Expires', 'Safe-compatible']) expect(html).toContain(value)
  expect(m.entries).toHaveBeenCalledWith({latestRuns:100})
})
it('manual operator instructions cannot reach simulation', async () => {
  (m.events[0].item as {transaction:unknown}).transaction = { executable:false, bandRemedy:'Operator must correct the pool' }
  expect(renderToStaticMarkup(await List())).toContain('Manual step')
  expect(renderToStaticMarkup(await Detail(context()))).toContain('Manual step')
  expect((await simulate(request(input()),context())).status).toBe(403)
  expect(m.call).not.toHaveBeenCalled()
})
it('requires same origin, strict bounded body, and linked prepared account', async () => {
  expect((await simulate(request(input(),'https://evil.test'),context())).status).toBe(403)
  expect((await simulate(request({...input(),rpc:'http://evil.test'}),context())).status).toBe(400)
  expect((await submitted(request({txHash:'x'.repeat(40000)}),context())).status).toBe(413)
  expect(m.entries).not.toHaveBeenCalled()
  m.session = {role:null,userId:'admin',walletAddresses:[to]}
  expect((await simulate(request(input()),context())).status).toBe(403)
  expect(m.call).not.toHaveBeenCalled()
})
it('simulates and records a hash idempotently through the authenticated routes', async () => {
  expect(await (await simulate(request(input()),context())).json()).toMatchObject({ok:true,block:'10'})
  const req = () => request({txHash:`0x${'ab'.repeat(32)}`})
  expect((await submitted(req(),context())).status).toBe(200)
  expect((await submitted(req(),context())).status).toBe(200)
  expect(m.append).toHaveBeenCalledTimes(1)
  expect(m.append).toHaveBeenCalledWith(expect.objectContaining({kind:'human_action',actor:'admin',status:'submitted'}))
})
it('approval takes no transaction input and refuses targets outside the Privy list', async () => {
  expect((await approve(request({to}),context())).status).toBe(400)
  expect((await approve(request({},'https://evil.test'),context())).status).toBe(403)
  expect((await approve(request({}),context())).status).toBe(409)
  expect(m.call).not.toHaveBeenCalled(); expect(m.append).not.toHaveBeenCalled()
})
