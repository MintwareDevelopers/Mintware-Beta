// Migration-level regression for the 2026-12 self-audit DATABASE-01 / DATABASE-02 fixes.
// Offline only: in-memory PGlite, synthetic rows, no Supabase client, env file, or network.
//
// Not a clean full-history replay: the historical stream does not bootstrap from empty (org_cards
// 20260819000004 must precede its dependent 20260819000003; some baseline tables are dashboard-only).
// Like docs/developers/audits/2026-12-self-audit/database.poc.test.mjs, this applies the card/agent
// subset in dependency order, then every 202612* migration in lexical order, under Supabase-like
// default grants (anon/authenticated/service_role get ALL on new public tables).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'

const db = new PGlite()
const org = '00000000-0000-4000-8000-0000000000a1'
const card = '00000000-0000-4000-8000-0000000000a2'
const wallet = `0x${'1'.repeat(40)}`
const vault = `0x${'2'.repeat(40)}`
const refillId = (n: number) => `0x${n.toString(16).padStart(64, '0')}`

async function as<T>(role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${role}`)
  try { return await fn() } finally { await db.exec('RESET ROLE') }
}
async function code(p: Promise<unknown>): Promise<string | undefined> {
  try { await p; return undefined } catch (e) { return (e as { code?: string }).code }
}
// Exact named-argument shapes sent by lib/org/bufferRefill.ts.
const begin = (token: string, id: string, amount = '1000000') => db.query<{ r: { status: string; allowed: string } }>(
  `SELECT public.begin_card_refill(p_org_card_id => $1, p_amount => $2, p_now_secs => $3, p_lease_token => $4,
     p_refill_id => $5, p_member_wallet => $6, p_trigger => $7) AS r`,
  [card, amount, Math.floor(Date.now() / 1000), token, id, wallet, 'cron'])
const end = (token: string, refund = '0') => db.query<{ r: boolean }>(
  'SELECT public.end_card_refill(p_org_card_id => $1, p_lease_token => $2, p_refund => $3) AS r', [card, token, refund])

beforeAll(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    CREATE TABLE public.distributions(id uuid PRIMARY KEY);`)
  for (const name of [
    '20260818000001_org_tenancy.sql', '20260819000004_org_card_accounts.sql',
    '20260819000003_card_swipe_events_and_permits.sql', '20260826000001_card_spend_buffer.sql',
    '20260826000002_card_buffer_reservation.sql', '20260826000003_card_buffer_refill_lock.sql',
    '20260826000004_card_buffer_reaudit_fixes.sql', '20260827000001_bridge_card_rail.sql',
    '20260827000002_bridge_card_rail_hardening.sql', '20260827000003_bridge_card_onboard_lock.sql',
    '20260325000001_ai_attribution_schema.sql', '20260819000001_rls_backfill_hardening.sql',
  ]) await db.exec(await readFile(`supabase/migrations/${name}`, 'utf8'))
  for (const name of (await readdir('supabase/migrations')).filter(n => /^202612.*\.sql$/.test(n)).sort())
    await db.exec(await readFile(`supabase/migrations/${name}`, 'utf8'))
  await db.query('INSERT INTO orgs(id,name,slug,owner_wallet) VALUES($1,$2,$3,$4)', [org, 'Fixture', 'fixture', wallet])
  await db.query(`INSERT INTO org_cards(id,org_id,member_wallet,provider,provider_card_token,issued_by)
    VALUES($1,$2,$3,'bridge','synthetic',$3)`, [card, org, wallet])
  await db.query('INSERT INTO card_spend_buffers(org_card_id,member_wallet,chain_id) VALUES($1,$2,84532)', [card, wallet])
  await db.exec("INSERT INTO bridge_webhook_events(event_id) VALUES('synthetic-existing')")
})
afterAll(async () => { await db.close() })

describe('DATABASE-01 bridge_webhook_events', () => {
  it('has RLS enabled', async () => {
    const { rows } = await db.query<{ on: boolean }>("SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'public.bridge_webhook_events'::regclass")
    expect(rows[0].on).toBe(true)
  })
  it.each(['anon', 'authenticated'])('%s cannot select, insert, update or delete', async role => {
    const codes = await as(role, async () => [
      await code(db.query('SELECT event_id FROM bridge_webhook_events')),
      await code(db.query("INSERT INTO bridge_webhook_events(event_id) VALUES('preclaim')")),
      await code(db.query("UPDATE bridge_webhook_events SET seen_at = now() WHERE event_id = 'synthetic-existing'")),
      await code(db.query("DELETE FROM bridge_webhook_events WHERE event_id = 'synthetic-existing'")),
    ])
    expect(codes).toEqual(['42501', '42501', '42501', '42501'])
  })
  it('service_role still inserts and gets 23505 on a replay (the route contract)', async () => {
    await as('service_role', async () => {
      await db.query("INSERT INTO bridge_webhook_events(event_id) VALUES('evt_service')")
      expect(await code(db.query("INSERT INTO bridge_webhook_events(event_id) VALUES('evt_service')"))).toBe('23505')
      expect((await db.query('SELECT 1 FROM bridge_webhook_events')).rows.length).toBe(2)
    })
  })
})

