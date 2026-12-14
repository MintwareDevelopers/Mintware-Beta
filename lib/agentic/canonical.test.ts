import { sourceIt as it } from '../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { canonicalJson } from './canonical'
import { digest as operationsDigest } from './ops/store'
import { digest as launchDigest } from './launch/artifact'

it('preserves JSON semantics, arrays and exact bigint values', () => {
  expect(canonicalJson({ z: [3, 1, 2], a: { b: 2, a: 1 }, omitted: undefined })).toBe(
    '{"a":{"a":1,"b":2},"z":[3,1,2]}',
  )
  expect(canonicalJson({ value: 9007199254740993n })).toBe('{"value":"9007199254740993"}')
  expect(canonicalJson({ value: 'A  B' })).not.toBe(canonicalJson({ value: 'A B' }))
  expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]))
  expect(() => canonicalJson(undefined)).toThrow('fingerprint_requires_json_value')
})

it('keeps package, plan and prepared-transaction digests stable through real JSONB reordering', async () => {
  const database = new PGlite()
  const value = {
    transaction: { snapshotBlock: '123', to: '0x1234', value: 0 },
    package: { role: 'issuer', name: 'Example' },
    plan: [{ z: 2, a: 1 }],
  }
  try {
    const result = await database.query<{ value: typeof value }>('select $1::jsonb as value', [
      JSON.stringify(value),
    ])
    const stored = result.rows[0].value
    expect(stored).toEqual(value)
    expect(JSON.stringify(stored)).not.toBe(JSON.stringify(value))
    expect(canonicalJson(stored)).toBe(canonicalJson(value))
    expect(operationsDigest(stored)).toBe(operationsDigest(value))
    expect(launchDigest(stored)).toBe(launchDigest(value))
    expect(operationsDigest({ ...stored, plan: [...stored.plan, { z: 3, a: 1 }] })).not.toBe(
      operationsDigest(value),
    )
  } finally {
    await database.close()
  }
}, 30000)

it('keeps fact approvals and latest rejection stable through JSONB while changed evidence invalidates them', async () => {
  const { localReviewAsset } = await import('./local-review/data')
  const { buildQueue, contextForAsset, validateDecision, applyDecisions } = await import(
    './facts/review'
  )
  const { automaticReview } = await import('./facts/extract')
  const { FactBundleSchema } = await import('./facts/schema')
  const asset = await localReviewAsset()
  const bundle = asset.typedFacts!
  const context = contextForAsset(asset)
  const database = new PGlite()
  try {
    const result = await database.query<{ value: unknown }>('select $1::jsonb as value', [
      JSON.stringify(bundle),
    ])
    const stored = FactBundleSchema.parse(result.rows[0].value)
    const queue = buildQueue(bundle, context)
    expect(JSON.stringify(stored.extraction)).not.toBe(JSON.stringify(bundle.extraction))
    expect(buildQueue(stored, context).map((item) => item.fingerprint)).toEqual(
      queue.map((item) => item.fingerprint),
    )
    const item = queue.find(
      (item) =>
        !item.missing &&
        item.runA.length + item.runB.length === 1 &&
        ![...item.runA, ...item.runB][0].blocked,
    )!
    const approval = {
      tenantId: context.tenantId,
      assetId: context.assetId,
      version: context.version,
      ...validateDecision(bundle, context, { fingerprint: item.fingerprint, decision: 'approve' }),
      reviewer: `0x${'a'.repeat(40)}`,
      createdAt: '2026-12-11T18:00:00Z',
      timeToDecisionMs: 1,
    }
    const approved = applyDecisions(
      stored,
      { ...context, decisions: [approval] },
      automaticReview(stored),
    )
    expect(approved.flags).toEqual([])
    const rejection = {
      ...approval,
      value: undefined,
      ...validateDecision(
        stored,
        { ...context, decisions: [approval] },
        { fingerprint: item.fingerprint, decision: 'reject', reason: 'Regression test' },
      ),
      createdAt: '2026-12-11T18:01:00Z',
    }
    const rejected = applyDecisions(
      stored,
      { ...context, decisions: [approval, rejection] },
      automaticReview(stored),
    )
    expect(rejected.flags).toEqual([])
    expect(
      rejected.queue.find((row) => row.fingerprint === item.fingerprint)?.decision?.decision,
    ).toBe('reject')
    const changed = structuredClone(stored)
    changed.sources[0].contentHash = `0x${'f'.repeat(64)}`
    expect(
      applyDecisions(changed, { ...context, decisions: [approval] }, automaticReview(changed))
        .flags,
    ).toEqual([{ fingerprint: item.fingerprint, reason: 'needs_re_review:stale_fingerprint' }])
  } finally {
    await database.close()
  }
}, 60000)
