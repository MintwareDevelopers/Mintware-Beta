import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { beforeEach, expect, vi } from 'vitest'
import { localReviewAsset } from './data'
import { exportLocalReview } from './export'
import { localActor, localScope } from './session'
import { createFactRepository } from '../facts/repository'
import { applyDecisions, contextForAsset, type Decision } from '../facts/review'
import { automaticReview } from '../facts/extract'
import { renderFact } from '../facts/render'
import { AssetVersionSchema } from '../domain'

const mock = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../access', () => ({ authenticateAssetActor: async () => '0x000000000000000000000000000000000000beef' }))
vi.mock('./session', async original => ({ ...await original<typeof import('./session')>(), localReviewSession: async () => ({}) }))
vi.mock('./client', () => ({ localReviewClient: async () => ({ rpc: mock.rpc }) }))
beforeEach(() => vi.resetAllMocks())

// JSONB emits object keys in byte-length / byte order; arrays retain append order.
function jsonb(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonb)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b))).map(([k, v]) => [k, jsonb(v)]))
}

it('exports the stored queue across approval, rejection, restart and stale documents, retaining the audit history', async () => {
  const rebuilt = await localReviewAsset()
  let stored = jsonb(rebuilt)
  const parsed = AssetVersionSchema.parse(stored)
  expect(parsed).toEqual(rebuilt) // Values are identical; serialization is not.
  const rawFirst = (asset: typeof rebuilt) => (asset.typedFacts!.extraction!.runA as { facts: { value: object }[] }).facts[0].value
  expect(Object.keys(rawFirst(rebuilt))).toEqual(['role', 'name'])
  expect(Object.keys(rawFirst(parsed))).toEqual(['name', 'role'])
  let history: Decision[] = [], stale = false
  mock.rpc.mockImplementation(async (name, args) => {
    if (name === 'agentic_monitor_worker') return { data: { findings: stale ? [{ kind: 'documents', chainId: parsed.token.chainId, subject: { assetId: localScope.assetId }, status: 'open' }] : [] }, error: null }
    if (args.p_operation === 'decide') history.push({ ...localScope, ...args.p_payload, reviewer: localActor, createdAt: `2026-12-11T18:0${history.length}:00Z`, timeToDecisionMs: 1 })
    return { data: { asset: stored, decisions: structuredClone(history) }, error: null }
  })
  const credentials = { accessToken: '', wallet: '', requestHost: 'localhost:3010' }
  let repository = createFactRepository()
  const compare = async () => {
    const live = await repository.queue(credentials, localScope)
    const output = await exportLocalReview()
    expect(output.summary.flags).toEqual(live.flags)
    expect(output.summary.investorSentences).toEqual(live.verified.map(f => renderFact(f).text))
    expect(output.summary.coverage).toEqual(live.coverage)
    expect(output.summary.documentsStale).toBe(live.documentsStale)
    expect(output.decisions.assets[localScope.assetId]).toEqual(history)
    return output
  }
  const initial = await repository.queue(credentials, localScope)
  const item = initial.queue.find(i => !i.missing && i.runA.length + i.runB.length === 1 && ![...i.runA, ...i.runB][0].blocked)!
  await repository.decide(credentials, localScope, { fingerprint: item.fingerprint, decision: 'approve' })
  const approved = await compare()
  expect(approved.summary.flags).toEqual([])
  const roundTripped = applyDecisions(rebuilt.typedFacts!, { ...contextForAsset(rebuilt), decisions: history }, automaticReview(rebuilt.typedFacts!))
  expect(roundTripped.flags).toEqual([])
  expect(roundTripped.verified.map(f => renderFact(f).text)).toEqual(approved.summary.investorSentences)
  stale = true
  const staleExport = await compare()
  expect(staleExport.summary.investorSentences).not.toEqual(approved.summary.investorSentences)
  expect(staleExport.summary.decisionsByKind.approve).toBe(1)
  stale = false
  await repository.decide(credentials, localScope, { fingerprint: item.fingerprint, decision: 'reject', reason: 'Test only' })
  const rejected = await compare()
  expect(rejected.summary.flags).toEqual([])
  expect(rejected.summary.decisionsByKind).toMatchObject({ approve: 1, reject: 1 })
  expect(rejected.summary.elapsedMs).toBe(60000)
  stored = JSON.parse(JSON.stringify(stored)); history = JSON.parse(JSON.stringify(history))
  repository = createFactRepository()
  expect(await compare()).toEqual(rejected)
  mock.rpc.mockResolvedValue({ data: null, error: Error('denied') })
  await expect(exportLocalReview()).rejects.toThrow('Review access denied')
}, 90_000) // PGlite migrations + restart; slow under full-suite load.
