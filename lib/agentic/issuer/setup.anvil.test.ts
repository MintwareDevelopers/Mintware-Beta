import { it, expect } from 'vitest'
import { mkdtemp, readFile, cp, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { createPublicClient, createWalletClient, http, parseAbi, keccak256, type Address, type Hex } from 'viem'
import { checkIssuerAsset, issuerDeployment } from './setup'
import { admissionFixture } from './fixtures'
import { RWA_WRAPPER_ABI } from '@/lib/web3/artifacts/mintwareRwaWrapper'
import { RWA_WRAPPER_CREATION_CODE } from '@/lib/web3/artifacts/mintwareRwaWrapperCreation'
const issuer = `0x${'1'.repeat(40)}` as Address
it.skipIf(process.env.AGENTIC_ISSUER_ANVIL !== 'true')('deploys through the page builder as an impersonated issuer, then wraps once on local Anvil', async () => {
  const root=process.cwd(), work=await mkdtemp(join(tmpdir(),'t58-issuer-'))
  const server=createServer(); await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  const port=(server.address() as {port:number}).port; await new Promise<void>(r=>server.close(()=>r()))
  const env: NodeJS.ProcessEnv={PATH:`${process.env.HOME}/.foundry/bin:${process.env.PATH}`,HOME:process.env.HOME,NODE_ENV:'test'}
  const anvil=spawn(`${process.env.HOME}/.foundry/bin/anvil`,['--host','127.0.0.1','--port',String(port),'--chain-id','84532','--auto-impersonate','--silent'],{cwd:work,env,stdio:'ignore'})
  let startupError:Error|undefined;anvil.on('error',e=>{startupError=e})
  try {
    const url=`http://127.0.0.1:${port}`
    const client=createPublicClient({transport:http(url,{retryCount:0,timeout:2000})})
    const wallet=createWalletClient({transport:http(url)})
    const request=(method:string,params:unknown[]=[])=>client.request({method,params} as never)
    for(let i=0;;i++) {if(startupError) throw startupError;try{await client.getChainId();break}catch{if(i>100)throw Error('Anvil unavailable');await new Promise(r=>setTimeout(r,100))}}
    await request('anvil_setBalance',[issuer,'0x56BC75E2D63100000'])
    await cp(join(root,'foundry.toml'),join(work,'foundry.toml'));await symlink(join(root,'contracts-v4'),join(work,'contracts-v4'))
    // Offline compiler; isolated cwd prevents Foundry from loading repository .env files.
    await promisify(execFile)('forge',['build','--offline','contracts-v4/script/agentic/DeployTestRwaWrapper.s.sol','--root',work,'--out',join(work,'out'),'--cache-path',join(work,'cache')],{cwd:work,env,timeout:180000,maxBuffer:4*1024*1024})
    const wrapperArtifact=JSON.parse(await readFile(join(work,'out/MintwareRwaWrapper.sol/MintwareRwaWrapper.json'),'utf8'))
    expect(RWA_WRAPPER_CREATION_CODE).toBe(wrapperArtifact.bytecode.object)
    const tokenArtifact=JSON.parse(await readFile(join(work,'out/DeployTestRwaWrapper.s.sol/TestRwaIssuerToken.json'),'utf8'))
    const receipt=async(hash:Hex)=>{const r=await client.waitForTransactionReceipt({hash});expect(r.status).toBe('success');return r}
    const token=(await receipt(await wallet.deployContract({account:issuer,chain:null,abi:tokenArtifact.abi,bytecode:tokenArtifact.bytecode.object,args:[issuer]}))).contractAddress!
    const tokenAbi=parseAbi(['function setEligible(address,bool)','function issue(address,uint256)','function approve(address,uint256) returns (bool)'])
    const writeToken=async(functionName:'setEligible'|'issue'|'approve',args:readonly unknown[])=>receipt(await wallet.writeContract({account:issuer,chain:null,address:token,abi:tokenAbi,functionName,args} as never))
    await writeToken('setEligible',[issuer,true])
    const {admission}=await admissionFixture()
    admission.underlying=token;admission.constructor[0]=token
    admission.runtimeCodeHash=keccak256((await client.getCode({address:token}))!)
    // Reviewed test issuer has eligibility and rebase views, but no transfer selector.
    admission.constructor[5].transferSelector='0x00000000'
    const report=await checkIssuerAsset(client,token,issuer,admission)
    expect(report.passed).toBe(true)
    const tx=issuerDeployment(admission,report,issuer,{noticeHours:'48',feeSink:issuer})
    await client.estimateGas({account:issuer,data:tx.data})
    const deployed=await receipt(await wallet.sendTransaction({account:issuer,chain:null,data:tx.data}))
    const wrapper=deployed.contractAddress!
    expect(await client.readContract({address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'issuer'})).toBe(issuer)
    expect(await client.readContract({address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'redemptionMode'})).toBe(1)
    expect(await client.readContract({address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'feeSink'})).toBe(issuer)
    await writeToken('setEligible',[wrapper,true]);await writeToken('issue',[issuer,1000000n])
    await receipt(await wallet.writeContract({account:issuer,chain:null,address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'proposeAddition',args:[issuer]}))
    await request('evm_increaseTime',[172800]);await request('evm_mine')
    await receipt(await wallet.writeContract({account:issuer,chain:null,address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'confirmAddition',args:[issuer]}))
    await writeToken('approve',[wrapper,1000000n])
    await receipt(await wallet.writeContract({account:issuer,chain:null,address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'deposit',args:[1000000n,issuer]}))
    expect(await client.readContract({address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'balanceOf',args:[issuer]})).toBe(1000000n)
    expect(await client.readContract({address:wrapper,abi:RWA_WRAPPER_ABI,functionName:'totalBacking'})).toBe(1000000n)
  } finally {
    anvil.kill('SIGTERM');await new Promise<void>(r=>{if(anvil.exitCode!==null || startupError)r();else anvil.once('exit',()=>r())})
    await rm(work,{recursive:true,force:true})
  }
},240000)
