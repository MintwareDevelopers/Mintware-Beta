import { it, expect, vi } from 'vitest'
import { zeroAddress, type PublicClient } from 'viem'
import { readSnapshot } from './state'
import { IRM, marketId } from './protocol'
import { decide } from './decide'
vi.mock('./protocol',async importOriginal => ({...await importOriginal<typeof import('./protocol')>(),verifyProtocol:vi.fn()}))
const a = (n:number) => `0x${String(n).repeat(40)}` as `0x${string}`
const params={loanToken:a(1),collateralToken:a(2),oracle:a(3),irm:IRM,lltv:770000000000000000n}
function client(overrides:{updated?:bigint;answer?:bigint;answered?:bigint;backing?:bigint;sequence?:bigint;throwFeed?:boolean;price?:bigint}={}) {
 const readContract=vi.fn(async (args:{functionName:string;address:string;blockNumber:bigint})=>{
  expect(args.blockNumber).toBe(100n)
  switch(args.functionName){
   case 'idToMarketParams':return params
   case 'isMorphoChainlinkOracleV2':return true
   case 'market':return [1000000000n,1000000000000000n,500000000n,500000000000000n,9999n,0n]
   case 'position':return [0n,500000000000000n,1000000000n]
   case 'borrowRateView':return 1000000000n
   case 'price':return overrides.price??10n**36n
   case 'BASE_VAULT':return a(2)
   case 'QUOTE_VAULT':return zeroAddress
   case 'BASE_FEED_1':return a(4)
   case 'QUOTE_FEED_1':return a(5)
   case 'BASE_FEED_2':case 'QUOTE_FEED_2':return zeroAddress
   case 'backingRatio':return overrides.backing??10000n
   case 'latestRoundData':
    if(args.address===a(6))return [1n,overrides.sequence??0n,100n,100n,1n]
    if(overrides.throwFeed)throw Error('feed unavailable')
    return [10n,overrides.answer??100000000n,9000n,overrides.updated??9990n,overrides.answered??10n]
   default:throw Error('unexpected read')
  }
 })
 return {getChainId:async()=>84532,getBlock:async()=>({number:100n,hash:`0x${'a'.repeat(64)}`,timestamp:10000n}),readContract} as unknown as PublicClient
}
const watch={chainId:84532 as const,market:marketId(params),wallet:a(7),sequencer:a(6),maxAgeSecs:100}
it('pins reads including IRM interest and discovers all oracle feeds',async()=>{
 const s=await readSnapshot(client(),watch)
 expect(s.errors).toEqual([]);expect(s.debt).toBe('500000000')
 expect(decide(s).routing).toBe('auto')
})
for(const [name,overrides,reason] of [
 ['stale NAV',{updated:9899n},'stale_oracle'],['future feed',{updated:10001n},'stale_oracle'],
 ['zero timestamp',{updated:0n},'stale_oracle'],['negative answer',{answer:-1n},'stale_oracle'],
 ['incomplete round',{answered:9n},'stale_oracle'],['unavailable feed',{throwFeed:true},'oracle_unavailable'],
 ['sequencer down',{sequence:1n},'sequencer_down_or_grace'],['backing deficit',{backing:9999n},'backing_shortfall'],
 ['zero price',{price:0n},'invalid_oracle'],
] as const)it(`reader escalates ${name}`,async()=>{
 const s=await readSnapshot(client(overrides),watch)
 expect(decide(s).routing).toBe('escalate');expect(decide(s).reasons.some(r=>r.startsWith(reason))).toBe(true)
})
it('missing sequencer and fixture on public chain fail closed',async()=>{
 const s=await readSnapshot(client(),{...watch,sequencer:undefined})
 expect(s.errors).toContain('sequencer_unavailable')
 await expect(readSnapshot(client(),{...watch,localFixture:true})).rejects.toThrow('fixture_requires_local_fork')
})
it('mismatched market ID is refused',async()=>{
 await expect(readSnapshot(client(),{...watch,market:`0x${'f'.repeat(64)}`})).rejects.toThrow('invalid_market')
})
