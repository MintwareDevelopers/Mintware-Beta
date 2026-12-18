// Offline only: no dotenv, Vite, Supabase clients, RPC endpoints, or external requests.
// Run from repository root: node --test docs/developers/audits/2026-12-self-audit/database.poc.test.mjs
// Findings assert the desired secure/compatible state and intentionally fail on this commit.
import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const sqlFile = name => readFile(`supabase/migrations/${name}`, 'utf8')
const org = '00000000-0000-4000-8000-000000000001'
const card = '00000000-0000-4000-8000-000000000002'
const wallet = `0x${'1'.repeat(40)}`
const privateTables = ['orgs', 'org_members', 'org_cards', 'card_swipe_events',
  'card_spend_buffers', 'card_buffer_refills', 'ai_agent_profiles', 'ai_agent_scores',
  'ai_agent_mwp_hashes', 'router_pools', 'trade_signals', 'trade_signal_sync_state',
  'universal_reward_epochs', 'universal_reward_allocations', 'treasury_spend_events',
  'gateway_instances', 'gateway_pool_requests', 'gateway_instance_history', 'market_engine_tx_events']

before(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon,authenticated,service_role;
    CREATE TABLE public.distributions(id uuid PRIMARY KEY);`)
  // Targeted fixtures, NOT a claimed clean full replay. org_cards (000004) must precede
  // its ALTERs/FK in 000003; the repository's historical ordering does not bootstrap cleanly.
  for (const name of [
    '20260818000001_org_tenancy.sql', '20260819000004_org_card_accounts.sql',
    '20260819000003_card_swipe_events_and_permits.sql', '20260826000001_card_spend_buffer.sql',
    '20260826000002_card_buffer_reservation.sql', '20260826000003_card_buffer_refill_lock.sql',
    '20260826000004_card_buffer_reaudit_fixes.sql', '20260827000001_bridge_card_rail.sql',
    '20260827000002_bridge_card_rail_hardening.sql', '20260827000003_bridge_card_onboard_lock.sql',
    '20260325000001_ai_attribution_schema.sql', '20260819000001_rls_backfill_hardening.sql',
    '20260820000001_router_pools.sql', '20260401000001_universal_trade_signals.sql',
    '20260401000002_trade_signal_sync_state.sql', '20260401000003_universal_reward_schema.sql',
    '20260829000001_treasury_spend_ledger.sql', '20260906000002_lp_gateway_registry.sql',
    '20260908000001_gateway_registry_history.sql', '20260909000002_gateway_instances_history_per_pool.sql',
    '20261028000002_market_engine_registry.sql',
  ]) await db.exec(await sqlFile(name))
  // Include every Dec migration, preserving their actual lexical order and final replacements.
  for (const name of (await readdir('supabase/migrations')).filter(n => /^202612.*\.sql$/.test(n)).sort())
    await db.exec(await sqlFile(name))
  await db.query('INSERT INTO orgs(id,name,slug,owner_wallet) VALUES($1,$2,$3,$4)', [org, 'Fixture', 'fixture', wallet])
  await db.query('INSERT INTO org_cards(id,org_id,member_wallet,provider_card_token,issued_by) VALUES($1,$2,$3,$4,$3)', [card, org, wallet, 'synthetic-card-token'])
  await db.query('INSERT INTO card_spend_buffers(org_card_id,member_wallet,chain_id) VALUES($1,$2,84532)', [card, wallet])
  await db.query('INSERT INTO ai_agent_profiles(address) VALUES($1)', [wallet])
  await db.query('INSERT INTO ai_agent_scores(address,behavior) VALUES($1,10)', [wallet])
  await db.exec("INSERT INTO bridge_webhook_events(event_id) VALUES('synthetic-existing-event')")
})
after(async () => { await db.exec('RESET ROLE'); await db.close() })

test('CONTROL: retained private table families enable RLS', async () => {
  const { rows } = await db.query('SELECT relname,relrowsecurity FROM pg_class WHERE relname=ANY($1::text[])', [privateTables])
  assert.equal(rows.length, privateTables.length)
  assert.deepEqual(rows.filter(r => !r.relrowsecurity), [])
})

test('DATABASE-01: anon cannot read or mutate the Bridge replay ledger', async () => {
  await db.exec('SET ROLE anon')
  let observed
  try {
    const read = (await db.query('SELECT event_id FROM bridge_webhook_events')).rows
    const inserted = (await db.query("INSERT INTO bridge_webhook_events(event_id) VALUES('synthetic-preclaimed-event') RETURNING event_id")).rows
    const updated = (await db.query("UPDATE bridge_webhook_events SET seen_at='2000-01-01' WHERE event_id='synthetic-existing-event' RETURNING event_id")).rows
    const deleted = (await db.query("DELETE FROM bridge_webhook_events WHERE event_id='synthetic-existing-event' RETURNING event_id")).rows
    observed = { read: read.length, inserted: inserted.length, updated: updated.length, deleted: deleted.length }
  } finally { await db.exec('RESET ROLE') }
  // Independently prove the anonymous inserted ID blocks a legitimate service-role claim.
  await db.exec('SET ROLE service_role')
  try {
    await assert.rejects(db.query("INSERT INTO bridge_webhook_events(event_id) VALUES('synthetic-preclaimed-event')"), { code: '23505' })
  } finally { await db.exec('RESET ROLE') }
  assert.deepEqual(observed, { read: 0, inserted: 0, updated: 0, deleted: 0 })
})

test('DATABASE-02a: org funding columns used by active card callers exist', async () => {
  await db.query('SELECT card_funding_vault_address,card_funding_chain_id FROM orgs WHERE id=$1', [org])
})

test('DATABASE-02b: begin_card_refill accepts the exact named arguments sent by the app', async () => {
  await db.exec('SET ROLE service_role')
  try {
    await db.query(`SELECT begin_card_refill(p_org_card_id=>$1::uuid,p_amount=>100::numeric,
      p_now_secs=>1::bigint,p_lease_token=>$2::uuid,p_refill_id=>$3::text,
      p_member_wallet=>$4::text,p_trigger=>'manual'::text)`, [card, org, `0x${'2'.repeat(64)}`, wallet])
  } finally { await db.exec('RESET ROLE') }
})

test('DATABASE-02c: end_card_refill accepts the app lease token', async () => {
  await db.exec('SET ROLE service_role')
  try {
    await db.query('SELECT end_card_refill(p_org_card_id=>$1::uuid,p_lease_token=>$2::uuid,p_refund=>0::numeric)', [card, org])
  } finally { await db.exec('RESET ROLE') }
})

test('DATABASE-02d: agent registration can persist its unconditional metadata_url field', async () => {
  await db.exec('SET ROLE service_role')
  try {
    await db.query('UPDATE ai_agent_profiles SET metadata_url=$1 WHERE address=$2', ['https://example.invalid/synthetic-metadata', wallet])
  } finally { await db.exec('RESET ROLE') }
})

test('DATABASE-03: leaderboard view honors deny-all base-table RLS', async () => {
  await db.exec('SET ROLE anon')
  let base, view
  try {
    base = (await db.query('SELECT * FROM ai_agent_scores')).rows
    view = (await db.query('SELECT * FROM ai_agent_leaderboard')).rows
  } finally { await db.exec('RESET ROLE') }
  assert.equal(base.length, 0)
  assert.equal(view.length, 0, 'owner-rights view exposes one score row despite deny-all base RLS')
})

test('DATABASE-04: current refill cron can reconcile reservations against the declared column type', async () => {
  await db.exec('SET ROLE service_role')
  try {
    // Even an empty ledger must return zero. PostgreSQL resolves SUM(text) before filtering rows.
    assert.equal((await db.query("SELECT reconcile_card_reservations($1,now()-interval '8 days') AS result", [card])).rows[0].result, '0')
  } finally { await db.exec('RESET ROLE') }
})

test('CONTROL: invoker card RPCs cannot use default PUBLIC EXECUTE to bypass RLS', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`)
    try {
      assert.equal((await db.query('SELECT begin_card_onboard($1) AS result', [card])).rows[0].result, false)
      assert.equal((await db.query('SELECT reserve_card_buffer($1,100) AS result', [card])).rows[0].result, 'no_buffer')
      assert.equal((await db.query('SELECT begin_card_refill($1,100,1) AS result', [card])).rows[0].result.status, 'no_buffer')
      assert.deepEqual((await db.query('SELECT * FROM orgs')).rows, [])
      await assert.rejects(db.query("INSERT INTO orgs(name,slug,owner_wallet) VALUES('attack','attack','attack')"), { code: '42501' })
    } finally { await db.exec('RESET ROLE') }
  }
})

