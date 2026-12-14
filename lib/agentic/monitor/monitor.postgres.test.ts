import { it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startTestPostgres } from '../../../tests/agentic/postgres-support'
import pg from 'pg'
import { databaseCases } from './db-cases'
it('real Postgres: isolated monitor migration, grants and lifecycle', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'mw-monitor-pg-'))
  const startup = await startTestPostgres(directory)
  if ('reason' in startup) {
    await rm(directory, { recursive: true, force: true })
    context.skip(startup.reason)
    return
  }
  const { server, port } = startup
  const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres' })
  try { await client.connect(); await databaseCases((sql, params) => client.query(sql, params)) }
  finally { await client.end(); await server.stop(); await rm(directory, { recursive: true, force: true }) }
}, 60000)
