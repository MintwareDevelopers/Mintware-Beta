import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { localReviewAsset, recordingDirectory, reviewExport } from './data'
import { decisionInputs } from '../../../evals/agentic/facts/decisions'
import { automaticReview } from '../facts/extract'
import { applyDecisions, contextForAsset, validateDecision, type Decision } from '../facts/review'
import { localScope, localActor } from './session'
it('seeds the exact blind-run replay queue without fixture decisions or a verified token identity', async () => {
  const asset = await localReviewAsset()
  const [replay] = await decisionInputs([`${recordingDirectory}/runA`, `${recordingDirectory}/runB`])
  expect(asset.typedFacts).toEqual(replay.bundle)
  expect(asset.status).toBe('draft'); expect(asset.instrument).toBe('unknown')
  expect(asset.factDecisions).toBeUndefined(); expect(asset.review).toBeNull()
  const result = applyDecisions(asset.typedFacts!, contextForAsset(asset), automaticReview(asset.typedFacts!))
  expect(result.verified).toHaveLength(2)
  expect(result.queue.length).toBeGreaterThan(10)
  expect(result.history).toEqual([])
  expect(result.identityBlocked).toBe(false)
  expect(reviewExport({ ...result, documentsStale: false }).summary.elapsedMs).toBeNull()
  const item = result.queue.find(i => !i.missing && i.runA.length + i.runB.length === 1 && ![...i.runA, ...i.runB][0].blocked)!
  expect(item).toBeDefined()
  const decision = validateDecision(asset.typedFacts!, contextForAsset(asset), { fingerprint: item.fingerprint, decision: 'approve' })
  const first: Decision = { ...localScope, ...decision, reviewer: localActor, createdAt: '2026-12-11T18:00:00Z', timeToDecisionMs: 1 }
  const second: Decision = { ...localScope, reviewer: localActor, timeToDecisionMs: 60001, ...validateDecision(asset.typedFacts!, { ...contextForAsset(asset), decisions: [first] }, { fingerprint: item.fingerprint, decision: 'reject', reason: 'Test only' }), createdAt: '2026-12-11T18:01:00Z' }
  const output = reviewExport({ ...applyDecisions(asset.typedFacts!, { ...contextForAsset(asset), decisions: [first, second] }, automaticReview(asset.typedFacts!)), documentsStale: false })
  expect(output.decisions.label).toContain('test data')
  expect(output.summary.elapsedMs).toBe(60000)
  expect(output.summary.decisionsByKind).toMatchObject({ approve: 1, reject: 1 })
  expect(output.summary.flags).toEqual([])
  expect(output.summary.disclosures.join(' ')).not.toContain('(fact ')
}, 30000)
