import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { z } from 'zod'
import { type Hex, type Address, keccak256, parseAbi, encodeAbiParameters } from 'viem'
import { PackSchema } from '../../lib/agentic/golive/model'
import { verifyBundle } from '../../lib/agentic/golive/verify'
import { rpcClient } from '../../lib/agentic/ops/state'
import { agenticChains } from '../../lib/agentic/chains'
import { json } from '../../lib/agentic/ops/store'
import { BASE, RH, localInput, command } from './golive-support'
export const ReceiptsSchema=z.object({pack:z.string(),receipts:z.array(z.object({id:z.string(),hash:z.string().regex(/^0x[0-9a-fA-F]{64}$/)}).strict()).min(1)}).strict()
export async function verify(path:string) {
  const input=ReceiptsSchema.parse(JSON.parse(await readFile(await localInput(path),'utf8')))
  const pack=PackSchema.parse(JSON.parse(await readFile(await localInput(input.pack),'utf8')))
  if(pack.mode!=='public-read-only')throw Error('public_pack_required')
  if(new Set(input.receipts.map(r=>r.id)).size!==input.receipts.length||new Set(input.receipts.map(r=>r.hash.toLowerCase())).size!==input.receipts.length)throw Error('duplicate_receipt')
  if(input.receipts.length!==pack.bundles.length||pack.bundles.some(b=>!input.receipts.some(r=>r.id===b.id)))throw Error('complete_bundle_receipts_required')
  const verified=[]
  for(const bundle of pack.bundles) {
    const hash=input.receipts.find(r=>r.id===bundle.id)!.hash as Hex
    verified.push(await verifyBundle(bundle,hash,rpcClient(bundle.chainId===84532?BASE:RH)))
  }
  const date=new Date().toISOString().slice(0,10),root=`tmp/t42-verified-${date}-${Date.now()}`
  await mkdir(root,{recursive:true})
  await writeFile(`${root}/verification.json`,json({pack:input.pack,verified})+'\n')
  const deployments=JSON.parse(await readFile('config/deployments.json','utf8'))
  const created=pack.bundles.filter(b=>b.createdAddress)
  const engine=created.find(b=>b.contractName==='MintwareMarketEngine')
  if(engine) {
    const client=rpcClient(BASE),old=deployments.testnet['base-sepolia'].MintwareMarketEngine
    deployments.testnet['base-sepolia'].MintwareMarketEngine_T42_superseded={...old,status:'superseded',note:`${old.note} Superseded by ${engine.createdAddress}; retained for exits.`}
    for(const b of created) {
      const code=await client.getCode({address:b.createdAddress as `0x${string}`})
      if(!code||code==='0x')throw Error('deployment_code_missing')
      deployments.testnet['base-sepolia'][b.contractName==='MintwareMarketEngine'?'MintwareMarketEngine':`T42_${b.id}_${b.contractName}`]={address:b.createdAddress,chainId:b.chainId,status:'testnet',verified:date,runtimeHash:keccak256(code),source:verified.find(v=>v.id===b.id)!.hash,note:'DRAFT from verified receipts; review trust/pool/policy bindings before applying.'}
    }
    const address=engine.createdAddress as Address,block=await client.getBlock()
    const abi=parseAbi(['function owner() view returns(address)','function quoteAsset() view returns(address)','function poolKey() view returns(address,address,uint24,int24,address)','function activated() view returns(bool)',
      'function nonQuoteMark() view returns(address)','function lifecycleModule() view returns(address)','function adapter0() view returns(address)','function adapter1() view returns(address)','function policy() view returns(address)'])
    const read=(functionName:'owner'|'quoteAsset'|'nonQuoteMark'|'lifecycleModule'|'adapter0'|'adapter1'|'policy')=>client.readContract({address,abi,functionName,blockNumber:block.number})
    const [owner,quoteAsset,poolKey,activated,mark,module,adapter0,adapter1,policy]=await Promise.all([read('owner'),read('quoteAsset'),client.readContract({address,abi,functionName:'poolKey',blockNumber:block.number}),client.readContract({address,abi,functionName:'activated',blockNumber:block.number}),read('nonQuoteMark'),read('lifecycleModule'),read('adapter0'),read('adapter1'),read('policy')])
    if(!activated||quoteAsset.toLowerCase()!==agenticChains[84532].marketTrust!.quoteAsset.toLowerCase())throw Error('draft_engine_binding_failed')
    const poolId=keccak256(encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint24'},{type:'int24'},{type:'address'}],poolKey))
    const codeHashes:Record<string,string>={}
    for(const target of [address,mark,module,adapter0,adapter1,policy]) {
      const code=await client.getCode({address:target,blockNumber:block.number});if(!code||code==='0x')throw Error('draft_component_code_missing')
      codeHashes[target.toLowerCase()]=keccak256(code)
    }
    await writeFile(`${root}/deployments.json`,json(deployments)+'\n')
    const admission={chainId:84532,engine:address,kind:'hookless',admittedBy:'PENDING owner review',admittedAt:new Date().toISOString(),note:`Receipt-verified DRAFT; supersedes ${old.address}, retain old exit resolution.`}
    await writeFile(`${root}/admissions-draft.json`,json({status:'requires-review',admission,block:String(block.number),blockHash:block.hash,poolKey,poolId,owner,quoteAsset,mark,module,adapter0,adapter1,policy,codeHashes,
      expectations:{owner,quoteAsset,codeHashes:[codeHashes[address.toLowerCase()]]},supersedes:old.address,exitResolutionRetained:true,required:['review owner-selected governance identities','review market policy and operations thresholds','review before applying registry/admission changes'],receipts:verified})+'\n')
    await writeFile(`${root}/admissions.draft.ts`,`// DRAFT ONLY: replace the active Base admission only after owner review. Retain old exit resolution.\nexport const proposedAdmission = ${json(admission)} as const\n`)

  }
  // Reuse T41 unchanged. It checks currently committed admissions; drafts are not live admission.
  const clean=await command(process.execPath,['scripts/agentic/live-clean-run.mjs'])
  await writeFile(`${root}/clean-run.log`,clean.output)
  console.log(`${root}: receipts verified; drafts not applied. T41 on committed registry: ${clean.ok?'PASS':'FAIL'}.`)
  if(!clean.ok)throw Error('clean_run_failed')
}
