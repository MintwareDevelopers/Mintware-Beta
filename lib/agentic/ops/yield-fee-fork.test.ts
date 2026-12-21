import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { createWalletClient, erc20Abi, parseAbi, parseEventLogs, toHex, zeroAddress, type Abi, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { startFork, ForkUnavailable, forge, json } from '../demo/runtime'
import { agenticChains, assertLocalForkRpc } from '../chains'
import { rpcClient, abi as keeperAbi } from './state'
import { writeEvidence } from '../evidence'
import { readFeePolicy } from './fee-policy'

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL || !process.env.BASE_SEPOLIA_AAVE_WETH_ERC4626_VAULT)('T31.1 local Base Sepolia: Aave ERC4626 yield fee, claim, fair exits in both orders and gateway refill', async context => {
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  const rpc = process.env.BASE_SEPOLIA_RPC_URL!
  try {
    let block: bigint
    try { block = await rpcClient(rpc).getBlockNumber() }
    catch (error) { console.warn(`not run in sandbox: ${String(error).split('\n')[0]}`); context.skip('not run in sandbox'); return }
    fork = await startFork(rpc, Number(block))
    const { client, transport, url } = fork
    expect(client.transport.url).toBe(assertLocalForkRpc(url))
    expect(new URL(url).hostname).toBe('127.0.0.1')
    expect(await client.getChainId()).toBe(31337)
    expect(String(await client.request({method: 'web3_clientVersion'}))).toMatch(/anvil/i)
    await promisify(execFile)('bash', ['-c', '"$1" build --offline contracts-v4/src/vaults/MintwareMarketEngine.sol contracts-v4/test/market-engine/MarketEngineTestMocks.sol contracts-v4/src/vaults/MintwareMultiVenueYieldAdapter.sol contracts-v4/src/vaults/MintwareERC4626YieldAdapter.sol contracts-v4/test/mocks/MultiVenueFrozen4626.sol contracts-v4/src/payments/MintwareYieldVault.sol contracts-v4/src/payments/MintwarePaymentGateway.sol', 'forge', forge], {timeout: 300000, maxBuffer: 8 * 1024 * 1024})
    const request = (method: string, params: unknown[]) => client.request({method: method as never, params: params as never})
    const owner = privateKeyToAccount(`0x${'2'.repeat(64)}`)
    const user = privateKeyToAccount(`0x${'3'.repeat(64)}`)
    const keeper = privateKeyToAccount(`0x${'4'.repeat(64)}`)
    const small = privateKeyToAccount(`0x${'5'.repeat(64)}`)
    const wallets = [owner, user, keeper, small].map(account => createWalletClient({account, transport}))
    for (const account of [owner,user,keeper,small]) await request('anvil_setBalance',[account.address,toHex(100n * 10n ** 18n)])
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
    // Fixed block timestamps make the one-base-unit fairness oracle independent of mining delays.
    await request('anvil_setBlockTimestampInterval', [0])
    const advance = async (seconds: number) => {
      const {timestamp} = await client.getBlock()
      await request('evm_setNextBlockTimestamp',[Number(timestamp)+seconds])
      await request('evm_mine',[])
    }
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
    const manager = agenticChains[84532].monitorMarket!.manager as Address
    const key = {currency0:tokens[0],currency1:tokens[1],fee:3000,tickSpacing:60,hooks:zeroAddress}
    const managerAbi = (await artifact('IPoolManager')).abi
    await write(manager,managerAbi,'initialize',[key,2n ** 96n])
    const lifecycleModule = await deploy('MintwareMarketLifecycleModule',[])
    const policyAddress = await deploy('MintwareMarketPolicy',[owner.address])
    const mark = await deploy('EngineTestMark',[tokens[1],tokens[0]],'MarketEngineTestMocks')
    const engine = await deploy('MintwareMarketEngine',[{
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
    await write(policyAddress,policyAbi,'configure',[engine,0,1000n,0])
    await write(policyAddress,policyAbi,'configure',[engine,1,BigInt(owner.address),0])
    await advance(48*3600)
    await write(engine,keeperAbi,'keeperConfigure',[0,0n,1])
    for(const param of [0,1,2,3,5]) await write(policyAddress,policyAbi,'configure',[engine,param,0n,1])
    for(const child of children) await write(router,routerAbi,'setVenueTrust',[child,true])
    await write(router,routerAbi,'setKeeper',[keeper.address])
    const zeroHash=`0x${'0'.repeat(64)}`
    await write(router,routerAbi,'setVenues',[children,[4000,4000],zeroHash,zeroHash])
    const idle = await deploy('MintwareIdleYieldAdapter',[tokens[1],engine,owner.address,2n**256n-1n])
    await write(engine,engineAbi,'configureAdapters',[router,idle])
    await write(engine,engineAbi,'activate',[])
    await receipt(await wallets[1].writeContract({address:weth,abi:parseAbi(['function deposit() payable']),functionName:'deposit',value:unit,chain:null}))
    await write(weth,erc20Abi,'approve',[engine,unit],1)
    await write(engine,engineAbi,'deposit',[99n*unit/1000n,0n,1n],1)
    await receipt(await wallets[3].writeContract({address:weth,abi:parseAbi(['function deposit() payable']),functionName:'deposit',value:unit/1000n,chain:null}))
    await write(weth,erc20Abi,'approve',[engine,unit/1000n],3)
    await write(engine,engineAbi,'deposit',[unit/1000n,0n,1n],3)
    await advance(86400)
    const gross = await client.readContract({address:router,abi:routerAbi,functionName:'totalAssets'}) as bigint
    const gain = gross - unit/10n
    expect(gain).toBeGreaterThan(0n)
    const harvest = await write(engine,engineAbi,'harvest',[])
    const yieldAbi = parseAbi(['event AdapterYieldCollected(address indexed token,uint256 gross,uint256 fee)'])
    const accruals = parseEventLogs({abi:yieldAbi,logs:harvest.logs}).filter(log => log.address.toLowerCase() === engine.toLowerCase())
    expect(accruals).toHaveLength(1)
    const owed = await client.readContract({address:engine,abi:engineAbi,functionName:'feesOwed0'}) as bigint
    expect(owed).toBeGreaterThan(0n)
    expect(owed).toBe(accruals[0].args.gross / 10n)
    const feeSnapshot = await readFeePolicy(client,engine,await client.getBlockNumber())
    expect(feeSnapshot.adapterYieldFee).toBe(true)
    expect(feeSnapshot.owed).toEqual([String(owed),'0'])
    expect(feeSnapshot.effectiveBps).toBe(1000)
    const recipientBefore = await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[owner.address]})
    await write(engine,engineAbi,'claimFees',[])
    expect(await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[owner.address]})).toBe(recipientBefore+owed)
    expect(await client.readContract({address:engine,abi:engineAbi,functionName:'feesOwed0'})).toBe(0n)
    for (const order of [[3,1],[1,3]]) {
      const snapshot = await request('evm_snapshot',[])
      for (const who of order) {
        const holder=wallets[who].account.address
        const shares=await client.readContract({address:engine,abi:erc20Abi,functionName:'balanceOf',args:[holder]})
        const supply=await client.readContract({address:engine,abi:erc20Abi,functionName:'totalSupply'})
        const nav=await client.readContract({address:engine,abi:engineAbi,functionName:'totalNav'}) as bigint
        const entitlement=nav*shares/supply
        const before=await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[holder]})
        await write(engine,engineAbi,'withdraw',[shares,holder,0n,0n],who)
        const paid=(await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[holder]}))-before
        expect(paid+1n).toBeGreaterThanOrEqual(entitlement)
        expect(paid).toBeLessThanOrEqual(entitlement+1n)
        expect(await client.readContract({address:engine,abi:erc20Abi,functionName:'balanceOf',args:[holder]})).toBe(0n)
      }
      expect(await request('evm_revert',[snapshot])).toBe(true)
    }

    const earnAdapter=await deploy('MintwareERC4626YieldAdapter',[weth,stata,zeroAddress,owner.address])
    const vault=await deploy('MintwareYieldVault',[weth,earnAdapter,owner.address])
    const vaultAbi=(await artifact('MintwareYieldVault')).abi
    await write(earnAdapter,(await artifact('MintwareERC4626YieldAdapter')).abi,'setVault',[vault])
    await write(vault,vaultAbi,'setFeePolicy',[policyAddress])
    const gateway=await deploy('MintwarePaymentGateway',[vault,owner.address])
    const gatewayAbi=(await artifact('MintwarePaymentGateway')).abi
    await write(vault,vaultAbi,'setGateway',[gateway])
    await write(gateway,gatewayAbi,'proposeBuffer',[user.address],1)
    await write(policyAddress,policyAbi,'configure',[vault,0,1500n,0])
    await write(policyAddress,policyAbi,'configure',[vault,1,BigInt(owner.address),0])
    await advance(172801)
    for (const param of [0,1]) await write(policyAddress,policyAbi,'configure',[vault,param,0n,1])
    await write(gateway,gatewayAbi,'acceptBuffer',[],1)
    await write(weth,erc20Abi,'approve',[vault,unit],1)
    await write(vault,vaultAbi,'deposit',[unit/10n,user.address],1)
    await advance(86400)
    const earnGain=(await client.readContract({address:vault,abi:vaultAbi,functionName:'totalAssets'}) as bigint)-unit/10n
    expect(earnGain).toBeGreaterThan(0n)
    await write(vault,vaultAbi,'accrue',[])
    const feeShares=await client.readContract({address:vault,abi:erc20Abi,functionName:'balanceOf',args:[owner.address]})
    const feeValue=await client.readContract({address:vault,abi:vaultAbi,functionName:'convertToAssets',args:[feeShares]}) as bigint
    expect(feeShares).toBeGreaterThan(0n)
    expect(feeValue >= earnGain*15n/100n-3n && feeValue <= earnGain*15n/100n+earnGain/1000n+10n).toBe(true)
    const refillShares=await client.readContract({address:vault,abi:vaultAbi,functionName:'convertToShares',args:[100000000n]})
    const before=await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[user.address]})
    await write(gateway,gatewayAbi,'refill',[toHex(31,{size:32}),user.address,refillShares])
    const after=await client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[user.address]})
    expect(after).toBeGreaterThan(before)
    await writeEvidence('evals/agentic/ops/t311-yield-fee-fork-proof.json',json({block,engine,vault,gateway,gain,owed,earnGain,feeShares,feeValue,refill:after-before,transactions,publicSends:0,
      fixture:'Aave WETH static-aToken ERC4626 and real PoolManager; synthetic paired token, mark and second ERC4626 venue. Generic T18 gateway path with WETH, not production card rails.'})+'\n')
  } catch(error) {
    if (error instanceof ForkUnavailable) { console.warn(`not run in sandbox: ${error.message}`); context.skip('not run in sandbox'); return }
    throw error
  } finally { await fork?.close() }
},600000)
