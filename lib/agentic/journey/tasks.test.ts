import { afterEach, it, expect, vi } from 'vitest'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fixture,
  provider,
  now,
  hash,
  settledClient,
} from '../../../evals/agentic/journey/fixtures'
import { prepare } from './prepare'
import { reviewJourney, type JourneyDependencies } from './tasks'
import { eligibility } from './eligibility'
import { confirm } from './confirm'
import { storeJourneyPlan, readJourneyPlan } from './artifact'
import { readImpact } from '../monitor/repository'
import { check, notices } from '../monitor/checks'
import { snapshot } from '../../../evals/agentic/monitor/fixtures'
vi.mock('../monitor/repository', () => ({ readImpact: vi.fn(async () => []) }))
import type { TaskSnapshot } from '../tasks'
async function setup() {
  const f = fixture()
  const r = await prepare(f.input, provider(), f.options)
  if (!r.ok) throw Error('expected plan')
  const scope = { tenantId: f.input.asset.tenantId, taskId: '00000000-0000-4000-8000-000000000002' }
  const credentials = { accessToken: 'fixture', wallet: f.input.wallet }
  const task: TaskSnapshot = {
    tenant_id: scope.tenantId,
    task_id: scope.taskId,
    principal: f.input.wallet,
    state: 'awaiting_approval',
    revision: 1,
    plan_version: 1,
    fence: 0,
    lease_until: null,
    worker_id: null,
    attempt_id: null,
    approvals: [],
    events: [],
    result: null,
    plan_digest: 'd'.repeat(64),
    plan: {
      action: 'prepare_investor_plan',
      assetId: r.plan.assetId,
      assetVersion: 1,
      chainId: r.plan.chainId,
      inputDigest: r.digest,
      templateVersion: 'journey-v1',
      policyVersion: 'preparation-v1',
      expiresAt: r.plan.expiresAt,
      executable: false,
    },
  }
  const deps: JourneyDependencies = {
    tasks: {
      read: vi.fn(async () => task),
      mutate: vi.fn(async () => ({ ...task, state: 'ready' as const })),
    },
    assets: { read: vi.fn(async () => f.input.asset) } as unknown as JourneyDependencies['assets'],
    worker: {
      inspect: vi.fn(async () => task),
      claim: vi.fn(async () => ({
        ...task,
        state: 'running' as const,
        fence: 1,
        attempt_id: scope.taskId,
      })),
      heartbeat: vi.fn(async () => task),
      recordResult: vi.fn(async () => ({ ...task, state: 'result_ready' as const })),
      fail: vi.fn(async () => ({ ...task, state: 'failed' as const })),
    },
    artifact: vi.fn(async () => r.plan),
    authenticate: vi.fn(async () => f.input.wallet),
    eligibility: vi.fn(async () => eligibility(f.input, f.options)),
    quote: vi.fn(async () => r.plan.quote),
    client: () => f.client,
    confirm,
    now: () => now,
  }
  return { f, r, task, scope, credentials, deps }
}
afterEach(() => {
  vi.unstubAllEnvs()
  vi.mocked(readImpact).mockReset()
  vi.mocked(readImpact).mockResolvedValue([])
})
it('authenticates exact scope and does not claim on read', async () => {
  const s = await setup()
  expect(
    (await reviewJourney(s.credentials, s.scope, { kind: 'read' }, s.deps)).validation?.ok,
  ).toBe(true)
  expect(s.deps.tasks.read).toHaveBeenCalledWith(s.credentials, s.scope)
  expect(s.deps.worker.claim).not.toHaveBeenCalled()
})
it('binds principal, tenant, version, chain, wallet and immutable bytes', async () => {
  for (const field of ['principal', 'tenant', 'version', 'wallet', 'bytes', 'chain']) {
    const s = await setup()
    if (field === 'principal') s.task.principal = 'other'
    if (field === 'tenant') s.r.plan.tenantId = 'other'
    if (field === 'version') s.r.plan.assetVersion++
    if (field === 'wallet') s.credentials.wallet = '0x3333333333333333333333333333333333333333'
    if (field === 'bytes') s.r.plan.transactions[0].data = '0x00'
    if (field === 'chain') s.task.plan.chainId++
    await expect(reviewJourney(s.credentials, s.scope, { kind: 'read' }, s.deps)).rejects.toThrow()
    expect(s.deps.tasks.mutate).not.toHaveBeenCalled()
  }
})
it('rejects stale revisions/digests before mutation', async () => {
  const s = await setup()
  await expect(
    reviewJourney(
      s.credentials,
      s.scope,
      { kind: 'approve', expectedRevision: 2, planDigest: s.task.plan_digest },
      s.deps,
    ),
  ).rejects.toThrow('journey_approval_invalid')
  expect(s.deps.worker.claim).not.toHaveBeenCalled()
})
it('records only under the claimed lease after fresh simulation', async () => {
  const s = await setup()
  await reviewJourney(
    s.credentials,
    s.scope,
    { kind: 'approve', expectedRevision: 1, planDigest: s.task.plan_digest },
    s.deps,
  )
  expect(s.deps.worker.heartbeat).toHaveBeenCalled()
  expect(s.deps.worker.recordResult).toHaveBeenCalledWith(
    s.scope,
    expect.objectContaining({ fence: 1, attemptId: s.scope.taskId }),
    expect.objectContaining({ artifactDigest: s.r.digest, costMicrousd: 0 }),
  )
  expect(s.deps.quote).toHaveBeenCalled()
})
it('fails the lease when a fresh quote no longer meets the approved floor', async () => {
  const s = await setup()
  s.deps.quote = vi.fn(async () => ({ ...s.r.plan.quote, shares: '1' }))
  await expect(
    reviewJourney(
      s.credentials,
      s.scope,
      { kind: 'approve', expectedRevision: 1, planDigest: s.task.plan_digest },
      s.deps,
    ),
  ).rejects.toThrow('fresh_preflight_failed')
  expect(s.deps.worker.fail).toHaveBeenCalled()
  expect(s.deps.worker.recordResult).not.toHaveBeenCalled()
})
it('cannot record after revocation fences the worker', async () => {
  const s = await setup()
  s.deps.worker.recordResult = vi.fn(async () => {
    throw Error('lease fenced')
  })
  await expect(
    reviewJourney(
      s.credentials,
      s.scope,
      { kind: 'approve', expectedRevision: 1, planDigest: s.task.plan_digest },
      s.deps,
    ),
  ).rejects.toThrow('lease fenced')
})
it('does not approve expired plans', async () => {
  const s = await setup()
  s.deps.now = () => now + 61000
  expect(
    (
      await reviewJourney(
        s.credentials,
        s.scope,
        { kind: 'approve', expectedRevision: 1, planDigest: s.task.plan_digest },
        s.deps,
      )
    ).validation,
  ).toMatchObject({ ok: false, reason: 'observation_expired' })
  expect(s.deps.tasks.mutate).not.toHaveBeenCalled()
})
it('reconciles a prepared result after expiry but not an unapproved plan', async () => {
  const s = await setup()
  await expect(
    reviewJourney(s.credentials, s.scope, { kind: 'confirm', hash }, s.deps),
  ).rejects.toThrow('journey_not_prepared')
  s.task.state = 'result_ready'
  s.task.result = {
    artifactDigest: s.r.digest,
    provider: 'deterministic',
    inputTokens: 0,
    outputTokens: 0,
    costMicrousd: 0,
    implementationVersion: 'journey-v1',
  }
  s.deps.now = () => now + 100000
  s.deps.client = () => settledClient(s.r.plan)
  expect(
    (await reviewJourney(s.credentials, s.scope, { kind: 'confirm', hash }, s.deps)).settlement,
  ).toMatchObject({ ok: true })
})
it('stores immutable content-addressed artifacts and rejects tampering', async () => {
  const dir = await mkdtemp(join(tmpdir(), 't5-artifact-'))
  vi.stubEnv('AGENTIC_JOURNEY_ARTIFACT_DIR', dir)
  try {
    const s = await setup()
    const id = await storeJourneyPlan(s.r.plan)
    expect(id).toBe(s.r.digest)
    expect(await readJourneyPlan(id)).toEqual(s.r.plan)
    const file = join(dir, `${id}.json`)
    await writeFile(file, (await readFile(file, 'utf8')).replace('Synthetic', 'Altered'))
    await expect(readJourneyPlan(id)).rejects.toThrow('artifact_digest_mismatch')
    await expect(readJourneyPlan('../secret')).rejects.toThrow('invalid_digest')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it.each(['open', 'acknowledged', 'resolved'] as const)(
  'blocks validation, approval and wallet re-check for %s critical findings but reconciles sent transactions',
  async (status) => {
    const s = await setup()
    const critical = {
      ...check(snapshot('market_state', { paused: true, activated: true, changes: [] }))[0],
      id: 'critical',
      status,
      firstSeen: now / 1000 + 1,
      lastSeen: now / 1000 + 1,
      lastCriticalAt: now / 1000 + 1,
    }
    vi.mocked(readImpact).mockResolvedValue([critical])
    for (const operation of [
      { kind: 'read' } as const,
      { kind: 'approve', expectedRevision: 1, planDigest: s.task.plan_digest } as const,
    ]) {
      expect(
        (await reviewJourney(s.credentials, s.scope, operation, s.deps)).validation,
      ).toMatchObject({ ok: false, reason: 'market_changed' })
    }
    expect(s.deps.tasks.mutate).not.toHaveBeenCalled()
    expect(s.deps.worker.claim).not.toHaveBeenCalled()
    s.task.state = 'result_ready'
    s.task.result = {
      artifactDigest: s.r.digest,
      provider: 'deterministic',
      inputTokens: 0,
      outputTokens: 0,
      costMicrousd: 0,
      implementationVersion: 'journey-v1',
    }
    expect(
      (await reviewJourney(s.credentials, s.scope, { kind: 'read' }, s.deps)).validation,
    ).toMatchObject({ ok: false, reason: 'market_changed' })
    s.deps.client = () => settledClient(s.r.plan)
    expect(
      await reviewJourney(s.credentials, s.scope, { kind: 'confirm', hash }, s.deps),
    ).toMatchObject({
      settlement: { ok: true, event: 'Deposited' },
      monitoringNotices: [notices.market_state],
      findingsSincePreparation: [critical],
    })
  },
)
it('task confirmation still reconciles when monitoring is unavailable', async () => {
  const s = await setup()
  s.task.state = 'result_ready'
  s.task.result = {
    artifactDigest: s.r.digest,
    provider: 'deterministic',
    inputTokens: 0,
    outputTokens: 0,
    costMicrousd: 0,
    implementationVersion: 'journey-v1',
  }
  s.deps.client = () => settledClient(s.r.plan)
  vi.mocked(readImpact).mockRejectedValue(Error('unavailable'))
  expect(
    await reviewJourney(s.credentials, s.scope, { kind: 'confirm', hash }, s.deps),
  ).toMatchObject({
    settlement: { ok: true },
    findingsSincePreparation: null,
    monitoringNotices: [expect.stringContaining('Monitoring unavailable')],
  })
})
