#!/usr/bin/env node
// Read-only inventory audit. No wallets, keys, eth_send* or arbitrary RPC methods.
import {readFile,writeFile} from 'node:fs/promises'
import {createPublicClient,http,parseAbi} from 'viem'
if(process.argv.length!==2) throw Error('No arguments accepted')
const deployments=JSON.parse(await readFile('config/deployments.json','utf8'))
const roles=JSON.parse(await readFile('config/agentic/roles.json','utf8'))
const abi=parseAbi(['function owner() view returns(address)','function guardian() view returns(address)','function keeper() view returns(address)','function issuer() view returns(address)','function feeSink() view returns(address)'])
const endpoints={'base-sepolia':[84532,'https://base-sepolia-rpc.publicnode.com'],'robinhood-testnet':[46630,'https://rpc.testnet.chain.robinhood.com']}
const lines=['# T29 role audit','',`Read-only attempt: ${new Date().toISOString()}. Source inventory: config/deployments.json.`, '',
'Unavailable calls are not evidence of an EOA or absent role. Deprecated/superseded deployments are listed for completeness. Intended owner = 2-of-3 governance Safe, keeper = operator, guardian = independent pause key, fee recipient = treasury Safe where supported. Identity assignments remain unresolved in roles.json.','',
'| Network / contract | Address | Block | Observed roles |','| --- | --- | --- | --- |']
const records=[]
for(const [network,entries] of Object.entries(deployments.testnet)) {
 const endpoint=endpoints[network]; if(!endpoint) continue
 const client=createPublicClient({transport:http(endpoint[1],{timeout:5000,retryCount:0,fetchOptions:{redirect:'error'}})})
 let block,unavailable
 try {if(await client.getChainId()!==endpoint[0]) throw Error('chain mismatch');block=await client.getBlock()}catch(error){unavailable=String(error.shortMessage??error.message).split('\n')[0]}
 for(const [name,e] of Object.entries(entries)) {
  const observed={}
  if(block && /^0x[\da-fA-F]{40}$/.test(e.address??'')) {
   try {
    const code=await client.getCode({address:e.address,blockNumber:block.number})
    if(!code || code==='0x') observed.code='absent'
    else await Promise.all(['owner','keeper','guardian','issuer','feeSink'].map(async functionName=>{
      try {
       const value=await client.readContract({address:e.address,abi,functionName,blockNumber:block.number})
       const code=await client.getCode({address:value,blockNumber:block.number})
       observed[functionName]=`${value} (${!code || code==='0x'?'no code':'contract'})`
      }catch{observed[functionName]='unavailable / unsupported'}
    }))
   }catch{observed.read='unavailable'}
  }
  records.push({network,name,...e,block:block?String(block.number):null,blockHash:block?.hash??null,observed,error:unavailable??null})
  lines.push(`| ${network} / ${name} (${e.status}) | ${e.address??'unrecorded'} | ${block?.number??'unavailable'} | ${unavailable?`RPC unavailable: ${unavailable}`:Object.entries(observed).map(([k,v])=>`${k}: ${v}`).join('; ')} |`)
 }
}
lines.push('','## Planned and unsupported roles','')
for(const r of roles.contracts.filter(r=>r.status==='planned')) lines.push(`- ${r.id}: no deployed address recorded; live roles cannot be audited.`)
lines.push('','Repository deployment notes describe the engine owner/guardian as 0x9c646C48a302f4725450669f1218d3FDb3e933AD. Those notes are historical evidence, not a substitute for successful live reads. The existing treasury example already names a Safe; do not generalize the single-EOA observation to every contract.', '',
'Engine/hook guardians rotate immediately (no timelock). Multi-venue keeper is immediate. Wrapper authority is issuer, with a 48-hour handover and immutable feeSink. Earn has no independent keeper/guardian. Gateway uses AccessControl grants/revocations, not Ownable. Legacy engines may not expose the new policy/keeper ABI. No source changes are made to hide these gaps.','')
await writeFile('docs/agentic/roles-audit.md',lines.join('\n'))
await writeFile('docs/agentic/roles-audit.json',JSON.stringify(records,null,2)+'\n')
console.log(`Recorded ${records.length} contracts; successful chain snapshots: ${new Set(records.filter(r=>r.block).map(r=>r.network)).size}`)
