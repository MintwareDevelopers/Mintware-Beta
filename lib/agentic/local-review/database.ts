import assert from 'node:assert/strict'
import { access, mkdir, readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import { freePort } from '../demo/runtime'
import { localActor, localScope } from './session'
import { localReviewAsset } from './data'

export async function startReviewDatabase(directory: string, password: string, nonce: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const port = await freePort()
  const server = new EmbeddedPostgres({ databaseDir: directory, user: 'postgres', password, port, persistent: true,
    initdbFlags: ['--locale=C', '--encoding=UTF8'], postgresFlags: ['-h', '127.0.0.1', '-k', ''], onLog: () => {} })
  const admin = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password, database: 'postgres' })
  let started = false
  const close = async () => { try { await admin.end() } finally { if (started) await server.stop() } }
  try {
    if (!await access(resolve(directory, 'PG_VERSION')).then(() => true, () => false)) await server.initialise()
    await server.start(); started = true; await admin.connect()
    const asset = await initializeReviewDatabase(admin, nonce)
    return { asset, admin, close, databaseUrl: `postgresql://postgres:${password}@127.0.0.1:${port}/postgres` }
  } catch (error) { await close().catch(() => {}); throw error }
}

/** Shared bootstrap for the launcher and offline SQL checks. Real-Postgres coverage remains separate. */
export async function initializeReviewDatabase(admin: { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> }, nonce: string) {
  await admin.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
  END $$;
  CREATE TABLE IF NOT EXISTS agentic_local_migrations(name text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS agentic_local_session(singleton boolean PRIMARY KEY CHECK(singleton), nonce uuid NOT NULL);
  REVOKE ALL ON agentic_local_session, agentic_local_migrations FROM PUBLIC, anon, authenticated, service_role;`)
  const names = ['20260818000001_org_tenancy.sql', ...(await readdir('supabase/migrations')).filter(n => n.includes('_agentic_') && n.endsWith('.sql')).sort()]
  for (const name of names) {
    if ((await admin.query('SELECT 1 FROM agentic_local_migrations WHERE name=$1', [name])).rowCount) continue
    // Existing migrations carry their own BEGIN/COMMIT. Record within that same transaction.
    const sql = (await readFile(`supabase/migrations/${name}`, 'utf8')).replace(/^BEGIN;\s*|^COMMIT;\s*/gm, '')
    await admin.query('BEGIN')
    try { await admin.query(sql); await admin.query('INSERT INTO agentic_local_migrations VALUES($1)', [name]); await admin.query('COMMIT') }
    catch (error) { await admin.query('ROLLBACK'); throw error }
  }
  const asset = await localReviewAsset()
  await admin.query('BEGIN')
  try {
    await admin.query("INSERT INTO orgs(id,owner_wallet,name,slug) VALUES($1,$2,'Local document review','agentic-local-review') ON CONFLICT DO NOTHING", [localScope.tenantId, '0x000000000000000000000000000000000000cafe'])
    const saved = (await admin.query('SELECT payload FROM agentic_asset_versions WHERE tenant_id=$1 AND asset_id=$2 AND version=$3', [localScope.tenantId, localScope.assetId, localScope.version])).rows[0]
    if (saved) assert.deepEqual(saved.payload, asset, 'Seed changed: export decisions before --reset; saved versions are immutable')
    else {
      // Admin provisioning only on first seed; a revoked grant stays revoked across restarts.
      await admin.query('INSERT INTO agentic_asset_reviewers VALUES($1,$2)', [localScope.tenantId, localActor])
      await admin.query("SELECT agentic_asset_access('create',$1,$2,$3,$4,$5)", [localScope.tenantId, localScope.assetId, localScope.version, '0x000000000000000000000000000000000000cafe', asset])
    }
    await admin.query('INSERT INTO agentic_local_session VALUES(true,$1) ON CONFLICT(singleton) DO UPDATE SET nonce=excluded.nonce', [nonce])
    await admin.query('COMMIT')
  } catch (error) { await admin.query('ROLLBACK'); throw error }
  return asset
}
