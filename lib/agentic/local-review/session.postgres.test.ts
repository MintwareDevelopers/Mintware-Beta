import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { afterAll, beforeAll, beforeEach, expect, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { startTestPostgres } from '../../../tests/agentic/postgres-support'
import { startReviewDatabase } from './database'
import { localActor, localScope, sessionPath } from './session'
import { exportLocalReview } from './export'
import { localReviewClient } from './client'
import { AssetVersionSchema } from '../domain'
import { renderFact } from '../facts/render'
import { POST } from '@/app/api/agentic/review/[assetId]/route'
import type { Fact } from '../facts/schema'

// Isolate the runtime manifest from a person's running review session. All DB/RPC/auth/review code is real.
const state = vi.hoisted(() => ({ manifest: '' }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: (...args: Parameters<typeof fs.readFile>) => String(args[0]).endsWith('/agentic-local-review/session.json')
    ? Promise.resolve(state.manifest) : fs.readFile(...args) }
})
let db: Awaited<ReturnType<typeof startReviewDatabase>> | undefined
let directory: string
let unavailable: string | undefined
const password = randomBytes(24).toString('hex')
async function start() {
  const nonce = randomUUID()
  db = await startReviewDatabase(directory, password, nonce)
  state.manifest = JSON.stringify({ databaseUrl: db.databaseUrl, nonce, pid: process.pid })
  vi.stubEnv('AGENTIC_LOCAL_REVIEW_DATABASE_URL', db.databaseUrl)
}
beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('AGENTIC_LOCAL_REVIEW', 'true'); vi.stubEnv('AGENTIC_DOSSIER_ENABLED', 'true')
  directory = await mkdtemp(join(tmpdir(), 't14-review-'))
  // Probe infrastructure only; real application startup (including migrations)
  // and every restart below must still fail on regressions once it is available.
  const readiness = await startTestPostgres(join(directory, 'readiness'))
  if ('reason' in readiness) { unavailable = readiness.reason; return }
  await readiness.server.stop()
  await start()
}, 60000)
beforeEach(context => { if (unavailable) context.skip(unavailable) })
afterAll(async () => { try { await db?.close() } finally { if (directory) await rm(directory, { recursive: true, force: true }); vi.unstubAllEnvs() } })
const request = (decision?: unknown, scope = localScope, origin = 'http://localhost:3010') => POST(new Request(`http://localhost:3010/api/agentic/review/${scope.assetId}`, {
  method: 'POST', headers: { host: 'localhost:3010', origin, 'content-type': 'application/json' },
  body: JSON.stringify({ tenantId: scope.tenantId, version: scope.version, operation: decision ? 'decide' : 'queue', ...(decision ? { decision } : {}) }),
}), { params: Promise.resolve({ assetId: scope.assetId }) })

it('round-trips approve/reject through HTTP handler, repository and real service-role RPC; survives restart and exports', async () => {
  expect(sessionPath).toContain('tmp/agentic-local-review/session.json')
  const initial = await request(); expect(initial.status).toBe(200)
  const queue = await initial.json()
  const snapshot = await (await localReviewClient('localhost:3010')).rpc('agentic_fact_access', {
    p_operation: 'queue', p_tenant: localScope.tenantId, p_asset: localScope.assetId, p_version: localScope.version, p_actor: localActor,
  })
  const stored = AssetVersionSchema.parse(snapshot.data.asset)
  expect(stored).toEqual(db!.asset)
  const firstValue = (asset: typeof stored) => (asset.typedFacts!.extraction!.runA as { facts: { value: object }[] }).facts[0].value
  expect(Object.keys(firstValue(db!.asset))).toEqual(['role', 'name'])
  expect(Object.keys(firstValue(stored))).toEqual(['name', 'role'])
  const item = queue.queue.find((i: { missing: unknown; runA: { blocked: unknown }[]; runB: { blocked: unknown }[] }) => !i.missing && i.runA.length + i.runB.length === 1 && ![...i.runA, ...i.runB][0].blocked)
  expect(item).toBeDefined()
  const approved = await request({ fingerprint: item.fingerprint, decision: 'approve' })
  expect(approved.status).toBe(200)
  const a = await approved.json()
  expect(a.history).toHaveLength(1)
  const approvedExport = await exportLocalReview()
  expect(approvedExport.summary.flags).toEqual(a.flags)
  expect(approvedExport.summary.investorSentences).toEqual(a.verified.map((f: Fact) => renderFact(f).text))
  expect(a.history[0]).toMatchObject({ reviewer: localActor, decision: 'approve', ...localScope })
  expect(a.verified.some((f: { factId: string }) => f.factId === `reviewed-${item.fingerprint.slice(2, 22)}`)).toBe(true)
  expect((await request({ fingerprint: item.fingerprint, decision: 'reject', reason: '' })).status).toBe(403)
  const rejected = await request({ fingerprint: item.fingerprint, decision: 'reject', reason: 'Automated test only: unsupported detail.' })
  expect(rejected.status).toBe(200)
  const r = await rejected.json(); expect(r.history).toHaveLength(2); expect(r.flags).toEqual([])
  expect(r.verified.some((f: { factId: string }) => f.factId === `reviewed-${item.fingerprint.slice(2, 22)}`)).toBe(false)
  const beforeRestart = await exportLocalReview()
  expect(beforeRestart.summary.flags).toEqual(r.flags)
  expect(beforeRestart.summary.investorSentences).toEqual(r.verified.map((f: Fact) => renderFact(f).text))
  await db!.close(); db = undefined; await start()
  const restored = await (await request()).json()
  expect(restored.history).toEqual(r.history)
  const exported = await exportLocalReview()
  expect(exported.summary.decisionsByKind).toMatchObject({ approve: 1, reject: 1 })
  expect(exported.summary.flags).toEqual([])
  expect(exported.summary.flags).toEqual(restored.flags)
  expect(exported.summary.investorSentences).toEqual(restored.verified.map((f: Fact) => renderFact(f).text))
  expect(exported).toEqual(beforeRestart)
  expect(exported.summary.elapsedMs).toBeGreaterThanOrEqual(0)
  expect((await request(undefined, { ...localScope, version: 2 })).status).toBe(403)
  expect((await request(undefined, { ...localScope, tenantId: '00000000-0000-4000-8000-000000000002' })).status).toBe(403)
  expect((await request(undefined, localScope, 'https://evil.test')).status).toBe(403)
  await db!.admin.query('DELETE FROM agentic_asset_reviewers WHERE tenant_id=$1 AND wallet=$2', [localScope.tenantId, localActor])
  expect((await request()).status).toBe(403)
  await db!.close(); db = undefined; await start()
  expect((await request()).status).toBe(403) // Startup must not restore revoked authority.
}, 120000)
