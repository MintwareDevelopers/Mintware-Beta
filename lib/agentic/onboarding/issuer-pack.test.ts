import { expect, it } from 'vitest'
import { filledPack } from '@/evals/agentic/nav/pack'
import { checkIssuerPack, packFingerprint } from './issuer-pack'
it('filled signed sample passes completeness, without a legal opinion', () => {
  const f = filledPack()
  expect(checkIssuerPack(f.pack, f.source, f.approval)).toEqual({ complete: true, missing: [], invalid: [], counselReviewRequired: true })
})
it('partial pack lists missing fields and invalidates approval after edits', () => {
  const f = filledPack()
  delete f.pack.fields.notice
  delete f.pack.fields.cadence
  expect(checkIssuerPack(f.pack, f.source, f.approval).missing).toEqual(['notice', 'cadence', 'reviewerApproval'])
})
it('wrong fact types, roles, citations and unsigned metadata fail even with review', () => {
  const f = filledPack()
  f.pack.signedBy = ''
  f.pack.fields.administrator = f.pack.fields.issuer
  f.pack.fields.notice!.citations[0].quote = 'This is a fabricated source quotation that never appeared in the agreement.'
  f.approval.fingerprint = packFingerprint(f.pack, f.source)
  const result = checkIssuerPack(f.pack, f.source, f.approval)
  expect(result.complete).toBe(false)
  expect(result.missing).toContain('signedBy')
  expect(result.invalid).toEqual(['notice', 'administrator'])
})
