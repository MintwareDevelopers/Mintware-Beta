import { z } from 'zod'
import { erc20Abi, parseAbi, type Address, type PublicClient } from 'viem'
import type { Decision } from './decide'
import type { Policy } from './policy'
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
const amount = z.string().regex(/^(0|[1-9][0-9]*)$/)
const bps = z.number().int().min(0).max(10000)
export const VenueSchema = z.object({
  address, weightBps: bps, cap: amount, principal: amount, reported: amount.nullable(),
  available: amount.nullable(), trusted: z.boolean(), ceiling: amount,
  source: z.enum(['unverified', 'erc4626', 'aave_v3']),
}).strict()
export const VenuesSchema = z.object({
  address, asset: address, keeper: address, owner: address, buffer: amount, totalAssets: amount,
  maxLentBps: bps, minBufferBps: bps, minBufferAssets: amount, maxVenueWeightBps: bps,
  venues: z.array(VenueSchema).max(8),
}).strict()
export type VenueState = z.infer<typeof VenuesSchema>
export const venueAbi = parseAbi([
  'function adapter0() view returns (address)', 'function adapter1() view returns (address)',
  'function MAX_VENUES() view returns (uint256)', 'function asset() view returns (address)',
  'function vault() view returns (address)', 'function keeper() view returns (address)',
  'function owner() view returns (address)', 'function totalAssets() view returns (uint256)',
  'function maxWithdrawable() view returns (uint256)', 'function maxLentBps() view returns (uint16)',
  'function minBufferBps() view returns (uint16)', 'function minBufferAssets() view returns (uint256)',
  'function maxVenueWeightBps() view returns (uint16)', 'function venuesLength() view returns (uint256)',
  'function venueAt(uint256) view returns (address,uint16)', 'function trustedVenue(address) view returns (bool)',
  'function venueCap(address) view returns (uint256)', 'function deployedPrincipal(address) view returns (uint256)',
  'function ceiling(address) view returns (uint256)', 'function yieldSource() view returns (address)',
  'function aToken() view returns (address)', 'function UNDERLYING_ASSET_ADDRESS() view returns (address)',
  'function rebalance(address[],uint16[],bytes32,bytes32)',
])
/** All reads share the snapshot block. Legacy adapters return null; recognized routers fail closed. */
export async function readVenueState(client: PublicClient, adapter: Address, engine: Address, blockNumber: bigint): Promise<VenueState | null> {
  const read = (address: Address, functionName: string, args: unknown[] = []) =>
    client.readContract({address, abi: venueAbi, functionName, args, blockNumber} as never) as Promise<any>
  try { if (await read(adapter, 'MAX_VENUES') !== 8n) return null } catch { return null }
  const [asset, vault, owner, keeper, totalAssets, maxLentBps, minBufferBps, minBufferAssets, maxVenueWeightBps, n] =
    await Promise.all(['asset','vault','owner','keeper','totalAssets','maxLentBps','minBufferBps','minBufferAssets','maxVenueWeightBps','venuesLength'].map(f => read(adapter,f)))
  if (vault.toLowerCase() !== engine.toLowerCase() || n > 8n) throw Error('venue_binding_invalid')
  const buffer = await client.readContract({address:asset,abi:erc20Abi,functionName:'balanceOf',args:[adapter],blockNumber})
  const venues = await Promise.all(Array.from({length:Number(n)}, async (_,i) => {
    const [a, weightBps] = await read(adapter,'venueAt',[BigInt(i)])
    const [trusted, cap, principal, ceiling, reported, available] = await Promise.all([
      read(adapter,'trustedVenue',[a]), read(adapter,'venueCap',[a]), read(adapter,'deployedPrincipal',[a]),
      read(adapter,'ceiling',[a]), read(a,'totalAssets').catch(()=>null), read(a,'maxWithdrawable').catch(()=>null),
    ])
    // Identify the actual underlying source, without assuming that a positive balance earns a rate.
    let source: 'unverified' | 'erc4626' | 'aave_v3' = 'unverified'
    try {
      const s = await read(a,'yieldSource')
      if (s && (await client.getCode({address:s,blockNumber})) !== '0x' &&
          (await read(s,'asset')).toLowerCase() === asset.toLowerCase()) source = 'erc4626'
    } catch { /* Not an ERC-4626 child. */ }
    try {
      const s = await read(a,'aToken')
      if (s && (await client.getCode({address:s,blockNumber})) !== '0x' &&
          (await read(s,'UNDERLYING_ASSET_ADDRESS')).toLowerCase() === asset.toLowerCase()) source = 'aave_v3'
    } catch { /* Not an Aave child. */ }
    return {address:a,weightBps,cap:String(cap),principal:String(principal),ceiling:String(ceiling),
      reported:reported === null ? null : String(reported),available:available === null ? null : String(available),trusted,source}
  }))
  return VenuesSchema.parse({address:adapter,asset,owner,keeper,buffer:String(buffer),totalAssets:String(totalAssets),
    maxLentBps,minBufferBps,minBufferAssets:String(minBufferAssets),maxVenueWeightBps,venues})
}
export async function readEngineVenues(client: PublicClient, engine: Address, blockNumber: bigint) {
  return Promise.all(['adapter0','adapter1'].map(async functionName => {
    const adapter = await client.readContract({address:engine,abi:venueAbi,functionName,blockNumber} as never) as Address
    return readVenueState(client,adapter,engine,blockNumber)
  }))
}
export function venueProblems(s: VenueState): string[] {
  return s.venues.flatMap(v => {
    const reasons: string[] = []
    if (!v.trusted) reasons.push('untrusted')
    if (v.reported === null || v.available === null) reasons.push('unreadable')
    if (v.reported !== null && BigInt(v.reported) > BigInt(v.ceiling)) reasons.push('over_reporting')
    // Compare liquidity to the current bounded claim, not principal: Aave index rounding can
    // leave the claim one atomic unit below principal without any liquidity shortfall.
    const claim = v.reported === null ? BigInt(v.principal) : [BigInt(v.reported), BigInt(v.ceiling)].reduce((a,b)=>a<b?a:b)
    if (v.available !== null && BigInt(v.available) < claim) reasons.push('illiquid')
    return reasons.map(r => `venue_${r}:${v.address}`)
  })
}
export function venueDecisions(states: (VenueState | null)[], policy: Policy): Decision[] {
  const decisions: Decision[] = []
  for (const s of states) {
    if (!s) continue
    const problems = venueProblems(s)
    if (problems.length) {
      decisions.push(...problems.map(reason => ({action:'none',mode:'none',routing:'escalate',reason,params:[],evidence:{adapter:s.address}} as Decision)))
      continue
    }
    const target = policy.venueTargets?.[s.address.toLowerCase()]
    if (!target) continue
    const weights = s.venues.map(v => target[v.address.toLowerCase()] ?? 0)
    const total = weights.reduce((a,b)=>a+b,0)
    if (Object.keys(target).some(a=>!s.venues.some(v=>v.address.toLowerCase()===a)) ||
        weights.some(w=>w>s.maxVenueWeightBps) || total>s.maxLentBps || total+s.minBufferBps>10000) {
      decisions.push({action:'none',mode:'none',routing:'escalate',reason:'venue_policy_exceeds_caps',params:[],evidence:{adapter:s.address}})
      continue
    }
    const nav=BigInt(s.totalAssets)
    const reserve=[BigInt(s.minBufferAssets),(nav*BigInt(s.minBufferBps)+9999n)/10000n].reduce((a,b)=>a>b?a:b)
    let budget=nav>reserve?nav-reserve:0n
    const desired=weights.map((w,i)=> {
      const target=nav*BigInt(w)/10000n, cap=BigInt(s.venues[i].cap)
      const want=target<cap?target:cap, got=want<budget?want:budget
      budget-=got; return got
    })
    if (!weights.some((w,i)=>w!==s.venues[i].weightBps) &&
        desired.every((a,i)=>a===BigInt(s.venues[i].principal))) continue
    decisions.push({action:'rebalance_venues',mode:'execute',routing:'auto',reason:'venue_policy_targets',
      params:[s.address,...weights.map(String)],evidence:{adapter:s.address,bufferRequired:String(reserve)}})
  }
  return decisions
}
