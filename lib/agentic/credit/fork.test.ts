import { randomUUID } from 'node:crypto'
import { writeEvidence } from '../evidence'
import { getCapitalView } from '../capital/service'
import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWalletClient, erc20Abi, parseAbi, zeroAddress, toHex, keccak256, encodeAbiParameters, toFunctionSelector, type Address, type Abi, type Hex } from 'viem'
import { startFork, ForkUnavailable } from '../demo/runtime'
import { abi, factoryAbi, oracleAbi, MORPHO, FACTORY, IRM, marketId, verifyProtocol } from './protocol'
import { readSnapshot } from './state'
import { health, decide, prepare } from './decide'
import { OpsStore } from '../ops/store'
import { cycle as cardCycle } from '../cardops/cycle'
import { relayer, member } from '../cardops/execute'
import { abi as cardAbi } from '../cardops/state'
import { fixtureContext } from '@/evals/agentic/cardops/fixtures'
import { registry } from '../supervisor/registry'
import { runSkill } from '../supervisor/adapters'
import { reconcile, project } from '../supervisor/inbox'

it.skipIf(process.env.AGENTIC_CREDIT_FORK !== 'true')('T30 local Sepolia: real Morpho factory, borrow, T18 refill, backing-price liquidation, eligible redeem',async t => {
 const buildRoot = `tmp/agentic-forge-credit-${randomUUID()}`
    let fork:Awaited<ReturnType<typeof startFork>>|undefined
 const root=await mkdtemp(join(tmpdir(),'t30-'))
 try {
  fork=await startFork('https://base-sepolia-rpc.publicnode.com',70964670)
  const {client,transport,url}=fork
  if(!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url)||await client.getChainId()!==31337||!String(await client.request({method:'web3_clientVersion'})).toLowerCase().includes('anvil')) throw Error('local_anvil_required')
  const verification=await verifyProtocol(client,84532,await client.getBlockNumber())
  await promisify(execFile)('bash',['-c',`~/.foundry/bin/forge build --out ${buildRoot}/out --cache-path ${buildRoot}/cache --offline --threads 1 contracts-v4/test/rwa/MintwareRwaWrapper.t.sol contracts-v4/src/payments/MintwareYieldVault.sol contracts-v4/src/payments/MintwarePaymentGateway.sol contracts-v4/src/vaults/MintwareIdleYieldAdapter.sol`],{timeout:240000,maxBuffer:8*1024*1024})
  const wallet=createWalletClient({transport})
  const accounts=await wallet.getAddresses()
  const issuer=relayer.address, borrower=member.address, liquidator=accounts[3], eligible=accounts[4]
  const receipt=async(hash:Hex)=>{const r=await client.waitForTransactionReceipt({hash});expect(r.status).toBe('success');return r}
  const send=async(address:Address,abi:Abi,functionName:string,args:unknown[],account:Address=issuer)=>receipt(await wallet.writeContract({address,abi,functionName,args,account:account===issuer?relayer:account===borrower?member:account,chain:null,gas:3000000n}))
  const artifact=async(name:string,file=name)=>JSON.parse(await readFile(`${buildRoot}/out/${file}.sol/${name}.json`,'utf8')) as {abi:Abi;bytecode:{object:Hex}}
  const deploy=async(name:string,args:unknown[],file=name)=>{const a=await artifact(name,file);return (await receipt(await wallet.deployContract({abi:a.abi,bytecode:a.bytecode.object,args,account:relayer,chain:null,gas:12000000n}))).contractAddress!}
  const req=(method:string,params:unknown[])=>client.request({method:method as never,params:params as never})
  for(const who of [issuer,borrower]) await req('anvil_setBalance',[who,toHex(10n**20n)])
  const usdc='0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Address
  expect(await client.getCode({address:usdc})).not.toBe('0x')
  expect(await client.readContract({address:usdc,abi:erc20Abi,functionName:'decimals'})).toBe(6)
  // Only lender and liquidator receive local storage funding; borrower starts with zero loan tokens.
  const fund=async(who:Address,amount:bigint)=>{
   for(let slot=0n;slot<30n;slot++) {
    const key=keccak256(encodeAbiParameters([{type:'address'},{type:'uint256'}],[who,slot]))
    const old=await client.getStorageAt({address:usdc,slot:key})
    await req('anvil_setStorageAt',[usdc,key,toHex(amount,{size:32})])
    if(await client.readContract({address:usdc,abi:erc20Abi,functionName:'balanceOf',args:[who]})===amount) return
    await req('anvil_setStorageAt',[usdc,key,old??toHex(0n,{size:32})])
   }
   throw Error('balance_slot_not_found')
  }
  await fund(issuer,2000000000n);await fund(liquidator,1000000000n);await fund(borrower,0n)
  const token=await deploy('WrapperIssuerFixture',[],'MintwareRwaWrapper.t')
  const tokenAbi=(await artifact('WrapperIssuerFixture','MintwareRwaWrapper.t')).abi
  const wrapper=await deploy('MintwareRwaWrapper',[token,issuer,toFunctionSelector('pauseStatus()'),toFunctionSelector('frozen(address)'),false,
   {expectedNonRebasing:true,feeSink:issuer,verifiedSelector:toFunctionSelector('eligible(address)'),transferSelector:'0x00000000',rebaseSelector:toFunctionSelector('isRebasing()')},0])
  const wrapperAbi=(await artifact('MintwareRwaWrapper')).abi
  for(const who of [issuer,wrapper,eligible]) await send(token,tokenAbi,'setEligible',[who])
  await send(wrapper,wrapperAbi,'proposeAddition',[issuer])
  const adapter=await deploy('MintwareIdleYieldAdapter',[usdc,zeroAddress,issuer,10000000000n])
  const vault=await deploy('MintwareYieldVault',[usdc,adapter,issuer])
  const gateway=await deploy('MintwarePaymentGateway',[vault,issuer])
  const setupAbi=parseAbi(['function setVault(address)','function setGateway(address)','function proposeBuffer(address)','function acceptBuffer()','function setUserCap(address,uint256)','function setGlobalCap(uint256)'])
  await send(adapter,setupAbi,'setVault',[vault]);await send(vault,setupAbi,'setGateway',[gateway])
  await send(gateway,setupAbi,'proposeBuffer',[borrower],borrower)
  await req('evm_increaseTime',[172801]);await req('evm_mine',[])
  await send(gateway,setupAbi,'acceptBuffer',[],borrower)
  await send(gateway,setupAbi,'setUserCap',[borrower,1000000000n]);await send(gateway,setupAbi,'setGlobalCap',[1000000000n])
  await send(wrapper,wrapperAbi,'confirmAddition',[issuer])
  await send(token,tokenAbi,'issue',[issuer,1000000000n]);await send(token,tokenAbi,'approve',[wrapper,1000000000n])
  await send(wrapper,wrapperAbi,'deposit',[1000000000n,borrower])
  const oracleArgs=[wrapper,1000000n,zeroAddress,zeroAddress,6n,zeroAddress,1n,zeroAddress,zeroAddress,6n,keccak256(toHex('T30-local-only'))] as const
  const oracle=(await client.simulateContract({address:FACTORY,abi:factoryAbi,functionName:'createMorphoChainlinkOracleV2',args:oracleArgs,account:issuer})).result
  await send(FACTORY,factoryAbi,'createMorphoChainlinkOracleV2',[...oracleArgs])
  expect(await client.getCode({address:oracle})).not.toBe('0x')
  expect(await client.readContract({address:FACTORY,abi:factoryAbi,functionName:'isMorphoChainlinkOracleV2',args:[oracle]})).toBe(true)
  expect(await client.readContract({address:oracle,abi:oracleAbi,functionName:'price'})).toBe(10n**36n)
  const params={loanToken:usdc,collateralToken:wrapper,oracle,irm:IRM,lltv:770000000000000000n}
  const market=marketId(params)
  await send(MORPHO,abi,'createMarket',[params])
  await send(usdc,erc20Abi,'approve',[MORPHO,2000000000n]);await send(MORPHO,abi,'supply',[params,2000000000n,0n,issuer,'0x'])
  await send(wrapper,wrapperAbi,'approve',[MORPHO,1000000000n],borrower)
  await send(MORPHO,abi,'supplyCollateral',[params,1000000000n,borrower,'0x'],borrower)
  await send(MORPHO,abi,'borrow',[params,500000000n,0n,borrower,borrower],borrower)
  expect(await client.readContract({address:usdc,abi:erc20Abi,functionName:'balanceOf',args:[borrower]})).toBe(500000000n)
  const watch={chainId:84532 as const,market,wallet:borrower,localFixture:true}
  const healthy=await readSnapshot(client,watch,true)
  const view=await getCapitalView(borrower,{entries:[],credit:[watch],fork:url,clients:{84532:client},inbox:[]})
  expect(view.snapshot.credit).toHaveLength(1)
  expect(view.facts.some(f=>f.text.includes('Borrowed')&&f.text.includes('Liquidation at price'))).toBe(true)
  expect(decide(healthy).routing).toBe('auto')
  expect(health(healthy).liquidatable).toBe(false)
  await send(MORPHO,abi,'borrow',[params,100000000n,0n,borrower,borrower],borrower)
  const warning=await readSnapshot(client,watch,true)
  expect(decide(warning).reasons).toContain('ltv_warning')
  const unsigned=prepare(warning,'repay')
  expect(unsigned.chainId).toBe(31337)
  await send(usdc,erc20Abi,'approve',[MORPHO,BigInt(unsigned.amount)],borrower)
  await client.call({to:unsigned.to,data:unsigned.data,account:borrower})
  await send(MORPHO,abi,'repay',[params,100000000n,0n,borrower,'0x'],borrower)
  // Only borrowed USDC enters Earn; unchanged T18 relayer flow moves it into the card buffer.
  await send(usdc,erc20Abi,'approve',[vault,500000000n],borrower)
  await send(vault,cardAbi,'deposit',[500000000n,borrower],borrower)
  expect(await client.readContract({address:usdc,abi:erc20Abi,functionName:'balanceOf',args:[borrower]})).toBe(0n)
  const now=Number((await client.getBlock()).timestamp)
  const context=structuredClone(fixtureContext)
  context.member=borrower;context.relayer=issuer;context.expectedDestination=borrower;context.dbBalance='0';context.tunedThrough=now
  context.settled=context.settled.map((x,i)=>({...x,at:now-86400-i*3600}))
  const refill=await cardCycle({chainId:84532,gateway,vault,context,fork:url,executeLocal:true,store:new OpsStore(join(root,'card'))})
  expect(refill.decisions[0].action).toBe('refill');expect(refill.outcomes[0].status,JSON.stringify(refill)).toBe('sent')
  expect(await client.readContract({address:usdc,abi:erc20Abi,functionName:'balanceOf',args:[borrower]})).toBe(100000000n)
  // Real underlying loss changes the factory oracle, without substituting Morpho or oracle bytecode.
  await send(token,tokenAbi,'seize',[wrapper,400000000n])
  const impaired=await readSnapshot(client,watch,true)
  expect(impaired.price).toBe(String(6n*10n**35n));expect(health(impaired).liquidatable).toBe(true)
  expect(decide(impaired).reasons).toContain('backing_shortfall')
  const entry=registry.find(e=>e.kind==='engine'&&e.chainId===84532)!
  const result=await runSkill(entry,'credit',{root,fork:url,credit:[watch]})
  const store=new OpsStore(join(root,'inbox'))
  await reconcile(store,`${entry.id}:credit`,result.conditions,Date.now(),result.complete)
  expect(project(await store.entries()).filter(i=>i.title.includes('backing shortfall')).map(i=>i.audience).sort()).toEqual(['org_admin','owner_signer'])
  await send(usdc,erc20Abi,'approve',[MORPHO,1000000000n],liquidator)
  const liquidation=await send(MORPHO,abi,'liquidate',[params,borrower,100000000n,0n,'0x'],liquidator)
  expect(await client.readContract({address:wrapper,abi:erc20Abi,functionName:'balanceOf',args:[liquidator]})).toBe(100000000n)
  await expect(client.simulateContract({address:wrapper,abi:wrapperAbi,functionName:'redeem',args:[100000000n,liquidator,liquidator],account:liquidator})).rejects.toThrow()
  await send(wrapper,wrapperAbi,'redeem',[100000000n,eligible,liquidator],liquidator)
  expect(await client.readContract({address:token,abi:erc20Abi,functionName:'balanceOf',args:[eligible]})).toBe(60000000n)
  const after=await readSnapshot(client,watch,true)
  expect(BigInt(after.debt)).toBeLessThan(BigInt(impaired.debt));expect(after.collateral).toBe('900000000')
  await writeEvidence('evals/agentic/credit/fork-proof.json',JSON.stringify({status:'passed',forkBlock:70964670,verification,market,oracle,healthy,warning,unsigned,impaired,after,refillHashes:refill.outcomes[0].hashes,liquidation:liquidation.transactionHash,fixture:'Restricted issuer token; constant $1 NAV and USDC; local balance funding only',publicSends:0},null,2)+'\n')
 } catch(error) {
  if(error instanceof ForkUnavailable) {console.warn(`not run in sandbox: ${error.message}`);t.skip('not run in sandbox');return}
  throw error
 } finally {await fork?.close(); await rm(buildRoot, { recursive: true, force: true });await rm(root,{recursive:true,force:true})}
},300000)
