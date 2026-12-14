import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { beforeEach, expect, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const mock = vi.hoisted(() => ({ record: vi.fn(), rpc: vi.fn(), actor: '0x000000000000000000000000000000000000beef' }))
vi.mock('./corrections', () => ({ recordCorrection: mock.record }))
vi.mock('../access', () => ({ authenticateAssetActor: async () => mock.actor }))
vi.mock('../local-review/session', () => ({ localReviewSession: async () => ({}), localScope: { tenantId: '00000000-0000-4000-8000-000000000001', assetId: 'martelinvest', version: 1 } }))
vi.mock('../local-review/client', () => ({ localReviewClient: async () => ({ rpc: mock.rpc }) }))
import { localReviewAsset } from '../local-review/data'
import { buildQueue, contextForAsset, validateDecision } from '../facts/review'
import { createFactRepository } from '../facts/repository'
import { OnboardingStore } from '../onboarding/store'
import { loadFixture } from '../onboarding/fixtures'
import { buildOnboarding } from '../onboarding/build'
beforeEach(() => vi.clearAllMocks())
it.each(['reject', 'edit'] as const)('captures only committed %s corrections with the stored human identity and full input/output', async action => {
  const asset = await localReviewAsset(), scope = { tenantId: asset.tenantId, assetId: asset.assetId, version: asset.version }
  const queue = buildQueue(asset.typedFacts!, contextForAsset(asset))
  const item = action === 'reject' ? queue.find(q => q.missing)! : queue.find(q => {
    try { validateDecision(asset.typedFacts!, contextForAsset(asset), { fingerprint: q.fingerprint, decision: 'edit', value: q.runA[0]?.fact, reason: 'Dev case: retain only the cited fact.' }, queue); return true } catch { return false }
  })!
  expect(item).toBeDefined()
  const command = { fingerprint: item.fingerprint, decision: action, ...(action === 'edit' ? { value: item.runA[0].fact } : {}), reason: 'Dev case: evidence must establish the stated right.' }
  let denied = false
  mock.rpc.mockImplementation(async (name, args) => {
    if (name === 'agentic_monitor_worker') return { data: { findings: [] } }
    if (args.p_operation === 'decide') return denied ? { error: 'denied' } : { data: { asset, decisions: [{ ...scope, ...args.p_payload, reviewer: mock.actor, createdAt: '2026-12-13T00:00:00Z', timeToDecisionMs: 1 }] } }
    return { data: { asset, decisions: [] } }
  })
  const repo = createFactRepository(), credentials = { accessToken: '', wallet: 'agent:intake', requestHost: '127.0.0.1:3010' }
  await repo.decide(credentials, scope, command)
  expect(mock.record).toHaveBeenCalledWith(mock.actor, expect.objectContaining({ suite: 'facts', input: expect.objectContaining({ bundle: asset.typedFacts }), agentOutput: expect.objectContaining({ reason: item.reason }), correction: expect.objectContaining({ decision: action, reviewer: mock.actor }) }))
  mock.record.mockClear(); denied = true
  await expect(repo.decide(credentials, scope, { fingerprint: item.fingerprint, decision: 'reject', reason: 'Agent attempt' })).rejects.toThrow('Review access denied')
  expect(mock.record).not.toHaveBeenCalled()
}, 30000)
it('a returned saved package retains a durable source for candidate recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 't38b-onboarding-'))
  try {
    const store = new OnboardingStore(root), { intake, evidence } = await loadFixture('synthetic-wrapper')
    const p = await buildOnboarding(intake, evidence)
    await store.save(p, { intake, evidence })
    await store.decide(p.assetId, { action: 'return', packageFingerprint: p.packageFingerprint, reason: 'Dev case: reviewer requests clearer custody disclosure.' }, 'local-session-reviewer')
    expect(mock.record).toHaveBeenCalledWith('local-session-reviewer', expect.objectContaining({ agentOutput: p, correction: expect.objectContaining({ action: 'return' }) }))
    mock.record.mockClear()
    await store.read(p.assetId)
    expect(mock.record).toHaveBeenCalledOnce()
  } finally { await rm(root, { recursive: true, force: true }) }
})
