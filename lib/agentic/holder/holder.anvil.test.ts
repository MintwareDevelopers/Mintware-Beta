import { describe, it, expect } from 'vitest'
import { mkdtemp, readFile, cp, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { createPublicClient, createWalletClient, http, parseAbi, keccak256, type Address } from 'viem'
import { holderTransaction } from './transactions'
import { readHolderState, actionBlocker, redemptionStatus } from './state'
import { holderListing } from './listing'
import { RWA_WRAPPER_ABI } from '@/lib/web3/artifacts/mintwareRwaWrapper'
const exec = promisify(execFile)
const issuer = '0x9c646C48a302f4725450669f1218d3FDb3e933AD' as const
const holder = '0x0000000000000000000000000000000000005959' as const
// Opt-in, plain Anvil only. Sanitized child environment; no .env, fork or signing keys.
it.skipIf(process.env.AGENTIC_HOLDER_ANVIL !== 'true')('T59 holder wrap → request → issuer fulfil → claim on owned local Anvil', async () => {
    const root = process.cwd()
    const work = await mkdtemp(join(tmpdir(),'t59-holder-anvil-'))
    const server = createServer(); await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    const port = (server.address() as {port:number}).port
    await new Promise<void>(resolve=>server.close(()=>resolve()))
    const url = `http://127.0.0.1:${port}`
    const env: NodeJS.ProcessEnv = {NODE_ENV:"test",PATH:`${process.env.HOME}/.foundry/bin:${process.env.PATH}`,HOME:process.env.HOME,TEST_WRAPPER_HOLDER:holder,TEST_WRAPPER_BROADCAST:'false'}
    const anvil = spawn(`${process.env.HOME}/.foundry/bin/anvil`,['--host','127.0.0.1','--port',String(port),'--chain-id','84532','--auto-impersonate','--silent'],{cwd:work,env,stdio:'ignore'})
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
      await exec('bash',['-c','forge script --offline contracts-v4/script/agentic/DeployTestRwaWrapper.s.sol:DeployTestRwaWrapper --root "$1" --rpc-url "$2" --broadcast --unlocked --sender "$3"','_',work,url,issuer],{cwd:work,env,timeout:180000,maxBuffer:4*1024*1024})
      const deployment = JSON.parse(await readFile(join(work,'broadcast/DeployTestRwaWrapper.s.sol/84532/run-latest.json'),'utf8'))
      const wrapper = deployment.transactions.find((t:{contractName:string})=>t.contractName==='MintwareRwaWrapper').contractAddress as Address
      const token = deployment.transactions.find((t:{contractName:string})=>t.contractName==='TestRwaIssuerToken').contractAddress as Address
      const deploymentReceipt = deployment.receipts.find((r:{contractAddress:string|null})=>r.contractAddress?.toLowerCase()===wrapper.toLowerCase())
      const record = {address:wrapper,underlying:token,holder,issuer,chainId:84532,status:'testnet',deployBlock:Number(BigInt(deploymentReceipt.blockNumber)),monitorFromBlock:Number(BigInt(deploymentReceipt.blockNumber))+1,runtimeCodeHash:keccak256((await client.getCode({address:wrapper}))!),underlyingCodeHash:keccak256((await client.getCode({address:token}))!),deployTx:deploymentReceipt.transactionHash}
      const listing = holderListing('base-test-rwa-wrapper',record)
      if (!listing || listing === 'pending') throw Error('Local deployment missing')
      const wallet = createWalletClient({transport:http(url)})
      const tokenAbi = parseAbi(['function issue(address,uint256)','function setPaused(bool)','function setFrozen(address,bool)'])
      const receipt = async (hash: `0x${string}`) => expect((await client.waitForTransactionReceipt({hash})).status).toBe('success')
      await request('evm_increaseTime',[172800]); await request('evm_mine')
      await receipt(await wallet.writeContract({account:issuer,address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'confirmAddition',args:[holder],chain:null}))
      await receipt(await wallet.writeContract({account:issuer,address:token,abi:tokenAbi,functionName:'issue',args:[holder,100000000n],chain:null}))
      const act = async (action: 'approve'|'mint'|'request'|'claim', amount: bigint) => {
        const before = await readHolderState(client,listing,holder)
        expect(actionBlocker(before,action,amount)).toBeNull()
        const tx = holderTransaction(listing,holder,action,amount)
        await client.simulateContract(tx)
        await receipt(await wallet.writeContract({...tx,chain:null}))
      }
      await act('approve',100000000n); await act('mint',100000000n)
      expect(await readHolderState(client,listing,holder)).toMatchObject({balance:100000000n,underlyingBalance:0n,backingRatio:10000n})
      await act('request',40000000n)
      const pending = await readHolderState(client,listing,holder)
      expect(pending.pending).toBe(40000000n)
      expect(redemptionStatus(pending,listing).message).toContain('underway')
      expect(actionBlocker(pending,'request',1n)).toContain('Request pending')
      await request('evm_increaseTime',[172800]); await request('evm_mine')
      expect(redemptionStatus(await readHolderState(client,listing,holder),listing).message).toContain('Waiting for the issuer')
      // Issuer fulfils part, holder claims that part while the rest stays pending.
      await receipt(await wallet.writeContract({account:issuer,address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'fulfillRedeem',args:[holder,20000000n,20000000n],chain:null}))
      await receipt(await wallet.writeContract({account:issuer,address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'setRequestsPaused',args:[true],chain:null}))
      expect(redemptionStatus(await readHolderState(client,listing,holder),listing).message).toContain('part of')
      await act('claim',20000000n)
      await receipt(await wallet.writeContract({account:issuer,address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'fulfillRedeem',args:[holder,20000000n,20000000n],chain:null}))
      await act('claim',20000000n)
      const final = await readHolderState(client,listing,holder)
      expect(final).toMatchObject({balance:60000000n,underlyingBalance:40000000n,pending:0n,claimable:0n,claimableAssets:0n})
      expect(redemptionStatus(final,listing).message).toContain('Claim completed')
    } finally {
      anvil.kill('SIGTERM')
      await new Promise<void>(resolve=>{if(anvil.exitCode!==null || startupError) resolve();else anvil.once('exit',()=>resolve())})
      await rm(work,{recursive:true,force:true})
    }
},240000)
