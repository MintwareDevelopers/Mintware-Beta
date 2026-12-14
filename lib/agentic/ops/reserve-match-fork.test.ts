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
import { readSnapshot, rpcClient } from './state'
import { OpsStore } from './store'
import { writeEvidence } from '../evidence'

// The real Base Sepolia PoolManager, with explicitly synthetic tokens/mark on a disposable local fork.
// No public admission, real treasury allocation, paid model or broadcast script is used.
it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)('T25 reserve match: inflows capped; user exits independent; every step visible', async context => {
  const originalChain = agenticChains[84532]
  const originalAdmissions = marketAdmissions[84532]
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  let engine: Address | undefined
  const directory = await mkdtemp(join(tmpdir(), 'mw-reserve-proof-'))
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
    await promisify(execFile)('bash', ['-c', '"$1" build --offline contracts-v4/src/vaults/MintwareMarketEngine.sol contracts-v4/test/market-engine/MarketEngineTestMocks.sol', 'forge', forge], {timeout: 300000, maxBuffer: 8 * 1024 * 1024})
    const request = (method: string, params: unknown[]) => client.request({method: method as never, params: params as never})
    const owner = privateKeyToAccount(`0x${'2'.repeat(64)}`)
    const user = privateKeyToAccount(`0x${'3'.repeat(64)}`)
    const reserve = privateKeyToAccount(`0x${'4'.repeat(64)}`)
    const wallets = [owner, user, reserve].map(account => createWalletClient({account, transport}))
    for (const account of [owner,user,reserve]) await request('anvil_setBalance',[account.address,toHex(100n * 10n ** 18n)])
    const artifact = async (name: string, file = name) => JSON.parse(await readFile(`contracts-v4/out/${file}.sol/${name}.json`, 'utf8'))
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
    const tokens = [await deploy('EngineTestToken',['Quote','Q',18],'MarketEngineTestMocks'), await deploy('EngineTestToken',['Asset','A',18],'MarketEngineTestMocks')].sort((a,b) => BigInt(a) < BigInt(b) ? -1 : 1)
    const manager = originalChain.monitorMarket!.manager as Address
    const key = {currency0:tokens[0],currency1:tokens[1],fee:3000,tickSpacing:60,hooks:zeroAddress}
    const managerAbi = (await artifact('IPoolManager')).abi
    await write(manager,managerAbi,'initialize',[key,2n ** 96n])
    const lifecycleModule = await deploy('MintwareMarketLifecycleModule',[])
    const policy = await deploy('MintwareMarketPolicy',[owner.address])
    const mark = await deploy('EngineTestMark',[tokens[1],tokens[0]],'MarketEngineTestMocks')
    engine = await deploy('MintwareMarketEngine',[{
      poolManager:manager,poolKey:key,quoteAsset:tokens[0],nonQuoteMark:mark,lifecycleModule,policy,
      initialOwner:owner.address,tickLower:-600,tickUpper:600,maxMarkAge:4*86400,maxSpotMarkDeviationBps:500,
      minInitialContribution:unit,principalCap:1_000_000n*unit,maxPositionBps:8000,recenterEdgeTicks:120,
      maxRecenterTickMove:600,recenterCooldown:3600,
    }])
    const engineAbi = (await artifact('MintwareMarketEngine')).abi
    const policyAbi = (await artifact('MintwareMarketPolicy')).abi
    const adapters = []
    for (const token of tokens) adapters.push(await deploy('MintwareIdleYieldAdapter',[token,engine,owner.address,2n**256n-1n]))
    await write(engine,engineAbi,'configureAdapters',adapters)
    const activated = await write(engine,engineAbi,'activate',[])
    activationTransactions[engine.toLowerCase()] = activated.transactionHash
    for (const [param,value] of [[7,BigInt(reserve.address)],[8,5000n],[9,1000n*unit]] as const)
      await write(policy,policyAbi,'configure',[engine,param,value,0])
    await request('evm_increaseTime',[48*3600]); await request('evm_mine',[])
    for (const param of [7,8,9]) await write(policy,policyAbi,'configure',[engine,param,0n,1])
    const codeHash = keccak256((await client.getCode({address:engine}))!)
    const poolId = keccak256(encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint24'},{type:'int24'},{type:'address'}],[tokens[0],tokens[1],3000,60,zeroAddress]))
    ;(agenticChains as Record<number,AgenticChain>)[84532] = {
      ...originalChain,
      marketTrust:{...originalChain.marketTrust!,engine,owner:owner.address,quoteAsset:tokens[0],codeHashes:[codeHash]},
      monitorMarket:{...originalChain.monitorMarket!,poolId,codeHash,tokens},
    }
    ;(marketAdmissions as Record<number,readonly MarketAdmission[]>)[84532] = [{
      chainId:84532,engine,kind:'hookless',admittedBy:'T25 local proof only',admittedAt:'2026-12-12T00:00:00Z',note:'Synthetic pair on local Base Sepolia fork only',
    }]
    const entry = {...registry[0],address:engine}
    const capital = capitalForkProof(client,url,entry,user.address)
    const inboxStore = new OpsStore(directory)
    const stages: unknown[] = []
    const capture = async (stage: string, shares: bigint, others: bigint, headroom: bigint) => {
      const snapshot = await readSnapshot(84532,engine!,{fork:url})
      expect(snapshot.admitted).toBe(true); expect(snapshot.errors).toEqual([])
      expect(snapshot.reserve).toMatchObject({reserveShares:String(shares),otherShares:String(others),headroom:String(headroom)})
      const position = await capital.capture(stage)
      expect(position.reserve).toEqual(snapshot.reserve)
      expect(capital.stages.at(-1)!.facts.some(f => f.text.includes("Mintware's own capital in this market:"))).toBe(true)
      const result = normalize(entry,'ops',{snapshot})
      await reconcile(inboxStore,'reserve:ops',result.conditions,snapshot.timestamp*1000)
      const inbox = project(await inboxStore.entries(),snapshot.timestamp*1000)
      expect(inbox.find(i => i.key === 'reserve-state')).toMatchObject({audience:'operations',blocking:false,state:'open'})
      expect(inbox.find(i => i.key === 'reserve-state')!.title).toContain(`Reserve headroom: ${headroom/unit}`)
      stages.push({stage,block:snapshot.block,reserve:snapshot.reserve,
        capital:{shares:position.shares,value:position.value,exit:position.exit,reserve:position.reserve,
          facts:capital.stages.at(-1)!.facts.filter(f => f.id.endsWith(':reserve'))},inbox})
    }
    const mintAbi = parseAbi(['function mint(address,uint256)'])
    for (const [i,account] of [owner,user,reserve].entries()) {
      await write(tokens[0],mintAbi,'mint',[account.address,1000n*unit])
      await write(tokens[0],erc20Abi,'approve',[engine,1000n*unit],i)
    }
    const proofStart = transactions.length
    await write(engine,engineAbi,'deposit',[100n*unit,0n,1n],1)
    await capture('user_deposit',0n,100n*unit,50n*unit)
    await write(engine,engineAbi,'deposit',[50n*unit,0n,1n],2)
    await capture('reserve_within_ratio',50n*unit,100n*unit,0n)
    const refused = async () => {
      await expect(client.simulateContract({address:engine!,abi:engineAbi,functionName:'deposit',args:[unit,0n,1n],account:reserve.address})).rejects.toThrow('ReserveCapExceeded')
      await write(engine!,engineAbi,'deposit',[unit,0n,1n],2,'reverted')
    }
    await refused()
    await capture('reserve_beyond_ratio_reverted',50n*unit,100n*unit,0n)
    await write(engine,engineAbi,'withdraw',[75n*unit,user.address,0n,0n],1)
    await capture('user_exit_leaves_reserve_over_ratio',50n*unit,25n*unit,0n)
    await refused()
    await capture('further_reserve_inflow_reverted',50n*unit,25n*unit,0n)
    await writeEvidence('evals/agentic/ops/reserve-match-fork-proof.json',json({localOnly:true,block,engine,policy,manager,codeHash,poolId,fixtures:'test tokens and test mark; actual fork PoolManager; no public writes',transactions:transactions.slice(proofStart),stages})+'\n')
  } finally {
    ;(agenticChains as Record<number,AgenticChain>)[84532] = originalChain
    ;(marketAdmissions as Record<number,readonly MarketAdmission[]>)[84532] = originalAdmissions
    if (engine) delete activationTransactions[engine.toLowerCase()]
    await fork?.close()
    await rm(directory,{recursive:true,force:true})
  }
}, 600000)
