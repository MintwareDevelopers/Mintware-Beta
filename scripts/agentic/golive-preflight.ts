import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { encodeFunctionData, encodeAbiParameters, parseAbi, erc20Abi, formatUnits, type Address, type Hex } from 'viem'
import { registry } from '../../lib/agentic/supervisor/registry'
import { runOnce } from '../../lib/agentic/supervisor/run'
import { project } from '../../lib/agentic/supervisor/inbox'
import { OpsStore, json } from '../../lib/agentic/ops/store'
import { rpcClient } from '../../lib/agentic/ops/state'
import { agenticChains } from '../../lib/agentic/chains'
import { cycle as appraisal } from '../../lib/agentic/appraisal/cycle'
import { ENGINE, HOOK } from '../../lib/agentic/appraisal/policy'
import { abi as appraisalAbi } from '../../lib/agentic/appraisal/state'
import { decodeFunctionData } from 'viem'
import { loadRoles } from './governance'
import { launchedMarketSteps, type Pack, type Bundle, type Step, BundleSchema, PackSchema, ordered, markdown, safeBuilder, decodeRoundTrip } from '../../lib/agentic/golive/model'
import { BASE, command, artifact, requirements, localInput } from './golive-support'
const trust=agenticChains[84532].marketTrust!
export async function marketBundles(plan:any,chainId:84532,expiresAt:number):Promise<Bundle[]> {
  if(!Array.isArray(plan?.transactions)||!plan.transactions.length) throw Error('empty_market_plan')
  return plan.transactions.map((s:any,i:number)=>{
    const t=s.transaction, to=t.to??null, createdAddress=to?undefined:s.contractAddress
    if(t.from?.toLowerCase()!==trust.owner.toLowerCase()) throw Error('unexpected_market_sender')
    const decode=to?decodeRoundTrip(s.function,t.input):`CREATE ${s.contractName}; constructor arguments ${JSON.stringify(s.arguments)}`
    const checks:Bundle['checks']=[{kind:'code',to:to??createdAddress}]
    if(i===plan.transactions.length-1) {
      checks.push({kind:'call',to:trust.engine,data:encodeFunctionData({abi:erc20Abi,functionName:'balanceOf',args:[trust.owner]}),expected:encodeAbiParameters([{type:'uint256'}],[0n])})
    }
    return {id:`new-market-${i}`,chainId,from:t.from,to,data:t.input,value:String(BigInt(t.value??0)),nonce:String(BigInt(t.nonce)),
      decode,source:'scripts/agentic/new-live-price-market.sh dry-run artifact',expected:i===plan.transactions.length-1?'Old owner shares are zero; all prior receipts succeeded. Rerun ops on the new engine before admission.':'Successful exact transaction; target/deployed code exists at receipt block.',
      checks,expiresAt,...(s.contractName?{contractName:s.contractName}:{}),...(createdAddress?{createdAddress}:{})}
  }).map((b:unknown)=>BundleSchema.parse(b))
}
export async function preflight(reportFile?:string):Promise<Pack> {
  await mkdir('tmp',{recursive:true})
  const root=await mkdtemp(resolve('tmp/t42-preflight-')),store=new OpsStore(`${root}/supervisor`)
  const pack:Pack={version:1,createdAt:new Date().toISOString(),mode:'public-read-only',steps:[],bundles:[],inbox:[],funding:null,errors:[]}
  const steps:Step[]=[],expiresAt=Date.now()+900000
  const add=(id:string,market:string,title:string,dependsOn:string[],status:Step['status'],detail:string,bundleIds:string[]=[],evidence:string[]=[])=>steps.push({id,market,title,dependsOn,status,detail,bundleIds,evidence})
  const completed = launchedMarketSteps(registry.find(e => e.id === 'base-engine')!)
  if (completed.length) steps.push(...completed)
  else {
    const sim=await command('bash',['scripts/agentic/new-live-price-market.sh'],{NEW_MARKET_ARTIFACT_DIR:root})
    await writeFile(`${root}/market.log`,sim.output)
    try {
      const required=requirements(sim.output),client=rpcClient(BASE),blockNumber=BigInt(required.block)
      if(await client.getChainId()!==84532)throw Error('wrong_chain')
      const weth=agenticChains[84532].monitorMarket!.tokens[1] as Address
      const [usdcBalance,wethBalance,ethBalance]=await Promise.all([
        client.readContract({address:trust.quoteAsset,abi:erc20Abi,functionName:'balanceOf',args:[trust.owner],blockNumber}),
        client.readContract({address:weth,abi:erc20Abi,functionName:'balanceOf',args:[trust.owner],blockNumber}),client.getBalance({address:trust.owner,blockNumber})])
      const short=(a:bigint,b:bigint)=>a>b?a-b:0n
      const wrap=short(BigInt(required.weth),wethBalance),ethRequired=BigInt(required.gas)+wrap
      pack.funding={...required,owner:trust.owner,usdcToken:trust.quoteAsset,wethToken:weth,usdcBalance:String(usdcBalance),wethBalance:String(wethBalance),ethBalance:String(ethBalance),
        usdcShortfall:String(short(BigInt(required.usdc),usdcBalance)),wrapWei:String(wrap),ethRequired:String(ethRequired),ethShortfall:String(short(ethRequired,ethBalance)),
        usdcFaucet:'https://faucet.circle.com/',ethFaucet:'https://www.alchemy.com/faucets/base-sepolia'}
      add('fund-owner','base-engine','Fund the owner',[],BigInt(pack.funding.usdcShortfall)||BigInt(pack.funding.ethShortfall)?'blocked':'satisfied',`Owner ${trust.owner}: USDC ${formatUnits(usdcBalance,6)} / ${formatUnits(BigInt(required.usdc),6)} required; WETH ${formatUnits(wethBalance,18)} / ${formatUnits(BigInt(required.weth),18)} required; ETH ${formatUnits(ethBalance,18)} / ${formatUnits(ethRequired,18)} required including wrap. Faucet shortfalls: ${formatUnits(BigInt(pack.funding.usdcShortfall),6)} USDC and ${formatUnits(BigInt(pack.funding.ethShortfall),18)} ETH. https://faucet.circle.com/ · https://www.alchemy.com/faucets/base-sepolia`,[],[`${root}/market.log`])
      const wrapIds:string[]=[]
      if(wrap) {
        const abi=parseAbi(['function deposit() payable'])
        const b:Bundle={id:'wrap-weth',chainId:84532,from:trust.owner,to:weth,data:encodeFunctionData({abi,functionName:'deposit'}),value:String(wrap),decode:'deposit()',source:'new-live-price-market.sh exact WETH shortfall',
          expected:`Owner WETH balance equals ${wethBalance+wrap} raw units at receipt block.`,checks:[{kind:'call',to:weth,data:encodeFunctionData({abi:erc20Abi,functionName:'balanceOf',args:[trust.owner]}),expected:encodeAbiParameters([{type:'uint256'}],[wethBalance+wrap])}],expiresAt}
        pack.bundles.push(b);wrapIds.push(b.id)
      }
      add('wrap','base-engine','Wrap the WETH shortfall',['fund-owner'],wrap?'ready':'satisfied',`Wrap exactly ${wrap} wei. Refresh funding and rerun preflight after wrapping; this changes the deployment nonce.`,wrapIds)
    } catch(e) {
      pack.errors.push(`funding: ${String(e).split('\n')[0]}`)
      add('fund-owner','base-engine','Read funding requirements',[],'unavailable','Existing script could not establish current requirements. Inspect the saved log; no amounts inferred.',[],[`${root}/market.log`])
      add('wrap','base-engine','Wrap WETH',['fund-owner'],'blocked','Exact requirement unavailable.')
    }
    if(sim.ok) {
      try {pack.bundles.push(...await marketBundles(await artifact(root),84532,expiresAt))}catch(e){pack.errors.push(`market artifact: ${e}`)}
    }
    const marketIds=pack.bundles.filter(b=>b.id.startsWith('new-market-')).map(b=>b.id)
    add('new-market','base-engine','Deploy and migrate the new market',['wrap'],marketIds.length?'ready':'blocked',
      marketIds.length?'EOA nonce-bound sequence from the existing simulation. CREATE steps require the original EOA script, not a Safe batch. Preserve partial receipts; never blindly replay.':'Rerun the existing market dry run after funding. It refuses before constructing transactions when underfunded; no predicted deployment addresses are supplied.',marketIds,[`${root}/market.log`])
  }
  try {
    await runOnce(registry,{refresh:true},{store})
    pack.inbox=project(await store.entries()).filter(i=>['open','acknowledged'].includes(i.state))
  }catch(e){pack.errors.push(`supervisor: ${e}`)}
  const rh=(await store.entries()).filter(e=>e.kind==='supervisor_skill'&&e.entry==='robinhood-engine'&&e.skill==='ops').at(-1)
  const raw=rh?.evidence as any, decision=raw?.decisions?.[0]
  add('robinhood-depth','robinhood-engine','Check sized Robinhood deployment',[],!decision?'unavailable':decision.routing==='escalate'?'blocked':'satisfied',
    decision?`Existing depth decision: ${json(decision)}. Add external depth only if sizing cannot meet the policy minimum; a quote-budget shortfall is not an LP token quote.`:'Current sizing unavailable; do not assume the prior proof still applies.')
  try {
    if(reportFile) {
      const input=JSON.parse(await readFile(await localInput(reportFile),'utf8'))
      await localInput(resolve(await localInput(reportFile),'..',input.documentRef))
    }
    const result=await appraisal({chainId:84532,engine:ENGINE,store:new OpsStore(`${root}/appraisal`),...(reportFile?{reportFile:await localInput(reportFile)}:{})})
    const prepared=result.outcomes[0].prepared,ids:string[]=[]
    if(prepared) {
      const decoded=decodeFunctionData({abi:appraisalAbi,data:prepared.data})
      const observation=(decoded.args as readonly unknown[])[1] as bigint
      pack.bundles.push({id:'appraisal-update',chainId:84532,from:prepared.from,to:prepared.to,data:prepared.data,value:'0',decode:json(decoded),source:'appraisal/cycle prepared keeper update',expected:`observedAt() = ${observation}; only this next step is authorized.`,checks:[{kind:'call',to:HOOK,data:encodeFunctionData({abi:appraisalAbi,functionName:'observedAt'}),expected:encodeAbiParameters([{type:'uint64'}],[observation])}],expiresAt:Date.parse(prepared.expiresAt)})
      ids.push('appraisal-update')
    }
    add('appraisal','rwa-engine','Register the appraiser public key, then obtain a fresh signed appraisal',[],prepared?'ready':result.decisions[0].routing==='auto'?'satisfied':'blocked',json(result.decisions[0]),ids,['docs/agentic/appraisal-ops.md'])
  }catch(e){pack.errors.push(`appraisal: ${String(e).split('\n')[0]}`);add('appraisal','rwa-engine','Prepare appraisal',[],'unavailable','Appraisal read/preparation failed; no transaction invented.')}
  const roles=await loadRoles()
  const governance=await command('bash',['scripts/agentic/governance-handover.sh'])
  await writeFile(`${root}/governance.log`,governance.output)
  add('governance','all','Choose and verify Safe governance identities',['new-market','appraisal','robinhood-depth'],'blocked',
    `Role identities: ${json(roles.identities)}. Existing governance dry run: ${governance.ok?'simulation succeeded':'unavailable/failed'}. Its disposable signers are not live assignments and it exports no broadcast bundle. Owner must supply reviewed identities and a transaction-producing handover before this step is signable.`,[],[`${root}/governance.log`,'docs/agentic/governance.md'])
  if(!governance.ok)pack.errors.push('governance dry run failed; inspect log')
  add('verify','all','Verify actual receipts and review admission drafts',['governance'],'blocked','Run pnpm agentic:golive --verify receipts.json. Receipt manifest binds each transaction hash to the saved public pack. No configuration is applied.')
  for(const [index,item] of pack.inbox.entries()) if(item.audience==='engineer' && item.type==='escalation') {
    pack.errors.push(`supervisor ${item.scope}: ${item.title}`)
    add(`read-failure-${index}`,String(item.scope),'Resolve the failed live read',[],'unavailable',String(item.title),[],['/app/agentic/inbox'])
  }
  pack.steps=ordered(steps)
  return PackSchema.parse(pack)
}
export async function savePack(pack:Pack) {
  const stem=`docs/agentic/golive/preflight-${pack.createdAt.slice(0,10)}`
  await mkdir('docs/agentic/golive',{recursive:true})
  await mkdir(`${stem}-logs`,{recursive:true})
  for(const step of pack.steps) for(let i=0;i<step.evidence.length;i++) {
    const source=step.evidence[i],name=source.endsWith('/market.log')?'market.log':source.endsWith('/governance.log')?'governance.log':null
    if(name) {
      const target=`${stem}-logs/${name}`
      if(source!==target) await writeFile(target,await readFile(await localInput(source),'utf8'))
      step.evidence[i]=target
    }
  }
  await writeFile(`${stem}.json`,json(pack)+'\n');await writeFile(`${stem}.md`,markdown(pack))
  await mkdir(`${stem}-bundles`,{recursive:true})
  for(const bundle of pack.bundles) {
    const {supported,...safe}=safeBuilder(bundle)
    await writeFile(`${stem}-bundles/${bundle.id}.${supported?'safe':'unsupported'}.json`,json(safe)+'\n')
  }
  return stem
}
