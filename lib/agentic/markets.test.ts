import { describe, expect, it, vi } from 'vitest'
import { ContractFunctionRevertedError, keccak256, zeroAddress, type Address } from 'viem'
import deployments from '@/config/deployments.json'
import assetFixture from '@/tests/fixtures/agentic/pilot-asset.json'
import { agenticChains, chainIds } from './chains'
import { marketAdmissions } from './admissions'
import { readAdmittedMarkets, readAdmittedMarketsWithReport, type MarketReadClient } from './markets'
import { createCapabilityRegistry } from './capabilities'
import { computePoolId, type MarketPoolKey } from '@/lib/gateway/registry'
const code = '0x1234'
const hash = keccak256(code)
const token = '0x4444444444444444444444444444444444444444'
const hook = '0x5555555555555555555555555555555555555555'
const adapter = '0x6666666666666666666666666666666666666666'
const manager = '0x7777777777777777777777777777777777777777'
const factory = '0x8888888888888888888888888888888888888888'
function setup(chainId: number, owned = false) {
  const chain = agenticChains[chainId]
  const trust = { ...chain.marketTrust!, codeHashes: owned ? [] : [hash], ownedCodeHashes: owned ? [hash] : [], ownedVersions: { [hash]: 1 } }
  const admission = { ...marketAdmissions[chainId][0], kind: owned ? 'owned_pool' as const : 'hookless' as const }
  const poolKey: MarketPoolKey = { currency0: trust.quoteAsset.toLowerCase() as Address, currency1: owned ? adapter : token, fee: owned ? 0x800000 : 3000, tickSpacing: 60, hooks: owned ? hook : zeroAddress }
  const values: Record<string, unknown> = {
    owner:trust.owner,quoteAsset:trust.quoteAsset,token0:trust.quoteAsset,token1:token,activated:true,poolKey,
    paused:false,ENGINE_VERSION:2,totalNav:100n,totalSupply:100n,adapter0:adapter,adapter1:adapter,positionLiquidity:0n,tickLower:-60,tickUpper:60,
    balanceOf:0n,totalAssets:0n,decimals:6,appraisalHook:hook,permissionsAdapter:adapter,nonQuoteMark:hook,poolManager:manager,
    permissionsFactory:factory,vault:admission.engine,asset:token,expectedPoolId:computePoolId(poolKey),PERMISSIONED_TOKEN:token,POOL_MANAGER:manager,
    verifiedPermissionsAdapterOf:token,latestMark:[1n,1n],bandStatus:[0,0,0n,true,true,true],config:[1,2,3,4,3600,6,7,8,9],
    oracleReady:true,tradingPaused:false,allowedWrappers:true,isAllowed:true,swappingEnabled:false,
  }
  const readContract = vi.fn(async (args: { functionName: string }) => {
    if (!(args.functionName in values)) throw Error(`unexpected:${args.functionName}`)
    return values[args.functionName]
  })
  const getCode = vi.fn(async (_args: unknown) => code)
  const client = { getChainId:vi.fn(async()=>chainId),getBlockNumber:vi.fn(async()=>42n),readContract,getCode } as unknown as MarketReadClient
  const options = {client,chains:{[chainId]:{...chain,marketTrust:trust}},admissions:{[chainId]:[admission]}}
  const now = Date.now()
  const asset = { ...assetFixture, token:{...assetFixture.token,chainId,address:trust.quoteAsset.toLowerCase()},
    review:{reviewerId:'reviewer',reviewedAt:new Date(now-1000).toISOString()}, evidence:assetFixture.evidence.map(e=>({...e,observedAt:new Date(now-2000).toISOString(),expiresAt:new Date(now+3600000).toISOString(),review:{reviewerId:'reviewer',reviewedAt:new Date(now-1000).toISOString()}})) }
  const query = {tenantId:asset.tenantId,assetId:asset.assetId,assetVersion:asset.version,chainId,marketAddress:admission.engine,operation:'market_deposit'}
  const registry = createCapabilityRegistry({readAssets:async()=>[asset],readMarkets:id=>readAdmittedMarkets(id,options),now:()=>now})
  return { options,client,values,readContract,getCode,admission,registry,query }
}
describe.each([84532,46630])('market reads on chain %s', chainId => {
  it('admits only the explicit engine with every read pinned to one block', async () => {
    const s=setup(chainId)
    const result=await readAdmittedMarketsWithReport(chainId,s.options)
    expect(result.rejected).toEqual([])
    expect(result.markets).toEqual([expect.objectContaining({chainId,address:s.admission.engine.toLowerCase(),observedBlockNumber:'42',engineVersion:2,paused:false})])
    for(const call of [...s.readContract.mock.calls,...s.getCode.mock.calls])expect(call[0]).toMatchObject({blockNumber:42n})
    expect(await s.registry.assess(s.query)).toMatchObject({state:'eligible_for_planning',executable:false})
    expect(await s.registry.assess({...s.query,marketAddress:token})).toMatchObject({reason:'market_not_admitted'})
  })
  it('does not connect for a chain with no admissions', async () => {
    const s=setup(chainId)
    expect(await readAdmittedMarkets(chainId,{...s.options,admissions:{}})).toEqual([])
    expect(s.client.getChainId).not.toHaveBeenCalled()
  })
  it.each(['engine_code_missing','engine_codehash_not_allowlisted','engine_owner_mismatch','engine_inactive','engine_token_mismatch','engine_quote_asset_not_allowlisted'])('records %s and drops the engine', async reason => {
    const s=setup(chainId)
    if(reason==='engine_code_missing')s.getCode.mockResolvedValue('0x')
    if(reason==='engine_codehash_not_allowlisted')s.options.chains[chainId].marketTrust.codeHashes=[]
    if(reason==='engine_owner_mismatch')s.values.owner=token
    if(reason==='engine_inactive')s.values.activated=false
    if(reason==='engine_token_mismatch')s.values.token1=zeroAddress
    if(reason==='engine_quote_asset_not_allowlisted')s.options.chains[chainId].marketTrust.quoteAsset=token
    expect(await readAdmittedMarketsWithReport(chainId,s.options)).toMatchObject({markets:[],rejected:[{chainId,reason}]})
  })
  it('keeps paused observations but prevents planning', async () => {
    const s=setup(chainId);s.values.paused=true
    expect(await readAdmittedMarkets(chainId,s.options)).toEqual([expect.objectContaining({paused:true})])
    expect(await s.registry.assess(s.query)).toMatchObject({reason:'market_paused'})
  })
  it('propagates RPC failures to verification_unavailable', async () => {
    const s=setup(chainId);s.getCode.mockRejectedValue(Error('offline'))
    await expect(readAdmittedMarkets(chainId,s.options)).rejects.toThrow('market_rpc_unavailable')
    expect(await s.registry.assess(s.query)).toMatchObject({reason:'verification_unavailable'})
  })
  it('does not swallow RPC failures during optional NAV reads', async () => {
    const s=setup(chainId)
    s.readContract.mockImplementation(async args=>{if(args.functionName==='totalNav')throw Error('offline');return s.values[args.functionName]})
    await expect(readAdmittedMarkets(chainId,s.options)).rejects.toThrow('market_rpc_unavailable')
  })
  it('rejects a different RPC chain', async () => {
    const s=setup(chainId);vi.mocked(s.client.getChainId).mockResolvedValue(1)
    await expect(readAdmittedMarkets(chainId,s.options)).rejects.toThrow('rpc_chain_mismatch')
  })
  it('reads owned hook and permission state on either chain', async () => {
    const s=setup(chainId,true)
    expect(await readAdmittedMarketsWithReport(chainId,s.options)).toMatchObject({rejected:[],markets:[{chainId,engineVersion:1,currency1:token}]})
    s.values.tradingPaused=true
    expect(await s.registry.assess(s.query)).toMatchObject({reason:'market_paused'})
  })
  it('drops an owned admission with a missing hook', async () => {
    const s=setup(chainId,true);s.values.appraisalHook=zeroAddress
    expect(await readAdmittedMarketsWithReport(chainId,s.options)).toMatchObject({markets:[],rejected:[{reason:'owned_engine_hook_mismatch'}]})
  })
  it.each(['vault','verifiedPermissionsAdapterOf','expectedPoolId'])('rejects incorrect owned mapping %s', async name => {
    const s=setup(chainId,true);s.values[name]=zeroAddress
    expect(await readAdmittedMarketsWithReport(chainId,s.options)).toMatchObject({markets:[],rejected:[{reason:'owned_engine_mapping_mismatch'}]})
  })
  it('drops an owned hook whose address has no code', async () => {
    const s=setup(chainId,true)
    s.getCode.mockImplementation(async args=>(args as {address:string}).address===hook ? '0x' : code)
    expect(await readAdmittedMarketsWithReport(chainId,s.options)).toMatchObject({markets:[],rejected:[{reason:'owned_hook_or_adapter_missing'}]})
  })
  it('records contract reverts as failed verification instead of a transport failure', async () => {
    const s=setup(chainId)
    s.readContract.mockRejectedValue(new ContractFunctionRevertedError({abi:[],functionName:'owner',message:'reverted'}))
    expect(await readAdmittedMarketsWithReport(chainId,s.options)).toMatchObject({markets:[],rejected:[{reason:'engine_onchain_read_failed'}]})
  })
  it('does not hide a slower RPC failure behind an earlier contract revert', async () => {
    const s=setup(chainId)
    s.readContract.mockImplementation(async args=>{
      if(args.functionName==='owner')throw new ContractFunctionRevertedError({abi:[],functionName:'owner',message:'reverted'})
      if(args.functionName==='token1'){await new Promise(resolve=>setTimeout(resolve,5));throw Error('offline')}
      return s.values[args.functionName]
    })
    await expect(readAdmittedMarkets(chainId,s.options)).rejects.toThrow('market_rpc_unavailable')
  })
  it.each(['oracleReady','isAllowed'])('blocks owned planning when %s is false', async name => {
    const s=setup(chainId,true);s.values[name]=false
    expect((await readAdmittedMarketsWithReport(chainId,s.options)).markets).toEqual([])
  })
  it('does not treat an owned hash as permission to admit hookless engines', async () => {
    const s=setup(chainId);s.options.chains[chainId].marketTrust.codeHashes=[];s.options.chains[chainId].marketTrust.ownedCodeHashes=[hash]
    expect((await readAdmittedMarketsWithReport(chainId,s.options)).rejected[0].reason).toBe('engine_codehash_not_allowlisted')
  })
})
it('seeds exactly the two ticket-approved testnet deployments', () => {
  const entries=Object.values(marketAdmissions).flat()
  expect(entries).toHaveLength(2)
  expect(entries.map(e=>e.engine).sort()).toEqual([deployments.testnet['base-sepolia'].MintwareMarketEngine.address,deployments.testnet['robinhood-testnet'].MintwareMarketEngine.address].sort())
  expect(marketAdmissions[chainIds.base]).toBeUndefined();expect(marketAdmissions[chainIds.robinhood]).toBeUndefined()
})

