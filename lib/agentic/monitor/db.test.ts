import { it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { databaseCases } from './db-cases'
it('WASM Postgres: lifecycle, tenant/role boundaries, append-only events (not real Postgres)', async () => {
  const db = new PGlite()
  try { await databaseCases((sql, params) => params ? db.query(sql, params) : db.exec(sql).then(result => result.at(-1))) } finally { await db.close() }
}, 30000)
