// OFFCHAIN-MONEY-07 (2026-12 self-audit): migration-level regression for the atomic treasury pay cap.
// Offline only: in-memory PGlite, synthetic rows, no Supabase client, env file, or network.
// PGlite is single-connection, so the two "concurrent" calls are issued together and serialize; the
// property proven is that the cap check reads the rows the previous call inserted in the same
// function (check + insert are one statement-level transaction under the per-org advisory lock).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'

const db = new PGlite()
const org = '00000000-0000-4000-8000-0000000000b1'
const member = `0x${'a'.repeat(40)}`
const vendor = `0x${'b'.repeat(40)}`

const row = (amount: string, over: Record<string, unknown> = {}) => ({
  org_id: org, spend_type: 'vendor_pay', provider: 'treasury', provider_event_ref: null, batch_id: null,
  initiated_by: member, initiator_role: 'manager', from_wallet: null, to_wallet: vendor,
  amount_atomic_usdc: amount, asset: 'USDC', chain_id: 84532, category: null, memo: null,
  status: 'recorded', settled: false, settle_tx: null, ...over,
})
type R = { ok: boolean; reason?: string; ids?: string[]; spent_today: string }
const call = (cap: string | null, rows: unknown[], who = member) =>
  db.query<{ r: R }>(
    `SELECT public.record_treasury_spend_within_cap(p_org_id => $1, p_initiated_by => $2, p_cap_atomic => $3, p_rows => $4) AS r`,
    [org, who, cap, JSON.stringify(rows)],
  ).then((q) => q.rows[0].r)
async function as<T>(role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${role}`)
  try { return await fn() } finally { await db.exec('RESET ROLE') }
}
const count = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM treasury_spend_events')).rows[0].n

beforeAll(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;`)
  for (const name of [
    '20260818000001_org_tenancy.sql', '20260829000001_treasury_spend_ledger.sql',
    '20261218000027_treasury_spend_within_cap.sql',
  ]) await db.exec(await readFile(`supabase/migrations/${name}`, 'utf8'))
  await db.query('INSERT INTO orgs(id,name,slug,owner_wallet) VALUES($1,$2,$3,$4)', [org, 'Fixture', 'fixture', member])
})
afterAll(async () => { await db.close() })

describe('record_treasury_spend_within_cap', () => {
  it('two pays that together exceed the cap cannot both succeed', async () => {
    await db.exec('DELETE FROM treasury_spend_events')
    const results = await as('service_role', () => Promise.all([
      call('100000000', [row('60000000')]),
      call('100000000', [row('60000000')]),
    ]))
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, reason: 'over_cap', spent_today: '60000000' })
    expect(await count()).toBe(1)
  })

  it('allows spend up to the cap, counts batches cumulatively, and ignores failed rows', async () => {
    await db.exec('DELETE FROM treasury_spend_events')
    const a = await call('100000000', [row('40000000'), row('20000000')])
    expect(a.ok).toBe(true)
    expect(a.ids).toHaveLength(2)
    expect((await call('100000000', [row('40000001')])).reason).toBe('over_cap')
    await db.exec("UPDATE treasury_spend_events SET status = 'failed' WHERE amount_atomic_usdc = '40000000'")
    expect((await call('100000000', [row('80000000')])).ok).toBe(true)
  })

  it('null cap = uncapped; 0 cap = never', async () => {
    await db.exec('DELETE FROM treasury_spend_events')
    expect((await call(null, [row('999999999999')])).ok).toBe(true)
    expect((await call('0', [row('1')])).reason).toBe('over_cap')
  })

  it('rejects rows for another org/initiator or with a non-positive amount', async () => {
    const code = async (p: Promise<unknown>) => { try { await p; return undefined } catch (e) { return (e as { code?: string }).code } }
    expect(await code(call('100', [row('1', { initiated_by: vendor })]))).toBe('22023')
    expect(await code(call('100', [row('0')]))).toBe('22023')
    expect(await code(call('100', [row('1.5')]))).toBe('22023')
  })

  it('EXECUTE is service_role only', async () => {
    for (const role of ['anon', 'authenticated']) {
      await expect(as(role, () => call(null, [row('1')]))).rejects.toMatchObject({ code: '42501' })
    }
  })
})