it.each([84532, 46630])('owned appraisal grace admits withdrawal only on chain %s', async chainId => {
  const s = setup(chainId, true)
  s.values.bandStatus = [0, 0, 0n, true, true, false]
  expect((await readAdmittedMarketsWithReport(chainId, s.options)).rejected[0].reason).toBe('owned_mark_unavailable')
  expect((await readAdmittedMarketsWithReport(chainId, { ...s.options, operation: 'withdraw' })).markets).toHaveLength(1)
  s.values.oracleReady = false
  expect((await readAdmittedMarketsWithReport(chainId, { ...s.options, operation: 'withdraw' })).markets).toHaveLength(0)
})

it('liquid pools require an explicit hook codehash and immutable engine/pool/mark binding', async () => {
  const s=setup(84532)
  const key=s.values.poolKey as MarketPoolKey;key.hooks=hook;key.fee=0x800000
  expect((await readAdmittedMarketsWithReport(84532,s.options)).rejected[0].reason).toBe('engine_token_mismatch')
  Object.assign(s.admission,{liquidHook:{address:hook,codeHash:hash}})
  Object.assign(s.values,{mode:1,poolId:computePoolId(key),liquidMark:hook})
  expect((await readAdmittedMarketsWithReport(84532,s.options)).rejected).toEqual([])
  s.values.liquidMark=token
  expect((await readAdmittedMarketsWithReport(84532,s.options)).rejected[0].reason).toBe('liquid_hook_binding_mismatch')
})