describe('DATABASE-02 card funding + refill contract', () => {
  it('exposes the exact org funding projection callers select', async () => {
    await as('service_role', () => db.query(
      'SELECT id, owner_wallet, treasury_vault_address, treasury_chain_id, card_funding_vault_address, card_funding_chain_id FROM orgs WHERE id = $1', [org]))
    expect(await code(db.query('UPDATE orgs SET card_funding_vault_address = $1 WHERE id = $2', [vault, org]))).toBe('23514')
    await as('service_role', () => db.query('UPDATE orgs SET card_funding_vault_address = $1, card_funding_chain_id = 84532 WHERE id = $2', [vault, org]))
  })

  it('keeps exactly one begin/end signature with the caller argument names and return types', async () => {
    const { rows } = await db.query<{ proname: string; args: string; ret: string }>(`
      SELECT proname, pg_get_function_identity_arguments(oid) AS args, pg_get_function_result(oid) AS ret
        FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('begin_card_refill','end_card_refill')
       ORDER BY proname`)
    expect(rows).toEqual([
      { proname: 'begin_card_refill', ret: 'jsonb',
        args: 'p_org_card_id uuid, p_amount numeric, p_now_secs bigint, p_lease_token uuid, p_refill_id text, p_member_wallet text, p_trigger text' },
      { proname: 'end_card_refill', ret: 'boolean', args: 'p_org_card_id uuid, p_lease_token uuid, p_refund numeric' },
    ])
  })

  it.each(['anon', 'authenticated'])('%s cannot execute card lock RPCs', async role => {
    const token = crypto.randomUUID()
    const codes = await as(role, async () => [
      await code(begin(token, refillId(99))),
      await code(end(token)),
      await code(db.query('SELECT public.begin_card_onboard($1)', [card])),
      await code(db.query('SELECT public.reconcile_card_reservations($1, now())', [card])),
    ])
    expect(codes).toEqual(['42501', '42501', '42501', '42501'])
  })

  it('claims atomically with a durable attempt, fences release by token, and guards source changes', async () => {
    const t1 = crypto.randomUUID(), t2 = crypto.randomUUID()
    await as('service_role', async () => {
      expect((await begin(t1, 'not-a-hash')).rows[0].r.status).toBe('invalid_attempt')
      const first = (await begin(t1, refillId(1))).rows[0].r
      expect(first).toEqual({ status: 'ok', allowed: '1000000' })
      const attempt = await db.query<{ status: string; amount_atomic: string; trigger: string }>(
        'SELECT status, amount_atomic::text, trigger FROM card_buffer_refills WHERE refill_id = $1', [refillId(1)])
      expect(attempt.rows).toEqual([{ status: 'pending', amount_atomic: '1000000', trigger: 'cron' }])
      expect((await begin(t2, refillId(2))).rows[0].r.status).toBe('in_flight')

      // Source change refused while an attempt is unresolved (bufferRefill.ts relies on this).
      expect(await code(db.query('UPDATE orgs SET card_funding_chain_id = 8453 WHERE id = $1', [org]))).toBe('23514')

      expect((await end(t2)).rows[0].r).toBe(false)          // foreign token: no release
      expect((await end(t1)).rows[0].r).toBe(true)           // owner releases
      expect((await end(t1)).rows[0].r).toBe(false)          // already released

      await db.query("UPDATE card_buffer_refills SET status = 'failed' WHERE refill_id = $1", [refillId(1)])
      await db.query('UPDATE orgs SET card_funding_chain_id = 8453 WHERE id = $1', [org])
      expect((await begin(t2, refillId(2))).rows[0].r.status).toBe('ok')
      // A duplicate refill id rolls back the whole claim: the lease stays with t2.
      await db.query("UPDATE card_buffer_refills SET status = 'failed' WHERE refill_id = $1", [refillId(2)])
      await db.query('UPDATE card_spend_buffers SET refill_in_progress_at = NULL WHERE org_card_id = $1', [card])
      expect(await code(begin(crypto.randomUUID(), refillId(2)))).toBe('23505')
      const lease = await db.query<{ t: string }>('SELECT refill_lease_token::text AS t FROM card_spend_buffers WHERE org_card_id = $1', [card])
      expect(lease.rows[0].t).toBe(t2)
    })
  })
})

describe('DATABASE-02 AI profile metadata', () => {
  it('accepts the register upsert payload and serves both read projections', async () => {
    await as('service_role', async () => {
      const services = [{ name: 'score', endpoint: 'https://example.test/score', version: '1' }]
      await db.query(`INSERT INTO ai_agent_profiles(address, erc8004_token_id, last_seen_at, metadata_url, agent_name,
          agent_description, x402_support, operational_status, services)
        VALUES($1, NULL, now(), $2, 'Agent', 'desc', true, 'active', $3::jsonb)
        ON CONFLICT (address) DO UPDATE SET metadata_url = EXCLUDED.metadata_url, agent_name = EXCLUDED.agent_name`,
      [wallet, 'https://example.test/api/agents/x/erc8004-metadata', JSON.stringify(services)])
      const meta = await db.query<{ services: unknown }>('SELECT agent_name, agent_description, x402_support, operational_status, services, erc8004_token_id FROM ai_agent_profiles WHERE address = $1', [wallet])
      expect(meta.rows[0].services).toEqual(services)
      await db.query('SELECT agent_name, agent_description, x402_support, operational_status, services, metadata_url FROM ai_agent_profiles WHERE address = $1', [wallet])
    })
  })
})
