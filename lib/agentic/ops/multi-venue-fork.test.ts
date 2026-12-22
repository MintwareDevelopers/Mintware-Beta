import { randomUUID } from 'node:crypto'
import { decide } from './decide'
import { executeDecision } from './execute'
import { policy as basePolicy } from '@/evals/agentic/ops/fixtures'
import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createWalletClient, encodeAbiParameters, erc20Abi, keccak256, parseAbi, toHex,
  zeroAddress, type Abi, type Address, type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { startFork, ForkUnavailable, forge, json } from '../demo/runtime'
import { agenticChains, assertLocalForkRpc, type AgenticChain } from '../chains'
import { marketAdmissions, type MarketAdmission } from '../admissions'
import { activationTransactions } from '../capital/activation'
import { capitalForkProof } from '../capital/fork-proof'
import { normalize } from '../supervisor/adapters'
import { reconcile, project } from '../supervisor/inbox'
import { registry } from '../supervisor/registry'
import { readSnapshot, rpcClient, abi as keeperAbi } from './state'
import { OpsStore } from './store'
import { writeEvidence } from '../evidence'

// The real Base Sepolia PoolManager, with explicitly synthetic tokens/mark on a disposable local fork.
// No public admission, real treasury allocation, paid model or broadcast script is used.
it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL || !process.env.BASE_SEPOLIA_AAVE_WETH_ERC4626_VAULT)('T26 multi-venue: Aave ERC4626 wrapper, bounded agent rebalance, frozen ERC4626, partial exit and inbox', async context => {
  const buildRoot = `tmp/agentic-forge-multi-venue-${randomUUID()}`
  const originalChain = agenticChains[84532]
  const originalAdmissions = marketAdmissions[84532]
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  let engine: Address | undefined
  const directory = await mkdtemp(join(tmpdir(), 'mw-venues-proof-'))
  try {
    const rpc = process.env.BASE_SEPOLIA_RPC_URL!
    let block: bigint
    try { block = await rpcClient(rpc).getBlockNumber() }
    catch (error) {
      console.warn(`not run in sandbox: fork RPC unavailable: ${String(error).split('\n')[0]}`)
      context.skip('not run in sandbox'); return
    }
    try { fork = await startFork(rpc, Number(block)) }
    catch (error) {
      if (!(error instanceof ForkUnavailable)) throw error
      console.warn(`not run in sandbox: ${error.message}`)
      context.skip('not run in sandbox'); return
    }
    const { client, transport, url } = fork
    expect(client.transport.url).toBe(assertLocalForkRpc(url))
    expect(new URL(url).hostname).toBe('127.0.0.1')
    expect(await client.getChainId()).toBe(31337)
    expect(String(await client.request({method: 'web3_clientVersion'}))).toMatch(/anvil/i)
    await promisify(execFile)('bash', ['-c', '"$1" build --out "$2/out" --cache-path "$2/cache" --offline contracts-v4/src/vaults/MintwareMarketPolicy.sol contracts-v4/src/vaults/MintwareMarketLifecycleModule.sol contracts-v4/src/vaults/MintwareIdleYieldAdapter.sol contracts-v4/src/vaults/MintwareMarketEngine.sol contracts-v4/test/market-engine/MarketEngineTestMocks.sol contracts-v4/src/vaults/MintwareMultiVenueYieldAdapter.sol contracts-v4/src/vaults/MintwareERC4626YieldAdapter.sol contracts-v4/test/mocks/MultiVenueFrozen4626.sol', 'forge', forge, buildRoot], {timeout: 300000, maxBuffer: 8 * 1024 * 1024})
    const request = (method: string, params: unknown[]) => client.request({method: method as never, params: params as never})
    const owner = privateKeyToAccount(`0x${'2'.repeat(64)}`)
    const user = privateKeyToAccount(`0x${'3'.repeat(64)}`)
    const keeper = privateKeyToAccount(`0x${'4'.repeat(64)}`)
    const wallets = [owner, user, keeper].map(account => createWalletClient({account, transport}))
    for (const account of [owner,user,keeper]) await request('anvil_setBalance',[account.address,toHex(100n * 10n ** 18n)])
    const artifact = async (name: string, file = name) => JSON.parse(await readFile(`${buildRoot}/out/${file}.sol/${name}.json`, 'utf8'))
    const transactions: {hash: Hex; status: string; block: string}[] = []
    const receipt = async (hash: Hex, status = 'success') => {
      const result = await client.waitForTransactionReceipt({hash})
      expect(result.status).toBe(status)
      transactions.push({hash,status:result.status,block:String(result.blockNumber)})
      return result
    }
    const deploy = async (name: string, args: unknown[], file = name) => {
      const a = await artifact(name,file)
      return (await receipt(await wallets[0].deployContract({abi: a.abi, bytecode: a.bytecode.object, args, chain: null}))).contractAddress!
    }
    const write = (address: Address, abi: Abi, functionName: string, args: unknown[], who = 0, status = 'success') =>
      wallets[who].writeContract({address,abi,functionName,args,chain:null,gas:8_000_000n}).then(hash => receipt(hash,status))
    const unit = 10n ** 18n
    const weth = '0x4200000000000000000000000000000000000006' as Address
    const provider = '0xE4C23309117Aa30342BFaae6c95c6478e0A4Ad00' as Address
    const pool = '0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27' as Address
    const aToken = '0x73a5bB60b0B0fc35710DDc0ea9c407031E31Bdbb' as Address
    // Operator-supplied static-aToken ERC-4626 wrapper; no unverified address default.
    const stata = process.env.BASE_SEPOLIA_AAVE_WETH_ERC4626_VAULT as Address
    const verificationAbi = parseAbi(['function getPool() view returns(address)','function UNDERLYING_ASSET_ADDRESS() view returns(address)','function POOL() view returns(address)','function asset() view returns(address)'])
    for (const address of [weth,provider,pool,aToken,stata]) expect((await client.getCode({address}))?.length).toBeGreaterThan(2)
    expect(await client.readContract({address:provider,abi:verificationAbi,functionName:'getPool'})).toBe(pool)
    expect(await client.readContract({address:aToken,abi:verificationAbi,functionName:'UNDERLYING_ASSET_ADDRESS'})).toBe(weth)
    expect(await client.readContract({address:aToken,abi:verificationAbi,functionName:'POOL'})).toBe(pool)
    expect(await client.readContract({address:stata,abi:verificationAbi,functionName:'asset'})).toBe(weth)
    expect(await client.readContract({address:weth,abi:erc20Abi,functionName:'decimals'})).toBe(18)
    let other: Address
    do { other = await deploy('EngineTestToken',['Asset','A',18],'MarketEngineTestMocks') } while(BigInt(other)<BigInt(weth))
    const tokens=[weth,other]
    const manager = originalChain.monitorMarket!.manager as Address
    const key = {currency0:tokens[0],currency1:tokens[1],fee:3000,tickSpacing:60,hooks:zeroAddress}
    const managerAbi = (await artifact('IPoolManager')).abi
    await write(manager,managerAbi,'initialize',[key,2n ** 96n])
    const lifecycleModule = await deploy('MintwareMarketLifecycleModule',[])
    const policyAddress = await deploy('MintwareMarketPolicy',[owner.address])
    const mark = await deploy('EngineTestMark',[tokens[1],tokens[0]],'MarketEngineTestMocks')
    engine = await deploy('MintwareMarketEngine',[{
      poolManager:manager,poolKey:key,quoteAsset:tokens[0],nonQuoteMark:mark,lifecycleModule,policy:policyAddress,
      initialOwner:owner.address,tickLower:-600,tickUpper:600,maxMarkAge:4*86400,maxSpotMarkDeviationBps:500,
      minInitialContribution:unit/1000n,principalCap:1_000_000n*unit,maxPositionBps:8000,recenterEdgeTicks:120,
      maxRecenterTickMove:600,recenterCooldown:3600,
    }])
    const engineAbi = (await artifact('MintwareMarketEngine')).abi
    const policyAbi = (await artifact('MintwareMarketPolicy')).abi
    await write(engine,keeperAbi,'keeperConfigure',[0,BigInt(keeper.address),0])
    for(const [param,value] of [[2,unit],[3,10n*unit],[4,60n],[5,100n],[6,2000n]] as const)
      await write(policyAddress,policyAbi,'configure',[engine,param,value,0])
    const router = await deploy('MintwareMultiVenueYieldAdapter',[weth,engine,owner.address])
    const routerAbi=(await artifact('MintwareMultiVenueYieldAdapter')).abi
    const aave = await deploy('MintwareERC4626YieldAdapter',[weth,stata,router,owner.address])
    const source = await deploy('MultiVenueFrozen4626',[weth])
    const child4626 = await deploy('MintwareERC4626YieldAdapter',[weth,source,router,owner.address])
    const children=[aave,child4626]
    for(const child of children) {
      await write(router,routerAbi,'setVenueTrust',[child,true])
      await write(router,routerAbi,'setVenueCap',[child,unit])
    }
    await request('evm_increaseTime',[48*3600]); await request('evm_mine',[])
    await write(engine,keeperAbi,'keeperConfigure',[0,0n,1])
    for(const param of [2,3,5]) await write(policyAddress,policyAbi,'configure',[engine,param,0n,1])
    for(const child of children) await write(router,routerAbi,'setVenueTrust',[child,true])
    await write(router,routerAbi,'setKeeper',[keeper.address])
    const zeroHash=`0x${'0'.repeat(64)}`
    await write(router,routerAbi,'setVenues',[children,[4000,4000],zeroHash,zeroHash])
    const idle = await deploy('MintwareIdleYieldAdapter',[tokens[1],engine,owner.address,2n**256n-1n])
    await write(engine,engineAbi,'configureAdapters',[router,idle])
    const activated = await write(engine,engineAbi,'activate',[])
    activationTransactions[engine.toLowerCase()] = activated.transactionHash
    const codeHash = keccak256((await client.getCode({address:engine}))!)
    const poolId = keccak256(encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint24'},{type:'int24'},{type:'address'}],[tokens[0],tokens[1],3000,60,zeroAddress]))
    ;(agenticChains as Record<number,AgenticChain>)[84532] = {
      ...originalChain,
      marketTrust:{...originalChain.marketTrust!,engine,owner:owner.address,quoteAsset:tokens[0],codeHashes:[codeHash]},
      monitorMarket:{...originalChain.monitorMarket!,poolId,codeHash,tokens},
    }
    ;(marketAdmissions as Record<number,readonly MarketAdmission[]>)[84532] = [{
      chainId:84532,engine,kind:'hookless',admittedBy:'T26 local proof only',admittedAt:'2026-12-12T00:00:00Z',note:'WETH/synthetic pair, Aave static-aToken ERC4626, mock ERC4626 on local fork only',
    }]
    const entry = {...registry[0],address:engine}
    const capital = capitalForkProof(client,url,entry,user.address)
    const inboxStore = new OpsStore(directory)
    const stages: unknown[] = []
    const policy={...basePolicy,venueTargets:{[router.toLowerCase()]:{[aave.toLowerCase()]:4500,[child4626.toLowerCase()]:4500}}}
    // Wrap local ETH, never mint or write to the public chain.
    await receipt(await wallets[1].writeContract({address:weth,abi:parseAbi(['function deposit() payable']),functionName:'deposit',value:unit,chain:null}))
    await write(weth,erc20Abi,'approve',[engine,unit],1)
    await write(engine,engineAbi,'deposit',[unit/10n,0n,1n],1)
    await write(engine,engineAbi,'recallIdle',[unit/10n,0n])
    const allocationPolicy={...basePolicy,minimumDeployQuote:'1'}
    const allocationSnapshot=await readSnapshot(84532,engine,{fork:url,findings:[]})
    const allocation=decide(allocationSnapshot,allocationPolicy).find(d=>d.action==='allocateIdle')!
    expect(allocation,JSON.stringify(decide(allocationSnapshot,allocationPolicy))).toBeDefined()
    const allocated=await executeDecision(allocationSnapshot,allocationPolicy,allocation,{client,executeLocal:true,rpc:url,operator:keeper,
      beforeSend:async(raw,hash)=>{await inboxStore.append({kind:'send_intent',raw,hash})}})
    expect(allocated.status,JSON.stringify(allocated)).toBe('sent')
    let snapshot=await readSnapshot(84532,engine,{fork:url,findings:[]})
    expect(snapshot.errors).toEqual([])
    expect(BigInt(snapshot.venueAdapters![0]!.venues[0].principal)).toBeGreaterThan(0n)
    const decision=decide(snapshot,policy).find(d=>d.action==='rebalance_venues')!
    expect(decision, JSON.stringify({decisions:decide(snapshot,policy),venues:snapshot.venueAdapters})).toBeDefined()
    const outcome=await executeDecision(snapshot,policy,decision,{client,executeLocal:true,rpc:url,operator:keeper,
      beforeSend:async(raw,hash)=>{await inboxStore.append({kind:'send_intent',raw,hash})}})
    expect(outcome.status).toBe('sent')
    const position=await capital.capture('static_atoken_and_mock_erc4626')
    expect(position.venueAdapters![0]!.venues[0].source).toBe('erc4626')
    expect(capital.stages.at(-1)!.facts.some(f=>f.text.includes('ERC-4626 vault (testnet; rate unverified)'))).toBe(true)
    await write(source,(await artifact('MultiVenueFrozen4626')).abi,'setFailWithdrawals',[true])
    snapshot=await readSnapshot(84532,engine,{fork:url,findings:[]})
    const decisions=decide(snapshot,policy)
    expect(decisions.some(d=>d.reason.startsWith('venue_illiquid:'))).toBe(true)
    const result=normalize(entry,'ops',{snapshot,decisions})
    await reconcile(inboxStore,'venues:ops',result.conditions,snapshot.timestamp*1000)
    const inbox=project(await inboxStore.entries(),snapshot.timestamp*1000)
    expect(inbox.some(i=>i.key.startsWith('venue_illiquid:') && i.blocking)).toBe(true)
    const shares=await client.readContract({address:engine,abi:erc20Abi,functionName:'balanceOf',args:[user.address]})
    const before=await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[user.address]})
    await write(engine,engineAbi,'withdraw',[shares,user.address,0n,0n],1)
    const remaining=await client.readContract({address:engine,abi:erc20Abi,functionName:'balanceOf',args:[user.address]})
    const after=await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[user.address]})
    expect(remaining).toBeGreaterThan(0n);expect(remaining).toBeLessThan(shares);expect(after).toBeGreaterThan(before)
    stages.push({allocationSnapshot,allocation,allocated,snapshot,decisions,outcome,inbox,paid:String(after-before),remaining:String(remaining)})
    await writeEvidence('evals/agentic/ops/multi-venue-fork-proof.json',json({localOnly:true,block,engine,router,policyAddress,
      verified:{provider,pool,aToken,weth,decimals:18,stata,source:'https://github.com/aave-dao/aave-address-book/blob/main/src/AaveV3BaseSepolia.sol'},
      fixtures:'synthetic paired token and mark; mock freezeable ERC4626; Aave static-aToken ERC4626 and real PoolManager',transactions,stages})+'\n')
  } finally {
    ;(agenticChains as Record<number,AgenticChain>)[84532] = originalChain
    ;(marketAdmissions as Record<number,readonly MarketAdmission[]>)[84532] = originalAdmissions
    if (engine) delete activationTransactions[engine.toLowerCase()]
    await fork?.close(); await rm(buildRoot, { recursive: true, force: true })
    await rm(directory,{recursive:true,force:true})
  }
}, 600000)
