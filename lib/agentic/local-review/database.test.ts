import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { PGlite } from '@electric-sql/pglite'
import { expect } from 'vitest'
import { initializeReviewDatabase } from './database'
import { localActor, localScope } from './session'
import { contextForAsset, applyDecisions, validateDecision } from '../facts/review'
import { automaticReview } from '../facts/extract'

it('WASM bootstrap applies every migration, preserves decisions on restart and never regrants a revoked reviewer (not a real-Postgres substitute)', async () => {
  const db = new PGlite()
  const admin = { query: async (sql: string, values?: unknown[]) => {
    const result = values ? await db.query<Record<string, unknown>>(sql, values) : (await db.exec(sql)).at(-1)!
    return { rows: result.rows as Record<string, unknown>[], rowCount: result.rows.length }
  } }
  try {
    const asset = await initializeReviewDatabase(admin, '11111111-1111-4111-8111-111111111111')
    const rpc = async (operation: string, payload: unknown = null, expected: unknown = null) => {
      const result = await db.query<{ value: { asset: typeof asset; decisions: unknown[] } }>('SELECT agentic_fact_access($1,$2,$3,$4,$5,$6,$7) AS value', [operation, localScope.tenantId, localScope.assetId, localScope.version, localActor, payload, expected])
      return result.rows[0].value
    }
    await db.exec('SET ROLE service_role')
    const snapshot = await rpc('queue')
    const context = contextForAsset(asset)
    const queue = applyDecisions(asset.typedFacts!, context, automaticReview(asset.typedFacts!)).queue
    const item = queue.find(i => !i.missing && i.runA.length + i.runB.length === 1 && ![...i.runA, ...i.runB][0].blocked)!
    const approved = await rpc('decide', validateDecision(asset.typedFacts!, context, { fingerprint: item.fingerprint, decision: 'approve' }), { bundle: asset.typedFacts, decisions: snapshot.decisions })
    expect(approved.decisions).toHaveLength(1)
    const rejected = await rpc('decide', validateDecision(asset.typedFacts!, context, { fingerprint: item.fingerprint, decision: 'reject', reason: 'Test only' }), { bundle: asset.typedFacts, decisions: approved.decisions })
    expect(rejected.decisions).toHaveLength(2)
    await db.exec('RESET ROLE')
    expect(await initializeReviewDatabase(admin, '22222222-2222-4222-8222-222222222222')).toEqual(asset)
    await db.exec('SET ROLE service_role')
    expect((await rpc('queue')).decisions).toEqual(rejected.decisions)
    await db.exec('RESET ROLE')
    await db.query('DELETE FROM agentic_asset_reviewers WHERE tenant_id=$1 AND wallet=$2', [localScope.tenantId, localActor])
    await initializeReviewDatabase(admin, '33333333-3333-4333-8333-333333333333')
    await db.exec('SET ROLE service_role')
    await expect(rpc('queue')).rejects.toThrow('Review access denied')
  } finally { await db.close() }
}, 60000)
