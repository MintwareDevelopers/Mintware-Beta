import { randomUUID } from 'node:crypto'
import type { Hash } from 'viem'
import { createTaskRepository } from '../taskRepository'
import { createAssetRepository } from '../assetRepository'
import { createPreparationWorker } from '../attempts'
import { authenticateAssetActor } from '../access'
import { digest } from '../launch/artifact'
import { agenticChains } from '../chains'
import { prepare, type JourneyPlan } from './prepare'
import { readJourneyPlan, storeJourneyPlan } from './artifact'
import { eligibility, type JourneyInput } from './eligibility'
import { quote } from './quote'
import { journeyClient } from './client'
import type { JourneyProvider } from './explain'
import { confirm } from './confirm'
import { readImpact } from '../monitor/repository'
import { notices } from '../monitor/checks'
type Credentials = { accessToken: string; wallet: string }
type Scope = { tenantId: string; taskId: string }
/** Trusted operator entry point, using the same authenticated published asset repository as review. */
export async function prepareJourneyTask(args: {
  credentials: Credentials
  scope: Scope
  assetId: string
  assetVersion: number
  chainId: number
  engine: JourneyInput['engine']
  intent: JourneyInput['intent']
  provider: JourneyProvider
}) {
  const asset = await createAssetRepository().read(args.credentials, {
    tenantId: args.scope.tenantId,
    assetId: args.assetId,
    version: args.assetVersion,
  })
  if (!asset) throw Error('asset_not_published')
  const result = await prepare(
    {
      asset,
      chainId: args.chainId,
      engine: args.engine,
      wallet: args.credentials.wallet as `0x${string}`,
      intent: args.intent,
    },
    args.provider,
  )
  if (!result.ok) return result
  const inputDigest = await storeJourneyPlan(result.plan)
  const task = await createTaskRepository().mutate(args.credentials, args.scope, {
    operation: 'create',
    expectedRevision: 0,
    plan: {
      action: 'prepare_investor_plan',
      assetId: asset.assetId,
      assetVersion: asset.version,
      chainId: args.chainId,
      inputDigest,
      templateVersion: 'journey-v1',
      policyVersion: 'preparation-v1',
      expiresAt: result.plan.expiresAt,
      executable: false,
    },
  })
  return { ok: true as const, task, plan: result.plan }
}
const defaults = () => ({
  tasks: createTaskRepository(),
  assets: createAssetRepository(),
  worker: createPreparationWorker(),
  artifact: readJourneyPlan,
  authenticate: authenticateAssetActor,
  eligibility,
  quote,
  client: journeyClient,
  confirm,
  now: Date.now,
})
export type JourneyDependencies = ReturnType<typeof defaults>
export async function reviewJourney(
  credentials: Credentials,
  scope: Scope,
  operation:
    | { kind: 'read' }
    | { kind: 'approve'; expectedRevision: number; planDigest: string }
    | { kind: 'confirm'; hash: Hash },
  deps = defaults(),
) {
  const actor = await deps.authenticate(credentials.accessToken, credentials.wallet)
  let task = await deps.tasks.read(credentials, scope)
  const p = task.plan
  if (
    task.principal !== actor ||
    p.action !== 'prepare_investor_plan' ||
    p.templateVersion !== 'journey-v1'
  )
    throw Error('not_investor_task')
  const plan = await deps.artifact(p.inputDigest)
  const asset = await deps.assets.read(credentials, {
    tenantId: scope.tenantId,
    assetId: p.assetId,
    version: p.assetVersion,
  })
  if (
    !asset ||
    asset.status !== 'published' ||
    plan.tenantId !== scope.tenantId ||
    plan.assetId !== p.assetId ||
    plan.assetVersion !== p.assetVersion ||
    plan.dossierDigest !== digest(asset) ||
    plan.chainId !== p.chainId ||
    plan.wallet.toLowerCase() !== credentials.wallet.toLowerCase() ||
    Date.parse(plan.expiresAt) !== Date.parse(p.expiresAt) ||
    digest(plan) !== p.inputDigest ||
    agenticChains[p.chainId]?.kind !== 'testnet' ||
    Date.parse(plan.expiresAt) - Date.parse(plan.createdAt) > 600000
  )
    throw Error('journey_binding_mismatch')
  if (operation.kind === 'confirm') {
    if (task.state !== 'result_ready' || task.result?.artifactDigest !== p.inputDigest)
      throw Error('journey_not_prepared')
    const settlement = await deps.confirm(plan, operation.hash, deps.client(p.chainId))
    return {
      task,
      plan,
      monitoringNotices: settlement.monitoringNotices,
      findingsSincePreparation: settlement.findingsSincePreparation,
      settlement,
    }
  }
  const monitoring = await readImpact(plan, Math.floor(Date.parse(plan.createdAt) / 1000))
  const monitoringNotices = [...new Set(monitoring.map((f) => notices[f.kind]))]
  const invalidated = monitoring.some(
    (f) =>
      f.severity === 'critical' ||
      (f.lastCriticalAt ?? 0) >= Math.floor(Date.parse(plan.createdAt) / 1000),
  )
  if (invalidated)
    return {
      task,
      plan,
      monitoringNotices,
      validation: {
        ok: false as const,
        reason: 'market_changed',
        fixer: 'Contact the routed operator or issuer; create a new plan',
      },
    }
  if (deps.now() >= Date.parse(plan.expiresAt))
    return {
      task,
      plan,
      monitoringNotices,
      validation: {
        ok: false as const,
        reason: 'observation_expired',
        fixer: 'Investor: create a fresh plan',
      },
    }
  const input: JourneyInput = {
    asset,
    chainId: p.chainId,
    engine: plan.engine,
    wallet: plan.wallet,
    intent: plan.intent,
  }
  const validation = await deps.eligibility(input)
  if (operation.kind === 'approve') {
    if (
      !validation.ok ||
      task.revision !== operation.expectedRevision ||
      task.plan_digest !== operation.planDigest
    )
      throw Error('journey_approval_invalid')
    task = await deps.tasks.mutate(credentials, scope, {
      operation: 'approve',
      expectedRevision: operation.expectedRevision,
      planDigest: operation.planDigest,
      expiresAt: p.expiresAt,
    })
    // Server-selected worker identity; caller cannot supply a lease or invoke generic worker RPCs.
    const workerId = randomUUID()
    const claimed = await deps.worker.claim(scope, workerId)
    const lease = { workerId, attemptId: claimed.attempt_id!, fence: claimed.fence }
    try {
      if (claimed.plan_digest !== task.plan_digest || claimed.plan.inputDigest !== digest(plan))
        throw Error('journey_binding_mismatch')
      await deps.worker.heartbeat(scope, lease)
      const fresh = await deps.quote(input, validation.observation, deps.client(p.chainId))
      if (
        fresh.method !== 'simulation' ||
        BigInt(fresh.shares) < BigInt(plan.quote.minShares) ||
        BigInt(fresh.amount0) < BigInt(plan.quote.minAmount0) ||
        BigInt(fresh.amount1) < BigInt(plan.quote.minAmount1) ||
        deps.now() >= Date.parse(plan.expiresAt)
      )
        throw Error('fresh_preflight_failed')
      task = await deps.worker.recordResult(scope, lease, {
        artifactDigest: digest(plan),
        inputTokens: 0,
        outputTokens: 0,
        costMicrousd: 0,
        provider: 'deterministic',
        implementationVersion: 'journey-v1',
      })
    } catch (e) {
      await deps.worker.fail(scope, lease).catch(() => undefined)
      throw e
    }
  }
  return { task, plan, monitoringNotices, validation }
}