test('CONTROL: final agentic SECURITY DEFINER RPCs pin search_path and deny public execution', async () => {
  const { rows } = await db.query(`SELECT p.proname,p.proconfig,
    has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
    has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prosecdef`)
  assert.ok(rows.length >= 10)
  for (const row of rows) {
    assert.ok(row.proconfig?.includes('search_path=""'), row.proname)
    assert.equal(row.anon, false, row.proname)
    assert.equal(row.authenticated, false, row.proname)
  }
  for (const role of ['anon', 'authenticated', 'service_role']) {
    const tables = (await db.query(`SELECT c.relname,
      has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS direct
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' AND c.relname LIKE 'agentic_%'`, [role])).rows
    assert.ok(tables.length >= 13)
    assert.deepEqual(tables.filter(t => t.direct), [])
  }
})

test('CONTROL: service-only definer RPCs reject outsiders and journal mutation', async () => {
  const outsider = `0x${'9'.repeat(40)}`
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`)
    try {
      await assert.rejects(db.query('SELECT agentic_public_status()'), { code: '42501' })
      await assert.rejects(db.query('SELECT agentic_ops_entries()'), { code: '42501' })
      await assert.rejects(db.query('SELECT * FROM agentic_issuer_documents'), { code: '42501' })
    } finally { await db.exec('RESET ROLE') }
  }
  await db.exec('SET ROLE service_role')
  try {
    await assert.rejects(db.query("SELECT agentic_asset_access('read',$1,'fixture',1,$2)", [org, outsider]), { code: '42501' })
    await assert.rejects(db.query('SELECT agentic_monitor_access($1,$2)', [org, outsider]), { code: '42501' })
    await assert.rejects(db.query("SELECT agentic_issuer_access('authorize',$1,'fixture',$2,false,'fixture-user')", [org, [outsider]]), { code: '42501' })
    assert.equal((await db.query("SELECT agentic_issuer_access('authorize',$1,'fixture',$2,false,'fixture-user') AS result", [org, [wallet]])).rows[0].result, true)
    await db.query('SELECT agentic_ops_append($1,$2)', [{kind: 'audit_fixture'}, 'a'.repeat(64)])
    await assert.rejects(db.query('DELETE FROM agentic_ops_events'), { code: '42501' })
    await assert.rejects(db.query('TRUNCATE agentic_ops_events'), { code: '42501' })
  } finally { await db.exec('RESET ROLE') }
  await assert.rejects(db.query('UPDATE agentic_ops_events SET digest=digest'), /append-only/)
})
