// Shared assertions run against WASM Postgres and, separately, the real-Postgres harness.
import { expect } from 'vitest'
import { readFile } from 'node:fs/promises'
export const migration = 'supabase/migrations/20261211133633_agentic_fact_decisions.sql'
export async function decisionDatabaseCases(query: (sql:string, params?:unknown[])=>Promise<unknown>, tenant:string, owner:string, reviewer:string, member:string) {
  await query(await readFile(migration,'utf8'))
  const payload={tenantId:tenant,assetId:'decision-db',version:1,status:'draft',review:null,evidence:[{review:null}],typedFacts:{facts:[]}}
  await query('SELECT public.agentic_asset_access($1,$2,$3,1,$4,$5)', ['create',tenant,'decision-db',owner,payload])
  const input={fingerprint:`0x${'a'.repeat(64)}`,decision:'approve',value:{status:'stated',field:'issuer'},reason:'',reasonCode:'enum_cue_missing:role'}
  const rpc=(actor:string,body:unknown=input,version=1,operation='decide',asset='decision-db')=>query('SELECT public.agentic_fact_access($1,$2,$3,$4,$5,$6,$7)',[operation,tenant,asset,version,actor,body,payload.typedFacts])
  await query('SET ROLE service_role')
  for(const actor of [owner,member,`0x${'f'.repeat(40)}`])await expect(rpc(actor)).rejects.toThrow('Review access denied')
  for(const code of ['literal_not_in_quote:name','citation_not_verified','schema_or_duplicate_id','source_untrusted','site_chrome','conflict_not_preserved'])await expect(rpc(reviewer,{...input,reasonCode:code})).rejects.toThrow('Structural failure')
  await expect(rpc(reviewer,{...input,decision:'edit',reason:''})).rejects.toThrow()
  await expect(rpc(reviewer,{...input,reason:'x'.repeat(281)})).rejects.toThrow()
  await rpc(reviewer,{...input,decision:'reject',value:undefined,reason:'Unsupported'})
  await rpc(reviewer)
  for(const sql of ['SELECT * FROM','DELETE FROM','UPDATE'])await expect(query(sql==='UPDATE'?'UPDATE public.agentic_fact_decisions SET reason=reason':`${sql} public.agentic_fact_decisions`)).rejects.toThrow('permission denied')
  await expect(rpc(reviewer,input,1,'decide','other-asset')).rejects.toThrow('Review access denied')
  await query('RESET ROLE')
  const history=await query('SELECT decision FROM public.agentic_fact_decisions ORDER BY sequence')
  expect(JSON.stringify(history)).toContain('reject');expect(JSON.stringify(history)).toContain('approve')
  await expect(query("UPDATE public.agentic_fact_decisions SET reason='change'")).rejects.toThrow('append-only')
  await expect(query('DELETE FROM public.agentic_fact_decisions')).rejects.toThrow('append-only')
  await query('SELECT public.agentic_asset_access($1,$2,$3,2,$4,$5)', ['create',tenant,'decision-db',owner,{...payload,version:2,issues:[{blocking:true}]}])
  await query('SET ROLE service_role')
  await expect(rpc(reviewer)).rejects.toThrow('Stale review')
  await expect(rpc(reviewer,input,2)).rejects.toThrow('Identity blocked')
  await query('RESET ROLE')
  for(const role of ['anon','authenticated']){await query(`SET ROLE ${role}`);await expect(rpc(reviewer)).rejects.toThrow('permission denied');await query('RESET ROLE')}
  await query(await readFile('supabase/migrations/20261211140148_agentic_fact_decision_serialization.sql','utf8'))
  const fresh={...payload,assetId:'decision-race'}
  await query('SELECT public.agentic_asset_access($1,$2,$3,1,$4,$5)', ['create',tenant,'decision-race',owner,fresh])
  const serialized=(expected:unknown,body:unknown=input)=>query('SELECT public.agentic_fact_access($1,$2,$3,1,$4,$5,$6)', ['decide',tenant,'decision-race',reviewer,body,expected])
  await query('SET ROLE service_role')
  await expect(serialized(payload.typedFacts)).rejects.toThrow('Stale review history')
  const expected={bundle:payload.typedFacts,decisions:[]}
  await serialized(expected)
  await expect(serialized(expected,{...input,fingerprint:`0x${'b'.repeat(64)}`})).rejects.toThrow('Stale review history')
  await expect(query('SELECT public.agentic_fact_access_unserialized($1,$2,$3,1,$4,$5,$6)', ['decide',tenant,'decision-race',reviewer,input,payload.typedFacts])).rejects.toThrow('permission denied')
  await query('SELECT public.agentic_fact_access($1,$2,$3,1,$4)', ['read',tenant,'decision-race',member])
  await query('RESET ROLE')

}
