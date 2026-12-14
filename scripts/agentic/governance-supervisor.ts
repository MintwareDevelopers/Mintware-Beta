#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { runOnce, supervisorStore } from '../../lib/agentic/supervisor/run'
import { registry } from '../../lib/agentic/supervisor/registry'
import { rpcClient } from '../../lib/agentic/ops/state'
import { agenticChains } from '../../lib/agentic/chains'
import { loadRoles, governanceRunner, safeTransaction, inspectRoles } from './governance'
import type { Address, Hex } from 'viem'
import { reconcile } from '../../lib/agentic/supervisor/inbox'
export async function main(args=process.argv.slice(2)) {
  const map=await loadRoles()
  if(args.length===1 && args[0]==='--once') {
    const store=supervisorStore()
    // Include mapped hook/Earn/policy/etc. even when they have no scheduled skill entry.
    for(const row of map.contracts.filter(r=>r.address)) {
      const template=registry.find(e=>e.chainId===row.chainId)!
      const entry={...template,id:`governance-${row.id.replace(/[^a-zA-Z0-9-]/g,'-')}`,address:row.address!}
      const client=rpcClient(agenticChains[row.chainId].rpcUrl)
      const scope=`${entry.id}:roles`
      try {
        if(await client.getChainId()!==row.chainId) throw Error('chain mismatch')
        const result=await inspectRoles(client,entry,map)
        await reconcile(store,scope,result.conditions,Date.now(),!result.blocked)
      } catch {
        await reconcile(store,scope,[{key:'roles:unavailable',audience:'owner_signer',recipient:entry.owners.owner_signer,type:'escalation',title:`Role audit unavailable: ${row.id}`,evidence:['config/agentic/roles.json']}],Date.now(),false)
      }
    }
    const result=await runOnce(registry,{}, {store,runner:governanceRunner(map,e=>rpcClient(agenticChains[e.chainId].rpcUrl))})
    console.log(JSON.stringify(result,null,2));return
  }
  if(args.length===2 && args[0]==='--prepare') {
    const tx=JSON.parse(await readFile(args[1],'utf8')) as {chainId:number;to:Address;data:Hex;value:number}
    if(![84532,46630].includes(tx.chainId) || !map.contracts.some(r=>r.chainId===tx.chainId && r.address?.toLowerCase()===tx.to.toLowerCase())) throw Error('reviewed testnet target required')
    const safe=map.identities.governanceSafe as Address|null
    if(!safe) throw Error('governance Safe unassigned; owner review required')
    const client=rpcClient(agenticChains[tx.chainId].rpcUrl)
    if(await client.getChainId()!==tx.chainId) throw Error('chain mismatch')
    const block=await client.getBlock()
    const prepared=await safeTransaction(client,safe,tx,block.number)
    await client.call({account:safe,to:tx.to,data:tx.data,value:0n,blockNumber:block.number})
    console.log(JSON.stringify({chainId:tx.chainId,block:String(block.number),blockHash:block.hash,expiresAt:new Date(Date.now()+900000).toISOString(),...prepared},null,2));return
  }
  throw Error('Usage: governance-supervisor.ts --once | --prepare transaction.json (read-only; no broadcast)')
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main().catch(e=>{console.error(e);process.exitCode=1})
