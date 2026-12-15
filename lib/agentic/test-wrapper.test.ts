import { describe, it, expect } from 'vitest'
import { mkdtemp, readFile, cp, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { createPublicClient, createWalletClient, http, parseAbi, keccak256, type Address } from 'viem'
import deployments from '@/config/deployments.json'
import { testWrapperRegistry, runTestWrapperDaily } from './test-wrapper'
const exec = promisify(execFile)
const issuer = '0x9c646C48a302f4725450669f1218d3FDb3e933AD' as const
const holder = '0x0000000000000000000000000000000000005757' as const
it('keeps placeholders inactive and rejects incomplete activation',async()=>{
  const live = deployments.testnet['base-sepolia'].MintwareTestRwaWrapper
  const pending = {...live, address:null, underlying:null, holder:null, deployBlock:null, monitorFromBlock:null,
    runtimeCodeHash:null, underlyingCodeHash:null, deployTx:null, status:'pending-broadcast'}
  expect(testWrapperRegistry(pending)).toEqual([])
  expect(await runTestWrapperDaily({} as never, pending)).toEqual({status:'pending-broadcast',reports:[]})
  expect(()=>testWrapperRegistry({...pending,status:'testnet'})).toThrow()
  // The real 2026-12-15 broadcast record activates exactly one watch.
  const [entry] = testWrapperRegistry()
  expect(entry.deployment.address.toLowerCase()).toBe(live.address!.toLowerCase())
  expect(entry.monitor.fromBlock).toBe(String(live.monitorFromBlock))
})
it('requires the exact typed confirmation',async()=>{
  const file = join(process.cwd(),'scripts/agentic/deploy-test-wrapper.sh')
  await expect(exec('bash',['-c','source "$1"; confirm_test_wrapper_broadcast <<< "wrong"','_',file],{env:{NODE_ENV:"test",PATH:process.env.PATH,DEPLOYER_PRIVATE_KEY:'test-placeholder-not-a-key'}})).rejects.toThrow()
  const result = await exec('bash',['-c','source "$1"; confirm_test_wrapper_broadcast <<< "BROADCAST BASE SEPOLIA WRAPPER"','_',file],{env:{NODE_ENV:"test",PATH:process.env.PATH,DEPLOYER_PRIVATE_KEY:'test-placeholder-not-a-key'}})
  expect(result.stdout).not.toContain('test-placeholder-not-a-key')
})
const rpc = process.env.BASE_SEPOLIA_RPC_URL
// Deploys ONLY to a newly owned loopback Anvil; uses unlocked impersonation, never a key.
describe.skipIf(!rpc)('T57 Base Sepolia fork agent journey',()=>{
  it('validates real rehearsal addresses and reports backing, freezes, pending redemption and claims',async()=>{
    const root = process.cwd()
    const work = await mkdtemp(join(tmpdir(),'t57-agent-fork-'))
    const server = createServer(); await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    const port = (server.address() as {port:number}).port
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    const url = `http://127.0.0.1:${port}`
    const env: NodeJS.ProcessEnv = {NODE_ENV:"test",PATH:`${process.env.HOME}/.foundry/bin:${process.env.PATH}`,HOME:process.env.HOME,TEST_WRAPPER_HOLDER:holder,TEST_WRAPPER_BROADCAST:'false'}
    const anvil = spawn(`${process.env.HOME}/.foundry/bin/anvil`,['--host','127.0.0.1','--port',String(port),'--chain-id','84532','--fork-url',rpc!,'--auto-impersonate','--silent'],{cwd:work,env,stdio:'ignore'})
    let startupError: Error | undefined
    anvil.on('error',error=>{startupError=error})
    try {
      const client = createPublicClient({transport:http(url,{retryCount:0,timeout:2000})})
      const request = (method:string,params:unknown[]=[])=>client.request({method,params} as never)
      for(let n=0;;n++) {
        if(startupError) throw startupError
        try {await client.getChainId();break} catch {if(n>=120) throw Error('local anvil unavailable');await new Promise(r=>setTimeout(r,500))}
      }
      await request('anvil_setBalance',[issuer,'0x56BC75E2D63100000'])
      await request('anvil_setBalance',[holder,'0x56BC75E2D63100000'])
      await cp(join(root,'foundry.toml'),join(work,'foundry.toml'))
      await symlink(join(root,'contracts-v4'),join(work,'contracts-v4'))
      await exec('bash',['-c','forge script contracts-v4/script/agentic/DeployTestRwaWrapper.s.sol:DeployTestRwaWrapper --root "$1" --rpc-url "$2" --broadcast --unlocked --sender "$3"','_',work,url,issuer],{cwd:work,env,timeout:180000,maxBuffer:4*1024*1024})
      const receipt = JSON.parse(await readFile(join(work,'broadcast/DeployTestRwaWrapper.s.sol/84532/run-latest.json'),'utf8'))
      const wrapper = receipt.transactions.find((t:{contractName:string})=>t.contractName==='MintwareRwaWrapper').contractAddress as Address
      const token = receipt.transactions.find((t:{contractName:string})=>t.contractName==='TestRwaIssuerToken').contractAddress as Address
      const deploymentReceipt = receipt.receipts.find((r:{contractAddress:string|null})=>r.contractAddress?.toLowerCase()===wrapper.toLowerCase())
      const record = {address:wrapper,underlying:token,holder,issuer,chainId:84532,status:'testnet',deployBlock:Number(BigInt(deploymentReceipt.blockNumber)),monitorFromBlock:Number(BigInt(deploymentReceipt.blockNumber))+1,runtimeCodeHash:keccak256((await client.getCode({address:wrapper}))!),underlyingCodeHash:keccak256((await client.getCode({address:token}))!),deployTx:deploymentReceipt.transactionHash}
      expect(testWrapperRegistry(record)[0]).toMatchObject({cadenceSecs:86400,agents:['monitor','redemption','capital']})
      const wallet = createWalletClient({transport:http(url)})
      const abi = parseAbi(['function confirmAddition(address)','function issue(address,uint256)','function approve(address,uint256) returns (bool)','function deposit(uint256,address) returns (uint256)','function requestRedeem(uint256,address,address) returns (uint256)','function fulfillRedeem(address,uint256,uint256)','function redeem(uint256,address,address) returns (uint256)','function setPaused(bool)','function setFrozen(address,bool)'])
      const send = async(account:Address,address:Address,functionName:string,args:unknown[])=>{
        const hash = await wallet.writeContract({account,address,abi,functionName,args,chain:null} as never)
        expect((await client.waitForTransactionReceipt({hash})).status).toBe('success')
      }
      await request('evm_increaseTime',[172800]);await request('evm_mine')
      await send(issuer,wrapper,'confirmAddition',[holder]);await send(issuer,token,'issue',[holder,100000000n])
      await send(holder,token,'approve',[wrapper,100000000n]);await send(holder,wrapper,'deposit',[100000000n,holder])
      await send(holder,wrapper,'requestRedeem',[40000000n,holder,holder])
      const pending = await runTestWrapperDaily(client,record)
      expect(pending.reports[0].monitor.backing).toBe('100000000')
      expect(pending.reports[0].redemption.value.pendingShares).toBe('40000000')
      expect(pending.reports[0].capital.positions[0].kind).toBe('wrapper')
      await send(issuer,token,'setPaused',[true]);await send(issuer,token,'setFrozen',[holder,true])
      expect((await runTestWrapperDaily(client,record)).reports[0].alerts).toEqual(expect.arrayContaining(['underlying_paused','underlying_frozen']))
      await send(issuer,token,'setPaused',[false]);await send(issuer,token,'setFrozen',[holder,false])
      await request('evm_increaseTime',[172800]);await request('evm_mine')
      await send(issuer,wrapper,'fulfillRedeem',[holder,40000000n,40000000n])
      expect((await runTestWrapperDaily(client,record)).reports[0].redemption.value.claimableAssets).toBe('40000000')
      await send(holder,wrapper,'redeem',[40000000n,holder,holder])
      const claimed = (await runTestWrapperDaily(client,record)).reports[0]
      expect(claimed.redemption.value).toMatchObject({pendingShares:'0',claimableAssets:'0',claims:{count:1,assets:'40000000'}})
      expect(claimed.monitor.backing).toBe('60000000')
      await expect(runTestWrapperDaily(client,{...record,runtimeCodeHash:`0x${'1'.repeat(64)}`})).rejects.toThrow('code_mismatch')
    } finally {
      anvil.kill('SIGTERM')
      await new Promise<void>(resolve=>{if(anvil.exitCode!==null || startupError) resolve();else anvil.once('exit',()=>resolve())})
      await rm(work,{recursive:true,force:true})
    }
  },240000)
})
