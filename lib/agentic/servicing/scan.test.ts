import { it, expect, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { PublicClient } from 'viem'
import { registry } from '../supervisor/registry'
import { scanEvents, LOG_CHUNK_BLOCKS } from './scan'

it('checkpoints only complete engine+hook chunks; resumes failures, trims rolling windows and resets on reorg/backfill',async()=>{
  const root=await mkdtemp(join(tmpdir(),'scan-')),file=join(root,'cache.json'),entry=registry[2]
  const getBlock=vi.fn(async()=>({hash:'canonical'}))
  const ranges:{fromBlock:bigint;toBlock:bigint}[]=[]
  let fail=true
  const getContractEvents=vi.fn(async (range:{fromBlock:bigint;toBlock:bigint;address:string})=>{
    ranges.push(range)
    if (fail && range.fromBlock===2000n && range.address===entry.hook) throw Error('hook_unavailable')
    return [{eventName:range.address===entry.hook?'AppraisalPosted':'Paused',args:{},removed:false,blockNumber:range.fromBlock,blockHash:'canonical',transactionHash:`tx-${range.fromBlock}`,logIndex:0}]
  })
  const client={getBlock,getContractEvents} as unknown as PublicClient
  try {
    await expect(scanEvents(client,entry,0n,4000n,file)).rejects.toThrow('hook_unavailable')
    expect(JSON.parse(await readFile(file,'utf8')).through).toBe('1999')
    fail=false;ranges.length=0
    const events=await scanEvents(client,entry,0n,4000n,file)
    expect(ranges.every(r=>r.fromBlock>=2000n && r.toBlock-r.fromBlock<LOG_CHUNK_BLOCKS)).toBe(true)
    expect(events).toHaveLength(6)
    expect(new Set(events.map(e=>`${e.citation.address}:${e.citation.block}`)).size).toBe(6)
    ranges.length=0
    const rolled=await scanEvents(client,entry,2000n,4001n,file)
    expect(ranges.every(r=>r.fromBlock===4001n)).toBe(true)
    expect(rolled.every(e=>BigInt(e.citation.block)>=2000n)).toBe(true)
    ranges.length=0
    await scanEvents(client,entry,0n,4001n,file)
    expect(ranges[0].fromBlock).toBe(0n) // Earlier window cannot use truncated coverage.
    ranges.length=0;getBlock.mockResolvedValue({hash:'reorg'})
    await scanEvents(client,entry,0n,4001n,file)
    expect(ranges[0].fromBlock).toBe(0n)
    ranges.length=0
    await scanEvents(client,entry,0n,1000n,file)
    expect(ranges[0]).toMatchObject({fromBlock:0n,toBlock:1000n}) // Fork reset.
  } finally {await rm(root,{recursive:true,force:true})}
})
it('does not bless mixed history when an earlier completed chunk reorgs mid-scan',async()=>{
  const root=await mkdtemp(join(tmpdir(),'scan-reorg-')),file=join(root,'cache.json')
  let reorg=false
  const client={
    getBlock:async({blockNumber}:{blockNumber:bigint})=>({hash:reorg && blockNumber===1999n?'changed':'original'}),
    getContractEvents:async({fromBlock}:{fromBlock:bigint})=>{if(fromBlock===2000n)reorg=true;return []},
  } as unknown as PublicClient
  try {
    await expect(scanEvents(client,registry[0],0n,3000n,file)).rejects.toThrow('scan_history_changed')
    expect(JSON.parse(await readFile(file,'utf8'))).toMatchObject({through:'1999',hash:'original'})
  } finally {await rm(root,{recursive:true,force:true})}
})
it('resumes a checkpoint written by an actually killed worker without answering a partial scan',async()=>{
  const { servicingProcess } = await import('../supervisor/servicing-worker')
  const root=await mkdtemp(join(tmpdir(),'scan-killed-')),file=join(root,'cache.json')
  const code=`(async()=>{
    const {scanEvents}=await import('./lib/agentic/servicing/scan.ts');
    const entry=${JSON.stringify(registry[0])};
    await scanEvents({getBlock:async()=>({hash:'canonical'}),getContractEvents:async({fromBlock})=>{
      if(fromBlock>=2000n) await new Promise(()=>{setInterval(()=>{},1000)});return [];
    }},entry,0n,4000n,${JSON.stringify(file)});
    console.log('must not finish');
  })()`
  try {
    await expect(servicingProcess(['--import','tsx','-e',code],3000)).rejects.toThrow('servicing_timeout')
    expect(JSON.parse(await readFile(file,'utf8')).through).toBe('1999')
    const ranges:bigint[]=[]
    const client={getBlock:async()=>({hash:'canonical'}),getContractEvents:async({fromBlock}:{fromBlock:bigint})=>{ranges.push(fromBlock);return []}} as unknown as PublicClient
    expect(await scanEvents(client,registry[0],0n,4000n,file)).toEqual([])
    expect(ranges).toEqual([2000n,4000n])
  } finally {await rm(root,{recursive:true,force:true})}
},10000)
