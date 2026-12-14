import { readFile } from 'node:fs/promises'
import { CandidateSchema } from '../../lib/agentic/console/corrections'
import { FactBundleSchema } from '../../lib/agentic/facts/schema'
import { DecisionSchema, validateDecision, buildQueue, applyDecisions } from '../../lib/agentic/facts/review'
import { automaticReview } from '../../lib/agentic/facts/extract'
import { OnboardingPackageSchema } from '../../lib/agentic/onboarding/types'
import { DecisionInputSchema } from '../../lib/agentic/onboarding/store'
/** Accepted development cases only. No discovery outside the repository; no provider calls.
 * Replays the supported reviewer correction through the current validator/projection.
 * This is a regression of review behavior, not a claim that model extraction has improved. */
export async function evaluateReviewerCases(suite: 'facts' | 'onboarding') {
  const path = `evals/agentic/${suite}/reviewer-cases.jsonl`
  const text = await readFile(path, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e })
  const cases = text.trim().split('\n').filter(Boolean).map(line => CandidateSchema.parse(JSON.parse(line)))
  for (const c of cases) {
    if (c.suite !== suite) throw Error('reviewer_case_suite_mismatch')
    if (suite === 'facts') {
      const input = c.input as { bundle: unknown; context: Parameters<typeof buildQueue>[1] }
      const bundle = FactBundleSchema.parse(input.bundle), decision = DecisionSchema.parse(c.correction)
      const context = input.context ?? { tenantId: decision.tenantId, assetId: decision.assetId, version: decision.version }
      const { reviewer, createdAt, reasonCode, timeToDecisionMs, tenantId, assetId, version, ...command } = decision
      validateDecision(bundle, context, command)
      const applied = applyDecisions(bundle, { ...context, decisions: [...(context.decisions ?? []), decision] }, automaticReview(bundle))
      if (applied.flags.some(f => f.fingerprint === decision.fingerprint)) throw Error('accepted_correction_no_longer_applies')
    } else {
      const p = OnboardingPackageSchema.parse(c.agentOutput)
      const decision = c.correction as { action: string; packageFingerprint: string; reason: string }
      DecisionInputSchema.parse({ action: decision.action, packageFingerprint: decision.packageFingerprint, reason: decision.reason })
      if (decision.action !== 'return' || p.packageFingerprint !== decision.packageFingerprint) throw Error('returned_package_mismatch')
    }
  }
  return { suite, cases: cases.length, pass: true, costMicrousd: 0 }
}
