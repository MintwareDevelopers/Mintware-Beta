import { checkDeadline } from '../supervisor/budget'
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { Address, PublicClient } from 'viem'
import type { Entry } from '../supervisor/registry'
import { eventsAbi, type ActivityEvent } from './report'

export const LOG_CHUNK_BLOCKS = 2000n
const decimal = z.string().regex(/^\d+$/)
export const checkpointSchema = z.object({
  version:z.literal(1), binding:z.string(), from:decimal, through:decimal, hash:z.string(),
  events:z.array(z.object({name:z.string(),args:z.record(z.string()),citation:z.object({
    kind:z.literal('event'),block:decimal,blockHash:z.string(),txHash:z.string(),logIndex:z.number().int().nonnegative(),address:z.string(),
  })})),
})

export type Checkpoint = z.infer<typeof checkpointSchema>
export type ScanCache = { load(): Promise<unknown>; save(value: Checkpoint): Promise<void>; reset?(): void }

/** Caller serializes cache writers (the supervisor's separate servicing lock).
 * Each atomic checkpoint includes both events and coverage, never a cursor alone.
 * RPC failure/kill in the middle of a chunk cannot turn partial coverage into totals. */
export async function scanEvents(client: PublicClient, entry: Entry, from: bigint, through: bigint, cacheFile?: string, scanCache?: ScanCache): Promise<ActivityEvent[]> {
  const targets = [entry.address,...(entry.hook ? [entry.hook] : [])] as Address[]
  const binding = JSON.stringify([entry.chainId,...targets.map(t => t.toLowerCase())])
  let next = from
  let events: ActivityEvent[] = []
  let anchor: {number:bigint;hash:string}|undefined
  if (cacheFile || scanCache) {
    let accepted = false
    try {
      const cache = checkpointSchema.parse(scanCache ? await scanCache.load() : JSON.parse(await readFile(cacheFile!,'utf8')))
      if (cache.binding === binding && BigInt(cache.from) <= from && BigInt(cache.through) >= from - 1n && BigInt(cache.through) <= through &&
          (await client.getBlock({blockNumber:BigInt(cache.through)})).hash === cache.hash) {
        accepted = true
        anchor = {number:BigInt(cache.through),hash:cache.hash}
        next = BigInt(cache.through)+1n
        events = cache.events.filter(e => BigInt(e.citation.block) >= from)
      }
    } catch { /* Missing, invalid, or unverifiable cache: reread the full requested range. */ }
    if (!accepted) scanCache?.reset?.()
  }
  for (; next <= through; next += LOG_CHUNK_BLOCKS) {
    checkDeadline()
    const end = next+LOG_CHUNK_BLOCKS-1n < through ? next+LOG_CHUNK_BLOCKS-1n : through
    const before = await client.getBlock({blockNumber:end})
    const chunk: ActivityEvent[] = []
    for (const target of targets) {
      const logs = await client.getContractEvents({address:target,abi:eventsAbi,fromBlock:next,toBlock:end,strict:true})
      for (const log of logs) {
        if (log.removed || log.blockNumber === null || !log.transactionHash || !log.blockHash || log.logIndex === null) throw Error('incomplete_log')
        if (target === targets[0] && log.eventName === 'AppraisalPosted') continue
        if (target !== targets[0] && !['AppraisalPosted','Paused','Unpaused'].includes(log.eventName)) continue
        if (log.blockNumber < next || log.blockNumber > end) throw Error('log_outside_period')
        chunk.push({name:log.eventName,args:Object.fromEntries(Object.entries(log.args).map(([k,v]) => [k,String(v)])),citation:{kind:'event',block:String(log.blockNumber),blockHash:log.blockHash,txHash:log.transactionHash,logIndex:log.logIndex,address:target}})
      }
    }
    if (!before.hash || (await client.getBlock({blockNumber:end})).hash !== before.hash) throw Error('scan_block_changed')
    if (anchor && (await client.getBlock({blockNumber:anchor.number})).hash !== anchor.hash) throw Error('scan_history_changed')
    anchor = {number:end,hash:before.hash}
    events.push(...chunk)
    checkDeadline()
    if (scanCache) await scanCache.save({version:1,binding,from:String(from),through:String(end),hash:before.hash,events})
    if (cacheFile) {
      await mkdir(dirname(cacheFile),{recursive:true,mode:0o700})
      await writeFile(`${cacheFile}.tmp`,JSON.stringify({version:1,binding,from:String(from),through:String(end),hash:before.hash,events}),{mode:0o600})
      await rename(`${cacheFile}.tmp`,cacheFile)
    }
  }
  checkDeadline()
  return events.sort((a,b) => Number(BigInt(a.citation.block)-BigInt(b.citation.block)) || a.citation.logIndex-b.citation.logIndex)
}
