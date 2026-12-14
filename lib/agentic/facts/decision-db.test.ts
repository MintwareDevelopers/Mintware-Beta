import { it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { decisionDatabaseCases } from './decision-db-cases'
it('WASM Postgres: grant, stale, immutable history and structural boundaries (not a real-Postgres substitute)',async()=>{
 const db=new PGlite()
 try {
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE public.orgs(id uuid PRIMARY KEY,owner_wallet text); CREATE TABLE public.org_members(org_id uuid,wallet text,status text);')
  for(const path of ['20261209211232_agentic_asset_storage.sql','20261210131632_agentic_tasks_approvals.sql'])await db.exec(await readFile(`supabase/migrations/${path}`,'utf8'))
  const tenant='00000000-0000-4000-8000-000000000001',owner=`0x${'a'.repeat(40)}`,reviewer=`0x${'b'.repeat(40)}`,member=`0x${'c'.repeat(40)}`
  await db.query('INSERT INTO public.orgs VALUES($1,$2)',[tenant,owner]);await db.query('INSERT INTO public.org_members VALUES($1,$2,\'active\')',[tenant,member]);await db.query('INSERT INTO public.agentic_asset_reviewers VALUES($1,$2)',[tenant,reviewer])
  await decisionDatabaseCases((sql,params)=>params?db.query(sql,params):db.exec(sql),tenant,owner,reviewer,member)
 }finally{await db.close()}
},30000)
