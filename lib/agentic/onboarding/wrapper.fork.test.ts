import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWalletClient, toFunctionSelector, type Address, type Abi, type Hex } from 'viem'
import { runSkill } from '../supervisor/adapters'
import { registry } from '../supervisor/registry'
import { reconcile, project } from '../supervisor/inbox'
import { OpsStore } from '../ops/store'
import { startFork, ForkUnavailable, forge } from '../demo/runtime'

it.skipIf(process.env.AGENTIC_WRAPPER_FORK !== 'true')('T28 local Base Sepolia wrapper proof', async context => {
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  try {
    fork = await startFork('https://base-sepolia-rpc.publicnode.com', 69975289)
    const { stdout } = await promisify(execFile)('bash', ['-c', '"$1" test --offline --threads 1 --match-path contracts-v4/test/fork/AgenticRwaWrapper.t.sol -vv', 't28', forge], {
      env: {...process.env, T28_LOCAL_FORK_URL:fork.url.replace(/\/$/, '')}, timeout:240000, maxBuffer:8*1024*1024,
    })
    expect(stdout).toContain('[PASS] testForkMarketPracticeProof()')
    expect(stdout).toContain('18 tests passed, 0 failed, 0 skipped')
    // Actual local RPC transactions prove monitor -> supervisor inbox, in addition to Forge's EVM proof.
    if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(fork.url) || await fork.client.getChainId() !== 31337) throw Error('owned local fork required')
    const wallet = createWalletClient({transport:fork.transport})
    const [issuer, holder, receiver, sink] = await wallet.getAddresses()
    const artifact = async (file:string, name:string) => JSON.parse(await readFile(`contracts-v4/out/${file}/${name}.json`,'utf8')) as {abi:Abi;bytecode:{object:Hex}}
    const tokenArtifact = await artifact('MintwareRwaWrapper.t.sol','WrapperIssuerFixture')
    const wrapperArtifact = await artifact('MintwareRwaWrapper.sol','MintwareRwaWrapper')
    const receipt = async (hash:Hex) => {
      const r = await fork!.client.waitForTransactionReceipt({hash})
      expect(r.status).toBe('success'); return r
    }
    const deploy = async (a:typeof tokenArtifact,args:unknown[]) => (await receipt(await wallet.deployContract({abi:a.abi,bytecode:a.bytecode.object,args,account:issuer,chain:null}))).contractAddress!
    const token = await deploy(tokenArtifact,[])
    const wrapper = await deploy(wrapperArtifact,[token,issuer,toFunctionSelector('pauseStatus()'),toFunctionSelector('frozen(address)'),false,
      {expectedNonRebasing:true,feeSink:sink,verifiedSelector:toFunctionSelector('eligible(address)'),transferSelector:'0x00000000',rebaseSelector:toFunctionSelector('isRebasing()')},0])
    const send = async (address:Address,abi:Abi,functionName:string,args:unknown[],account = issuer) => receipt(await wallet.writeContract({address,abi,functionName,args,account,chain:null}))
    for (const who of [wrapper,issuer,receiver]) await send(token,tokenArtifact.abi,'setEligible',[who])
    await send(wrapper,wrapperArtifact.abi,'proposeAddition',[issuer])
    await fork.client.request({method:'evm_increaseTime' as never,params:[172800] as never})
    await fork.client.request({method:'evm_mine' as never})
    await send(wrapper,wrapperArtifact.abi,'confirmAddition',[issuer])
    const fromBlock = String(await fork.client.getBlockNumber({cacheTime:0}))
    await send(token,tokenArtifact.abi,'issue',[issuer,1000n])
    await send(token,tokenArtifact.abi,'approve',[wrapper,1000n])
    await send(wrapper,wrapperArtifact.abi,'deposit',[1000n,holder])
    await send(wrapper,wrapperArtifact.abi,'redeem',[200n,receiver,holder],holder)
    await send(token,tokenArtifact.abi,'seize',[wrapper,200n])
    await send(wrapper,wrapperArtifact.abi,'redeem',[400n,receiver,holder],holder)
    await send(wrapper,wrapperArtifact.abi,'redeem',[400n,receiver,holder],holder)
    expect(await fork.client.readContract({address:token,abi:tokenArtifact.abi,functionName:'balanceOf',args:[receiver]})).toBe(800n)
    await send(token,tokenArtifact.abi,'setFrozen',[wrapper,true])
    const root = await mkdtemp(join(tmpdir(),'t281-inbox-'))
    try {
      const entry = registry.find(e => e.chainId === 84532 && e.skills.some(s => s.name === 'monitor'))!
      const result = await runSkill(entry,'monitor',{root,fork:fork.url,wrappers:[{wrapper,underlying:token,accounts:[issuer],fromBlock}]})
      const finding = (result.evidence as {findings:{severity:string;subject:{id:string};values:{changes:string[];wrapper:{rebaseDetected:boolean}}}[]}).findings.find(f => f.subject.id === wrapper)!
      expect(finding.severity).toBe('critical')
      expect(finding.values.changes).toContain('underlying_frozen')
      expect(finding.values.wrapper.rebaseDetected).toBe(false)
      const store = new OpsStore(root)
      await reconcile(store,`${entry.id}:monitor`,result.conditions,Date.now(),result.complete)
      const items = project(await store.entries())
      expect(items.some(i => i.audience === 'issuer' && i.title.includes('underlying_frozen') && i.blocking)).toBe(true)
    } finally { await rm(root,{recursive:true,force:true}) }
  } catch (error) {
    if (error instanceof ForkUnavailable) { context.skip(`not run in sandbox: ${error.message}`); return }
    throw error
  } finally { await fork?.close() }
}, 300000)
