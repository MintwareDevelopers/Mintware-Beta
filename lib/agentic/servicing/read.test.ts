import { it, expect, vi } from 'vitest'
import type { PublicClient } from 'viem'
import { fixture, entry } from '@/evals/agentic/servicing/fixtures'
vi.mock('../capital/read',async importOriginal => ({...await importOriginal<typeof import('../capital/read')>(),readEngine:vi.fn(async()=>fixture().capital!.value.positions[0])}))
vi.mock('@/lib/gateway/marketEngine',async importOriginal => ({...await importOriginal<typeof import('@/lib/gateway/marketEngine')>(),readMarketEngineSnapshot:vi.fn(async()=>({nav:'10000000',supply:'1000'}))}))
import { readReport } from './report'
import { weekStart } from './service'
function client() {
  const getBlock = vi.fn(async (args?:{blockNumber?:bigint})=>({number:args?.blockNumber ?? 123n,hash:`0x${'a'.repeat(64)}`,timestamp:1800000000n-123n+(args?.blockNumber ?? 123n)}))
  const getContractEvents=vi.fn(async()=>[])
  return {getBlock,getContractEvents,readContract:vi.fn(async()=>fixture().state.value.quoteAsset),getChainId:vi.fn(async()=>84532)}
}
it('pins the head, scans bounded ranges, and keeps empty history distinct from failed history',async()=>{
  const c=client()
  const r=await readReport({client:c as unknown as PublicClient,entry,fromBlock:100n,journal:[]})
  expect(r.state.value.nav).toBe('10000000')
  expect(r.activity?.deposits.value.count).toBe(0)
  expect(r.activity?.deposits.citations[0]).toMatchObject({kind:'coverage',fromBlock:'100',throughBlock:'123'})
  expect(c.getContractEvents).toHaveBeenCalledWith(expect.objectContaining({fromBlock:100n,toBlock:123n,address:entry.address}))
  c.getContractEvents.mockRejectedValueOnce(Error('missing history'))
  const missing=await readReport({client:c as unknown as PublicClient,entry,fromBlock:100n})
  expect(missing.activity).toBeNull()
  expect(missing.operations).toBeNull()
  expect(missing.gaps).toHaveLength(2)
})
it('refuses invalid period, chain mismatch and a reorg during reads',async()=>{
  const c=client()
  await expect(readReport({client:c as unknown as PublicClient,entry,fromBlock:124n})).rejects.toThrow('invalid_period')
  c.getChainId.mockResolvedValueOnce(8453)
  await expect(readReport({client:c as unknown as PublicClient,entry,fromBlock:100n})).rejects.toThrow('rpc_chain_mismatch')
  const read=c.getBlock.getMockImplementation()!
  let n=0
  c.getBlock.mockImplementation(async args=>({...await read(args),hash:++n>=3 ? `0x${'b'.repeat(64)}`:`0x${'a'.repeat(64)}`}))
  await expect(readReport({client:c as unknown as PublicClient,entry,fromBlock:100n})).rejects.toThrow('report_block_changed')
})
it('finds the exact first block in the weekly window by timestamp',async()=>{
  const getBlock=vi.fn(async({blockNumber}:{blockNumber:bigint})=>({timestamp:blockNumber*2n}))
  expect(await weekStart({getBlock} as unknown as PublicClient,400000n,800000n)).toBe(97600n)
})

it('a second report reads only after the persisted cursor and preserves exact totals',async()=>{
  const {mkdtemp,rm}=await import('node:fs/promises'), {tmpdir}=await import('node:os'), {join}=await import('node:path')
  const root=await mkdtemp(join(tmpdir(),'report-cursor-')), cacheFile=join(root,'cache.json')
  const c=client()
  const log={eventName:'Deposited',args:{amount0:10n,amount1:2n,shares:3n},blockNumber:110n,blockHash:`0x${'a'.repeat(64)}`,transactionHash:`0x${'b'.repeat(64)}`,logIndex:0,removed:false}
  c.getContractEvents.mockResolvedValueOnce([log] as never)
  const options={client:c as unknown as PublicClient,entry,fromBlock:100n,journal:[],cacheFile}
  try {
    const first=await readReport(options)
    c.getContractEvents.mockClear()
    const second=await readReport({...options,throughBlock:125n})
    expect(c.getContractEvents).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({fromBlock:124n,toBlock:125n}))
    expect(second.activity?.deposits.value).toEqual(first.activity?.deposits.value)
    expect(second.activity?.events).toEqual(first.activity?.events)
    c.getContractEvents.mockClear()
    const same=await readReport({...options,throughBlock:125n})
    expect(same).toEqual(second)
    expect(c.getContractEvents).not.toHaveBeenCalled()
  } finally {await rm(root,{recursive:true,force:true})}
})
it('finds a recent weekly boundary without probing pruned genesis history',async()=>{
  const getBlock=vi.fn(async({blockNumber}:{blockNumber:bigint})=>{
    if (blockNumber<57500000n) throw Error('pruned history unavailable')
    return {timestamp:blockNumber*2n}
  })
  expect(await weekStart({getBlock} as unknown as PublicClient,70000000n,140000000n)).toBe(69697600n)
  expect(getBlock.mock.calls.every(([r])=>r.blockNumber>=57500000n)).toBe(true)
})

it('preserves the original hosted scan failure for safe journal classification', async () => {
  const c = client(), error = Object.assign(new Error('private provider URL'), {code:'ETIMEDOUT'})
  c.getContractEvents.mockRejectedValueOnce(error)
  await expect(readReport({client:c as unknown as PublicClient,entry,fromBlock:100n,
    scanCache:{load:async()=>undefined,save:async()=>{}}})).rejects.toBe(error)
})
