import { recordCorrection } from '../console/corrections'
import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { OpsStore, digest } from '../ops/store'
import { TaskPlanSchema, TaskMutationSchema } from '../tasks'
import { OnboardingPackageSchema, fingerprint, type OnboardingPackage } from './types'
import { packageFingerprint } from './build'

export const DecisionInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), packageFingerprint: fingerprint }).strict(),
  z
    .object({
      action: z.literal('return'),
      packageFingerprint: fingerprint,
      reason: z.string().trim().min(1).max(2000),
    })
    .strict(),
])
/** Local, append-only task-approval projection, reusing T15's synced event store and T2 task schemas.
 * No production approval, publication, registry admission or transaction authority is granted. */
export class OnboardingStore {
  private readonly log: OpsStore
  constructor(root = 'tmp/agentic-onboarding') {
    this.log = new OpsStore(root)
  }
  async read(assetId: string) {
    const events = (await this.log.entries()).filter((e) => e.assetId === assetId)
    const last = events.filter((e) => e.kind === 'onboarding_package').at(-1)
    if (!last) throw Error('package_not_found')
    const package_ = OnboardingPackageSchema.parse(last.package)
    if (packageFingerprint(package_) !== package_.packageFingerprint)
      throw Error('package_fingerprint_mismatch')
    for (const decision of events.filter(e => e.kind === 'onboarding_decision' && e.action === 'return')) {
      const original = events.slice(0, events.indexOf(decision)).findLast(e => e.kind === 'onboarding_package' && (e.package as OnboardingPackage)?.packageFingerprint === decision.packageFingerprint)
      if (original && decision.reviewer === 'local-session-reviewer') await recordCorrection(String(decision.reviewer), {
        suite: 'onboarding', agent: 'wrap', createdAt: String(decision.createdAt),
        input: original.input ?? { assetId, intakeFingerprint: (original.package as OnboardingPackage).intakeFingerprint, missing: 'Historical save did not retain full builder input.' },
        agentOutput: original.package, correction: decision,
      })
    }
    return { package: package_, decisions: events.filter((e) => e.kind === 'onboarding_decision') }
  }
  async save(input: OnboardingPackage, builderInput?: unknown) {
    const p = OnboardingPackageSchema.parse(input)
    if (packageFingerprint(p) !== p.packageFingerprint) throw Error('package_fingerprint_mismatch')
    const unlock = await this.log.lock(p.assetId)
    try {
      await this.log.append({
        kind: 'onboarding_package',
        assetId: p.assetId,
        package: p,
        input: builderInput,
        createdAt: new Date().toISOString(),
      })
    } finally {
      await unlock()
    }
  }
  async decide(assetId: string, input: unknown, reviewer: string) {
    const decision = DecisionInputSchema.parse(input)
    if (!reviewer.trim()) throw Error('reviewer_required')
    const unlock = await this.log.lock(assetId)
    try {
      const current = await this.read(assetId)
      const p = current.package
      if (decision.packageFingerprint !== p.packageFingerprint) throw Error('stale_package')
      if (current.decisions.some((d) => d.packageFingerprint === p.packageFingerprint))
        throw Error('package_already_decided')
      if (decision.action === 'approve' && (p.status !== 'ready_for_signoff' || !p.launchPackage))
        throw Error('package_not_ready')
      const expiresAt = new Date(Date.now() + 3600000).toISOString()
      const plan = TaskPlanSchema.parse({
        action: 'prepare_issuer_package',
        assetId,
        assetVersion: 1,
        chainId: p.chainId,
        inputDigest: p.packageFingerprint,
        templateVersion: 'onboarding-v1',
        policyVersion: 'preparation-v1',
        expiresAt,
        executable: false,
      })
      const mutation = TaskMutationSchema.parse(
        decision.action === 'approve'
          ? { operation: 'approve', expectedRevision: 1, planDigest: digest(plan), expiresAt }
          : { operation: 'cancel', expectedRevision: 1 },
      )
      await this.log.append({
        kind: 'onboarding_decision',
        id: randomUUID(),
        assetId,
        ...decision,
        reviewer,
        createdAt: new Date().toISOString(),
        plan,
        mutation,
        localOnly: true,
      })
      return this.read(assetId)
    } finally {
      await unlock()
    }
  }
}
