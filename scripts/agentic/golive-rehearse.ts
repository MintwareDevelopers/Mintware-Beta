import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { encodeAbiParameters, erc20Abi, keccak256, toHex, type Address, type Hex } from 'viem'
import { startFork, ForkUnavailable } from '../../lib/agentic/demo/runtime'
import { agenticChains, assertLocalForkRpc, type AgenticChain } from '../../lib/agentic/chains'
import { rpcClient, readSnapshot } from '../../lib/agentic/ops/state'
import { cycle as ops } from '../../lib/agentic/ops/cycle'
import { cycle as appraisal } from '../../lib/agentic/appraisal/cycle'
import { readSnapshot as appraisalSnapshot } from '../../lib/agentic/appraisal/state'
import { ENGINE } from '../../lib/agentic/appraisal/policy'
import { priceWad } from '../../lib/agentic/appraisal/report'
import { signedReport, fixturePolicy } from '../../evals/agentic/appraisal/fixtures'
import { marketAdmissions, newLivePriceForkAdmission, type MarketAdmission } from '../../lib/agentic/admissions'
import policies from '../../config/agentic/ops-policy.json'
import { policyFor } from '../../lib/agentic/ops/policy'
import { OpsStore, json } from '../../lib/agentic/ops/store'
import { registry } from '../../lib/agentic/supervisor/registry'
import { runOnce } from '../../lib/agentic/supervisor/run'
import { runSkill, normalize, type Runner } from '../../lib/agentic/supervisor/adapters'
import { readReport } from '../../lib/agentic/servicing/report'
import { servicingProcess } from '../../lib/agentic/supervisor/servicing-worker'
import { servicingResult } from '../../lib/agentic/servicing/service'
import { project } from '../../lib/agentic/supervisor/inbox'
import { BASE, RH, command, requirements, artifact, environment } from './golive-support'
import { marketBundles } from './golive-preflight'
import { verifyBundle } from '../../lib/agentic/golive/verify'
/** CLI/test only. No page may import this module or its disposable appraisal fixture signer. */
export async function rehearse() {
  await mkdir('tmp',{recursive:true});await mkdir('docs/agentic/golive',{recursive:true})
  const root=await mkdtemp(resolve('tmp/t42-rehearsal-')),date=new Date().toISOString().slice(0,10),file=`docs/agentic/golive/rehearsal-${date}.md`
  const forks:Awaited<ReturnType<typeof startFork>>[]=[],receipts:unknown[]=[]
  let before:unknown[]=[],after:unknown[]=[],status='failed',reason='',engine:Address|undefined
  const originalChain=agenticChains[84532],originalAdmissions=marketAdmissions[84532]
  const policy=policyFor(31337,newLivePriceForkAdmission.engine)!
  const store=new OpsStore(`${root}/supervisor`)
  try {
    for(const [chainId,rpc] of [[84532,BASE],[46630,RH]] as const) {
      let block:bigint
      try {block=await rpcClient(chainId).getBlockNumber()}catch(e){throw new ForkUnavailable(`not run in sandbox: upstream read unavailable: ${String(e).split('\n')[0]}`)}
      forks.push(await startFork(rpc,Number(block)))
    }
    const [base,rh]=forks
    const request=async(fork:typeof base,method:string,params:unknown[])=>{
      assertLocalForkRpc(fork.url)
      if(await fork.client.getChainId()!==31337||!String(await fork.client.request({method:'web3_clientVersion'})).toLowerCase().includes('anvil'))throw Error('local_anvil_required')
      return fork.client.request({method:method as never,params:params as never})
    }
    const send=async(fork:typeof base,from:Address,to:Address|null,data:Hex,value='0',nonce?:string)=>{
      await request(fork,'anvil_setBalance',[from,toHex(100n*10n**18n)])
      await request(fork,'anvil_impersonateAccount',[from])
      try {
        const hash=await request(fork,'eth_sendTransaction',[{from,...(to?{to}:{}),data,value:toHex(BigInt(value)),...(nonce===undefined?{}:{nonce:toHex(BigInt(nonce))}),gas:'0x1c9c380'}]) as Hex
        const receipt=await fork.client.waitForTransactionReceipt({hash})
        if(receipt.status!=='success')throw Error('rehearsal_transaction_reverted')
        receipts.push({hash,sourceChainId:fork===base?84532:46630,executionChainId:31337,block:String(receipt.blockNumber),from,to});return hash
      }finally{await request(fork,'anvil_stopImpersonatingAccount',[from])}
    }
    // Robinhood's upstream Arbitrum header needs a local child execution header.
    await request(rh,'evm_mine',[])
    const starts = new Map([[base.url,await base.client.getBlockNumber()],[rh.url,await rh.client.getBlockNumber()]])
    // Use the ordinary supervisor orchestration and normalizers with chain-specific loopback readers.
    // Servicing scans the actual rehearsal block window, not an invented week of history.
    const runner:Runner=async(entry,skill,options)=>{
      const fork=entry.chainId===46630?rh:base
      if(skill==='ops')return normalize(entry,skill,await ops({chainId:entry.chainId,engine:(entry.id==='base-engine'&&engine?engine:entry.address) as Address,fork:fork.url,store:new OpsStore(`${root}/skills/${entry.id}`),findings:[]}))
      if(skill==='servicing') {
        if(entry.kind==='rwa') {
          const trust=entry.expectations!
          return servicingProcess(['--import','tsx','scripts/agentic/golive-rwa-servicing.ts',JSON.stringify({fork:fork.url,root,fromBlock:String(starts.get(fork.url))})],15000,environment({
            MARKET_ENGINE_QUOTE_ASSET_84532:trust.quoteAsset,MARKET_ENGINE_OWNER_84532:trust.owner,
            MARKET_ENGINE_CODEHASHES_84532:'',MARKET_OWNED_ENGINE_CODEHASHES_84532:trust.codeHashes.join(','),
          }))
        }
        const localEntry=entry.id==='base-engine'&&engine?{...entry,address:engine}:entry
        return servicingResult(localEntry,await readReport({entry:localEntry,client:fork.client,fork:fork.url,fromBlock:starts.get(fork.url)!,journal:await store.entries()}))
      }
      if(skill==='monitor'&&entry.chainId===46630) {
        // ops snapshot already runs pinned admission/price checks on Robinhood's local fork.
        const s=await readSnapshot(46630,entry.address as Address,{fork:rh.url,findings:[]})
        if(s.errors.length)throw Error(json(s.errors))
        return {conditions:[],decisions:1,automatic:1,complete:true,evidence:s}
      }
      return runSkill(entry,skill,{...options,fork:base.url,executeLocal:false})
    }
    await runOnce(registry,{refresh:true},{store,runner});before=project(await store.entries()).filter(i=>['open','acknowledged'].includes(i.state))
    const owner=originalChain.marketTrust!.owner,tokens=originalChain.monitorMarket!.tokens as Address[]
    const env={BASE_SEPOLIA_RPC_URL:base.url,NEW_MARKET_ARTIFACT_DIR:root}
    const initial=await command('bash',['scripts/agentic/new-live-price-market.sh'],env)
    const required=requirements(initial.output)
    // Existing fork proof's balance-slot discovery; only token funding, no feeds/code/price overrides.
    for(const [token,amount] of [[tokens[0],BigInt(required.usdc)],[tokens[1],BigInt(required.weth)]] as const) {
      let funded=false
      for(let slot=0;slot<64;slot++) {
        const key=keccak256(encodeAbiParameters([{type:'address'},{type:'uint256'}],[owner,BigInt(slot)])),previous=await base.client.getStorageAt({address:token,slot:key})??toHex(0,{size:32})
        await request(base,'anvil_setStorageAt',[token,key,toHex(amount,{size:32})])
        if(await base.client.readContract({address:token,abi:erc20Abi,functionName:'balanceOf',args:[owner]})===amount){funded=true;break}
        await request(base,'anvil_setStorageAt',[token,key,previous])
      }
      if(!funded)throw Error('funding_layout_unavailable')
    }
    await request(base,'anvil_setBalance',[owner,toHex(100n*10n**18n)]);await request(base,'evm_mine',[])
    const simulation=await command('bash',['scripts/agentic/new-live-price-market.sh'],env)
    await writeFile(`${root}/market.log`,simulation.output)
    if(!simulation.ok)throw Error('market_simulation_failed')
    const bundles=await marketBundles(await artifact(root),84532,Date.now()+900000)
    await writeFile(`${root}/bundles.json`,json({mode:'local-rehearsal',executionChainId:31337,bundles})+'\n')
    for(const b of bundles) {
      const hash=await send(base,b.from as Address,b.to as Address|null,b.data as Hex,b.value,b.nonce)
      await verifyBundle(b,hash,base.client,true)
    }
    engine=bundles.find(b=>b.contractName==='MintwareMarketEngine'&&b.createdAddress)!.createdAddress as Address
    const {abi}=await import('../../lib/agentic/ops/state')
    const poolKey=await base.client.readContract({address:engine,abi,functionName:'poolKey'})
    const poolId=keccak256(encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint24'},{type:'int24'},{type:'address'}],poolKey)),codeHash=keccak256((await base.client.getCode({address:engine}))!)
    ;(agenticChains as Record<number,AgenticChain>)[84532]={...originalChain,marketTrust:{...originalChain.marketTrust!,engine,codeHashes:[codeHash]},monitorMarket:{...originalChain.monitorMarket!,poolId,codeHash}}
    ;(marketAdmissions as Record<number,readonly MarketAdmission[]>)[84532]=[{...newLivePriceForkAdmission,engine}]
    ;(policies as Record<string,typeof policy>)[`84532:${engine.toLowerCase()}`]=policy
    // Appraisal fixture is intentionally local-only. Public preflight never manufactures a report.
    const s=await appraisalSnapshot(84532,ENGINE,{fork:base.url})
    const report=signedReport(String(priceWad(s.appraisalTick,s.assetDecimals,s.quoteDecimals,s.quoteIsCurrency0)/10n**BigInt(18-s.quoteDecimals)),s.timestamp)
    const update=await appraisal({chainId:84532,engine:ENGINE,fork:base.url,store:new OpsStore(`${root}/appraisal`)},{policy:fixturePolicy,snapshot:s,client:base.client,report})
    const tx=update.outcomes[0].prepared;if(!tx)throw Error('appraisal_not_prepared')
    await send(base,tx.from,tx.to,tx.data)
    if(!(await appraisalSnapshot(84532,ENGINE,{fork:base.url})).fresh)throw Error('appraisal_not_fresh')
    for(const [chainId,target,fork] of [[84532,engine,base],[46630,registry[1].address,rh]] as const) {
      const result=await ops({chainId,engine:target as Address,fork:fork.url,executeLocal:true,store:new OpsStore(`${root}/execute-${chainId}`),findings:[]})
      const prepared=result.outcomes[0]?.prepared
      if(prepared)await send(fork,prepared.from,prepared.to,prepared.data)
      else if(result.decisions.some(d=>d.routing==='escalate'))throw Error(`ops_blocked:${json(result.decisions)}`)
    }
    // Bind the new local admission to the same task/recipient identity. Runtime checks use
    // the fresh code hash above; no public admission or registry file is written.
    const localEntries=registry.map(e=>e.id==='base-engine'?{...e,address:engine!}:e)
    await runOnce(localEntries,{refresh:true},{store,runner});after=project(await store.entries()).filter(i=>['open','acknowledged'].includes(i.state))
    // Reuse T29's simulation; it cannot supply an executable live handover with unassigned identities.
    const gov=await command('bash',['scripts/agentic/governance-handover.sh'],{BASE_SEPOLIA_RPC_URL:base.url})
    await writeFile(`${root}/governance.log`,gov.output)
    if(!gov.ok)throw Error('governance_simulation_failed')
    const escalations=(after as {type:string}[]).filter(i=>i.type==='escalation')
    status=escalations.length?'failed':'blocked';reason=`Executed market migration, fixture appraisal and sized ops on two owned loopback forks. ${escalations.length} supervisor escalations remain. Integrated signable Safe handover is unavailable: T29 uses disposable simulation signers, and live roles are unassigned. This is NOT a full T42 acceptance pass.`
  }catch(e){status=e instanceof ForkUnavailable?'not run in sandbox':'failed';reason=String(e)}
  finally {
    for(const fork of forks.reverse())await fork.close()
    ;(agenticChains as Record<number,AgenticChain>)[84532]=originalChain
    ;(marketAdmissions as Record<number,readonly MarketAdmission[]>)[84532]=originalAdmissions
    if(engine)delete (policies as Record<string,unknown>)[`84532:${engine.toLowerCase()}`]
    const result=json({status,reason,before,after,receipts})+'\n'
    await writeFile(`${root}/result.json`,result)
    await writeFile(`docs/agentic/golive/rehearsal-${date}.json`,result)
    await writeFile(file,`# T42 fork rehearsal — ${date}\n\nStatus: **${status}**.\n\n${reason}\n\nEvidence: rehearsal-${date}.json (committed report); ${root}/result.json (local working copy)\n\nOnly local 127.0.0.1 sends; all owned forks stopped. Fixture appraisal is not a live signed valuation.\n\n## Inbox before\n\n\`\`\`json\n${json(before)}\n\`\`\`\n\n## Inbox after\n\n\`\`\`json\n${json(after)}\n\`\`\`\n`)
  }
  return {status,reason,file}
}
