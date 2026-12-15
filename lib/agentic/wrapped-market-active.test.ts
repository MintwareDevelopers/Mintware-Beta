import { it, expect, vi } from 'vitest'
import { keccak256, encodeAbiParameters } from 'viem'
const f = vi.hoisted(() => {
  const addr = (n:number) => `0x${n.toString(16).padStart(40,'0')}`
  return {addr,record:{address:addr(60),wrapper:addr(57),hook:addr(61),permissionsAdapter:addr(62),factory:addr(63),
    lifecycleModule:addr(64),idle0:addr(65),idle1:addr(66),chainId:84532,status:'testnet',label:'wX TEST / USDC (testnet)',
    owner:'0x9c646C48a302f4725450669f1218d3FDb3e933AD',quoteAsset:'0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    poolId:'',runtimeCodeHash:'',hookCodeHash:'',deployTx:`0x${'1'.repeat(64)}`,deployBlock:1,
    admittedBy:'local test only',admittedAt:'2026-12-14T00:00:00Z'},live:vi.fn()}
})
vi.mock('@/config/deployments.json',() => ({default:{testnet:{'base-sepolia':{
  MintwareWrappedMarket:f.record,MintwareTestRwaWrapper:{status:'testnet',address:f.record.wrapper},
}}}}))
vi.mock('@/lib/rwa/read',() => ({readRwaUnit:f.live}))
const key = [f.record.quoteAsset,f.record.permissionsAdapter,8388608,60,f.record.hook] as const
f.record.runtimeCodeHash = f.record.hookCodeHash = keccak256('0x1234')
f.record.poolId = keccak256(encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint24'},{type:'int24'},{type:'address'}],key as never))
async function fixture() {
  const module = await import('./wrapped-market')
  const head = {number:10n,hash:`0x${'2'.repeat(64)}`,timestamp:10000n}
  const client = {getChainId:vi.fn(async () => 84532),getBlock:vi.fn(async () => head),getCode:vi.fn(async () => '0x1234'),
    readContract:vi.fn(async ({functionName}:{functionName:string}) => functionName === 'poolKey' ? key : functionName === 'token0' ? f.record.quoteAsset : f.record.wrapper),
    getLogs:vi.fn(async ({event}:{event:{name:string}}) => [{transactionHash:`0x${event.name === 'Deposited' ? '3' : '4'}`,
      args:{account:f.addr(70),shares:10n,sharesBurned:10n}}]),
  }
  f.live.mockResolvedValue({engine:{activated:true,nav:'40000000'},hook:{address:f.record.hook,adapter:f.record.permissionsAdapter,fresh:true,observedAt:9999,
    maxAgeSecs:2592000,inSpec:true,permissions:{engineLiquidity:true,engineWrapper:true},paused:false}})
  return {...module,client}
}
it('activates only the explicit owned admission and observes daily deposit and exit evidence',async () => {
  const {client,runWrappedMarketDaily,wrappedMarketAdmissions,wrappedMarketOperations} = await fixture()
  expect(wrappedMarketAdmissions[0].kind).toBe('owned_pool')
  expect(wrappedMarketOperations[0].skills.map(s => s.name)).toEqual(['monitor','ops','appraisal'])
  const result = await runWrappedMarketDaily(client as never)
  expect(result.status).toBe('observed')
  expect(result.reports[0].journey.deposits).toHaveLength(1)
  expect(result.reports[0].journey.withdrawals).toHaveLength(1)
  expect(result.reports[0].alerts).toContain('trusted_appraiser_registration_required')
  expect(client.getLogs).toHaveBeenCalledWith(expect.objectContaining({fromBlock:1n,toBlock:10n}))
})
it('fails closed on chain, runtime or pool identity changes',async () => {
  const {client,runWrappedMarketDaily} = await fixture()
  client.getChainId.mockResolvedValueOnce(8453)
  await expect(runWrappedMarketDaily(client as never)).rejects.toThrow('chain_mismatch')
  client.getCode.mockResolvedValueOnce('0x5678')
  await expect(runWrappedMarketDaily(client as never)).rejects.toThrow('code_mismatch')
  client.readContract.mockResolvedValueOnce([...key.slice(0,4),f.addr(99)] as never)
  await expect(runWrappedMarketDaily(client as never)).rejects.toThrow('binding_changed')
})
it('keeps frequent agent watches read-only without rescanning daily journey events',async () => {
  const {client,runWrappedMarketDaily} = await fixture()
  expect((await runWrappedMarketDaily(client as never,{journey:false})).status).toBe('observed')
  expect(client.getLogs).not.toHaveBeenCalled()
})
