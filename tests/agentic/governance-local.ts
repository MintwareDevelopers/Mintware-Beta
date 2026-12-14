/** Actual RPC transactions, only against the fork started by the calling test. */
import { expect,vi } from 'vitest'
import { readFile,mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWalletClient,parseAbi,encodeFunctionData,keccak256,toHex,concat,zeroAddress,type Abi,type Hex,type Address } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { buildSafeInitializer,SAFE_FACTORY_ABI,safeAddressFromLogs } from '../../lib/org/safeDeploy'
import { SAFE_BASE_SEPOLIA } from '../../config/treasury'
import { loadRoles,inspectRoles,governanceRunner,safeTransaction } from '../../scripts/agentic/governance'
import { registry } from '../../lib/agentic/supervisor/registry'
import { reconcile,project } from '../../lib/agentic/supervisor/inbox'
import { OpsStore } from '../../lib/agentic/ops/store'
import type { startFork } from '../../lib/agentic/demo/runtime'
export async function localInboxProof(fork:Awaited<ReturnType<typeof startFork>>) {
 if(!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(fork.url) || await fork.client.getChainId()!==31337 || !String(await fork.client.request({method:'web3_clientVersion'})).toLowerCase().includes('anvil')) throw Error('owned local Anvil required')
 const wallet=createWalletClient({transport:fork.transport})
 const [deployer,keeper,guardian,next]=await wallet.getAddresses()
 const artifact=async(file:string,name:string)=>JSON.parse(await readFile(`contracts-v4/out/${file}/${name}.json`,'utf8')) as {abi:Abi;bytecode:{object:Hex}}
 const receipt=async(hash:Hex)=>{const r=await fork.client.waitForTransactionReceipt({hash});expect(r.status).toBe('success');return r}
 const deploy=async(file:string,name:string,args:unknown[])=>{const a=await artifact(file,name);return (await receipt(await wallet.deployContract({abi:a.abi,bytecode:a.bytecode.object,args,account:deployer,chain:null,gas:15000000n}))).contractAddress!}
 const signers=[2901,2902,2903].map(n=>privateKeyToAccount(toHex(n,{size:32})))
 const factory=SAFE_BASE_SEPOLIA.proxyFactory as Address
 const initializer=buildSafeInitializer(signers.map(s=>s.address),2)
 const r=await receipt(await wallet.writeContract({address:factory,abi:SAFE_FACTORY_ABI,functionName:'createProxyWithNonce',args:[SAFE_BASE_SEPOLIA.singletonL2 as Address,initializer,2920n],account:deployer,chain:null}))
 const safe=safeAddressFromLogs(r.logs)!
 expect(safe).toBeTruthy()
 const safeAbi=parseAbi(['function nonce() view returns(uint256)','function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns(bytes32)','function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) returns(bool)'])
 const execute=async(to:Address,data:Hex)=>{
  const nonce=await fork.client.readContract({address:safe,abi:safeAbi,functionName:'nonce'})
  const hash=await fork.client.readContract({address:safe,abi:safeAbi,functionName:'getTransactionHash',args:[to,0n,data,0,0n,0n,0n,zeroAddress,zeroAddress,nonce]})
  const signatures=await Promise.all(signers.slice(0,2).sort((a,b)=>a.address.toLowerCase().localeCompare(b.address.toLowerCase())).map(s=>s.sign({hash})))
  await receipt(await wallet.writeContract({address:safe,abi:safeAbi,functionName:'execTransaction',args:[to,0n,data,0,0n,0n,0n,zeroAddress,zeroAddress,concat(signatures)],account:deployer,chain:null}))
  expect(await fork.client.readContract({address:safe,abi:safeAbi,functionName:'nonce'})).toBe(nonce+1n)
 }
 const policy=await deploy('MintwareMarketPolicy.sol','MintwareMarketPolicy',[deployer])
 const ownershipAbi=parseAbi(['function transferOwnership(address)','function acceptOwnership()','function owner() view returns(address)','function pendingOwner() view returns(address)'])
 await receipt(await wallet.writeContract({address:policy,abi:ownershipAbi,functionName:'transferOwnership',args:[safe],account:deployer,chain:null}))
 expect(await fork.client.readContract({address:policy,abi:ownershipAbi,functionName:'owner'})).toBe(deployer)
 expect(await fork.client.readContract({address:policy,abi:ownershipAbi,functionName:'pendingOwner'})).toBe(safe)
 await execute(policy,encodeFunctionData({abi:ownershipAbi,functionName:'acceptOwnership'}))
 expect(await fork.client.readContract({address:policy,abi:ownershipAbi,functionName:'owner'})).toBe(safe)
 expect(await fork.client.readContract({address:policy,abi:ownershipAbi,functionName:'pendingOwner'})).toBe(zeroAddress)
 const tokenA=await deploy('MarketEngineTestMocks.sol','EngineTestToken',['A','A',18])
 const tokenB=await deploy('MarketEngineTestMocks.sol','EngineTestToken',['B','B',18])
 const [token0,token1]=[tokenA,tokenB].sort((a,b)=>a.toLowerCase().localeCompare(b.toLowerCase()))
 const mark=await deploy('MarketEngineTestMocks.sol','EngineTestMark',[token1,token0])
 const module=await deploy('MintwareMarketLifecycleModule.sol','MintwareMarketLifecycleModule',[])
 const config={poolManager:'0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408',poolKey:{currency0:token0,currency1:token1,fee:3000,tickSpacing:60,hooks:zeroAddress},quoteAsset:token0,nonQuoteMark:mark,lifecycleModule:module,policy,initialOwner:safe,tickLower:-600,tickUpper:600,maxMarkAge:86400n,maxSpotMarkDeviationBps:500,minInitialContribution:1n,principalCap:1000000n,maxPositionBps:8000,recenterEdgeTicks:120,maxRecenterTickMove:600,recenterCooldown:3600n}
 const managerAbi=parseAbi(['function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),uint160) returns(int24)'])
 await receipt(await wallet.writeContract({address:config.poolManager as Address,abi:managerAbi,functionName:'initialize',args:[config.poolKey,2n**96n],account:deployer,chain:null}))
 const engine=await deploy('MarketEngineCore.t.sol','MarketEngineCoreHarness',[config,keccak256((await fork.client.getCode({address:module}))!)])
 const adminAbi=parseAbi(['function setGuardian(address)','function keeperConfigure(uint8,uint256,uint8)','function configure(address,uint8,uint256,uint8)','function keeper() view returns(address)'])
 const call=(to:Address,functionName:string,args:unknown[])=>execute(to,encodeFunctionData({abi:adminAbi,functionName,args} as never))
 await call(engine,'setGuardian',[guardian])
 await call(engine,'keeperConfigure',[0,BigInt(keeper),0])
 await call(policy,'configure',[engine,1,BigInt(safe),0])
 await fork.client.request({method:'evm_increaseTime' as never,params:[172800] as never})
 await fork.client.request({method:'evm_mine' as never})
 await call(engine,'keeperConfigure',[0,0n,1]);await call(policy,'configure',[engine,1,0n,1])
 const map=await loadRoles()
 map.contracts=[{id:'local-engine',chainId:84532,address:engine,profile:'engine',status:'deployed'}]
 map.identities={governanceSafe:safe,treasurySafe:safe,operator:keeper,pauseKey:guardian,safeThreshold:2,safeOwnerCount:3}
 const entry={...registry.find(e=>e.id==='base-engine')!,address:engine}
 expect((await inspectRoles(fork.client,entry,map)).blocked).toBe(false)
 await call(engine,'keeperConfigure',[0,0n,0])
 expect(await fork.client.readContract({address:engine,abi:adminAbi,functionName:'keeper'})).toBe(zeroAddress)
 await call(engine,'keeperConfigure',[0,BigInt(next),0])
 const root=await mkdtemp(join(tmpdir(),'t29-local-inbox-'))
 try {
  const base=vi.fn(async()=>({conditions:[],complete:true,decisions:1,automatic:1,evidence:{}}))
  const runner=governanceRunner(map,()=>fork.client,base)
  const store=new OpsStore(root)
  const pending=await runner(entry,'ops',{root,fork:fork.url})
  await reconcile(store,'base-engine:governance',pending.conditions,Date.now(),pending.complete)
  expect(project(await store.entries()).some(i=>i.blocking && i.title.includes('Keeper change pending'))).toBe(true)
  expect(base).not.toHaveBeenCalled()
  await fork.client.request({method:'evm_increaseTime' as never,params:[172800] as never});await fork.client.request({method:'evm_mine' as never})
  expect((await runner(entry,'ops',{root,fork:fork.url})).complete).toBe(false)
  expect(base).not.toHaveBeenCalled()
  await call(engine,'keeperConfigure',[0,0n,1]);map.identities.operator=next
  const clear=await runner(entry,'ops',{root,fork:fork.url})
  expect(clear.complete).toBe(true);expect(base).toHaveBeenCalledOnce()
  await reconcile(store,'base-engine:governance',clear.conditions,Date.now(),clear.complete)
  expect(project(await store.entries()).every(i=>i.state==='cleared')).toBe(true)
  const data=encodeFunctionData({abi:adminAbi,functionName:'setGuardian',args:[guardian]})
  const tx=await safeTransaction(fork.client,safe,{to:engine,data,value:0},await fork.client.getBlockNumber())
  expect(tx.operation).toBe(0);expect(tx.nonce).toBe(String(await fork.client.readContract({address:safe,abi:safeAbi,functionName:'nonce'})))
 } finally {await rm(root,{recursive:true,force:true})}
}
