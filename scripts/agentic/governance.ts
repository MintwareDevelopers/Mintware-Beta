/** T29 opt-in supervisor wrapper. No scheduler, model provider, wallet or send API. */
import { readFile } from 'node:fs/promises'
import { parseAbi, type Address, type Hex, type PublicClient } from 'viem'
import { z } from 'zod'
import { runSkill, condition, type Runner } from '../../lib/agentic/supervisor/adapters'
import type { Entry } from '../../lib/agentic/supervisor/registry'
import type { Condition } from '../../lib/agentic/supervisor/inbox'
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(v => BigInt(v) !== 0n)
const identities = z.object({governanceSafe:address.nullable(),treasurySafe:address.nullable(),operator:address.nullable(),pauseKey:address.nullable(),safeThreshold:z.literal(2),safeOwnerCount:z.literal(3)}).strict().superRefine((v,c) => {
  const keys = [v.governanceSafe,v.operator,v.pauseKey].filter(Boolean).map(a=>a!.toLowerCase())
  if (new Set(keys).size !== keys.length) c.addIssue({code:'custom',message:'owner, keeper and guardian must be separate'})
})
export const RoleMapSchema = z.object({version:z.literal(1),intent:z.record(z.string(),z.string()),identities,note:z.string(),profiles:z.record(z.string(),z.object({owner:z.string(),ownership:z.string(),keeper:z.string().nullable(),guardian:z.string().nullable(),feeRecipient:z.string().nullable(),timelocks:z.record(z.string(),z.number().int().nonnegative()),note:z.string().optional()}).strict()),contracts:z.array(z.object({id:z.string(),chainId:z.union([z.literal(84532),z.literal(46630)]),address:address.nullable(),profile:z.string(),status:z.enum(['deployed','planned'])}).strict())}).strict().superRefine((v,c)=>{
  const seen = new Set<string>()
  for (const r of v.contracts) {
    const key = `${r.chainId}:${r.address?.toLowerCase() ?? r.id}`
    if (!v.profiles[r.profile] || seen.has(key) || (r.status === 'deployed') !== (r.address !== null)) c.addIssue({code:'custom',message:'invalid contract binding'})
    seen.add(key)
  }
})
export type RoleMap = z.infer<typeof RoleMapSchema>
export const loadRoles = async () => RoleMapSchema.parse(JSON.parse(await readFile('config/agentic/roles.json','utf8')))
export const roleAbi = parseAbi([
  'function owner() view returns(address)', 'function keeper() view returns(address)',
  'function guardian() view returns(address)', 'function issuer() view returns(address)',
  'function feeSink() view returns(address)', 'function policy() view returns(address)',
  'function feeTerms(address) view returns(uint256,address)',
  'function getOwners() view returns(address[])', 'function getThreshold() view returns(uint256)',
  'function nonce() view returns(uint256)',
  'function keeperState() view returns(uint256[6],uint256[6],uint256[6],uint256,uint256)',
])
export async function checkSafe(client:PublicClient, safe:Address, blockNumber:bigint) {
  const [code,owners,threshold,nonce,singleton] = await Promise.all([
    client.getCode({address:safe,blockNumber}),
    client.readContract({address:safe,abi:roleAbi,functionName:'getOwners',blockNumber}),
    client.readContract({address:safe,abi:roleAbi,functionName:'getThreshold',blockNumber}),
    client.readContract({address:safe,abi:roleAbi,functionName:'nonce',blockNumber}),
    client.getStorageAt({address:safe,slot:'0x'+ '0'.repeat(64) as Hex,blockNumber}),
  ])
  if (singleton?.toLowerCase() !== '0x00000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c762' || !code || code === '0x' || threshold !== 2n || owners.length !== 3 || new Set(owners.map(x=>x.toLowerCase())).size !== 3 || owners.some(a=>BigInt(a)===0n)) throw Error('expected_2_of_3_safe')
  return {owners,nonce}
}
export async function safeTransaction(client:PublicClient, safe:Address, tx:{to:Address;data:Hex;value:number|string}, blockNumber:bigint) {
  const {nonce} = await checkSafe(client,safe,blockNumber)
  if (BigInt(tx.value) !== 0n || !/^0x([0-9a-fA-F]{2})*$/.test(tx.data) || !/^0x[0-9a-fA-F]{40}$/.test(tx.to) || BigInt(tx.to) === 0n) throw Error('invalid_owner_transaction')
  return {safe,to:tx.to,data:tx.data,value:'0',operation:0 as const,nonce:nonce.toString()}
}
export async function inspectRoles(client:PublicClient, entry:Entry, map:RoleMap) {
  RoleMapSchema.parse(map)
  const block = await client.getBlock()
  const conditions:Condition[] = [], evidence:Record<string,unknown>[] = []
  const rows = map.contracts.filter(r=>r.chainId===entry.chainId && r.address?.toLowerCase()===entry.address.toLowerCase())
  const flag = (key:string,title:string) => conditions.push(condition(entry,`roles:${key}`,'owner_signer','escalation',title,[`block:${block.number}`, 'config/agentic/roles.json']))
  if (!rows.length) flag('unmapped','Contract has no reviewed role map; operations stopped.')
  for (const row of rows) {
    const profile=map.profiles[row.profile], target=row.address as Address
    const read = (functionName:'owner'|'keeper'|'guardian'|'issuer'|'feeSink'|'policy') => client.readContract({address:target,abi:roleAbi,functionName,blockNumber:block.number})
    for (const [role,selector,expected] of [
      ['owner',profile.owner,map.identities.governanceSafe],
      ['keeper',profile.keeper,map.identities.operator],
      ['guardian',profile.guardian,map.identities.pauseKey],
      ['feeRecipient',profile.feeRecipient,map.identities.treasurySafe],
    ] as const) {
      if (!selector) continue
      try {
        let actual:Address
        if (selector === 'policy.feeTerms(engine)') {
          const policy = await read('policy')
          actual = (await client.readContract({address:policy,abi:roleAbi,functionName:'feeTerms',args:[target],blockNumber:block.number}))[1]
        } else if (['owner','keeper','guardian','issuer','feeSink'].includes(selector)) actual=await read(selector as 'owner')
        else throw Error('role_requires_contract_specific_review')
        evidence.push({contract:target,role,actual,expected,block:String(block.number)})
        if (!expected || actual.toLowerCase() !== expected.toLowerCase()) flag(`${row.id}:${role}`,`${role} drift: live ${actual}; expected ${expected ?? 'unassigned — owner review required'}.`)
        if (role === 'owner' || role === 'feeRecipient') {
          try { await checkSafe(client,actual,block.number) } catch { flag(`${row.id}:${role}:safe`,`${role} is still an EOA or is not a readable 2-of-3 Safe.`) }
        }
      } catch { flag(`${row.id}:${role}:unavailable`,`${role} unavailable; legacy ABI or RPC failure. Operations stopped.`) }
    }
    if (row.profile==='engine') {
      try {
        const [,pending,eta]=await client.readContract({address:target,abi:roleAbi,functionName:'keeperState',blockNumber:block.number})
        if (eta[0] !== 0n) flag(`${row.id}:pending-keeper`,`Keeper change pending to 0x${pending[0].toString(16).padStart(40,'0')}, ETA ${eta[0]}; stop until explicitly confirmed, even after ETA.`)
      } catch { flag(`${row.id}:keeper-state`,'Keeper state unavailable; operations stopped.') }
    }
  }
  return {conditions,evidence,blockNumber:block.number,blocked:conditions.length>0}
}
/** Explicit injection seam of runOnce; blocked roles never call the underlying skill runner. */
export function governanceRunner(map:RoleMap, clientFor:(entry:Entry)=>PublicClient, base:Runner=runSkill):Runner {
  return async (entry,skill,options) => {
    const client=clientFor(entry)
    if (await client.getChainId() !== (options.fork && entry.chainId===84532 ? 31337 : entry.chainId)) throw Error('governance_chain_mismatch')
    const roles=await inspectRoles(client,entry,map)
    if (roles.blocked) return {conditions:roles.conditions,complete:false,decisions:1,automatic:0,evidence:roles.evidence}
    const result=await base(entry,skill,{...options,executeLocal:false})
    // Owner actions remain review-only. Every prepared item is independently nonce-bound.
    for (const c of result.conditions) if (c.type==='prepared' && c.transaction) {
      const tx=c.transaction as {to:Address;data:Hex;value:number;from:Address}
      if (tx.from.toLowerCase() !== map.identities.governanceSafe?.toLowerCase()) throw Error('prepared_owner_mismatch')
      c.transaction=await safeTransaction(client,tx.from,tx,roles.blockNumber)
    }
    return result
  }
}
