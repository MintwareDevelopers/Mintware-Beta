import { errorClass } from './errors'
import { verifySubmissions } from '../console/actions'
import { deliverAlerts } from './alerts'
import { readFile } from 'node:fs/promises'
import { servicingCacheFile } from '../servicing/service'
import { postWeeklyMeasures, type weeklyWorker } from './weekly-delivery'
import { inProcessBudget, withServicingBudget, SERVICING_BUDGET_MS } from './budget'
import { servicingInProcess } from './servicing-in-process'
import { randomUUID } from 'node:crypto'
import type { SupervisorStore } from '../ops/journal'
import { assertLocalForkRpc } from '../chains'
import { RegistrySchema, type Entry } from './registry'
import { reconcile } from './inbox'
import { condition, runSkill, type Runner, type RunOptions } from './adapters'
import { supervisorStore } from './store'
export { supervisorStore } from './store'
export async function runOnce(
  entries: Entry[],
  options: Partial<RunOptions> = {},
  dependencies: {
    actionClient?: Parameters<typeof verifySubmissions>[1]
    alerts?: Parameters<typeof deliverAlerts>[2]
    store?: SupervisorStore
    runner?: Runner
    now?: () => number
    servicingBudgetMs?: number
    weeklyWorker?: typeof weeklyWorker
    weeklyBudgetMs?: number
  } = {},
) {
  RegistrySchema.parse(entries)
  if (options.refresh && options.executeLocal) throw Error('refresh_read_only_required')
  if (options.fork) assertLocalForkRpc(options.fork)
  if (options.localCard && !options.fork) throw Error('local_card_requires_fork')
  if (options.executeLocal && !options.fork) throw Error('local_fork_required')
  const store = dependencies.store ?? supervisorStore()
  const runner = dependencies.runner ?? runSkill
  const now = dependencies.now ?? Date.now
  const id = randomUUID()
  const startedAt = now()
  // Public projection needs an explicit binding even when a skill fails before a snapshot.
  // Fixture runners and local forks must never refresh the public market's status.
  const publicObservation = !options.fork && !dependencies.runner
  const verifications = await verifySubmissions(store, dependencies.actionClient, now())
  const runs: Record<string, unknown>[] = []
  const skipped: {entry: string; skill: string}[] = []
  const deadline = options.runtime === 'serverless' ? options.deadline ?? startedAt + 270000 : Infinity
  // Complete every urgent entry before acquiring any independent servicing lock.
  for (const servicing of [false, true]) for (const entry of entries) {
    const dueSkills = entry.skills.filter(s => (s.name === 'servicing') === servicing)
    if (!dueSkills.length) continue
    if (deadline - now() < 60000) {
      skipped.push(...dueSkills.map(skill => ({entry: entry.id, skill: skill.name})))
      continue
    }
    let release: () => Promise<void>
    try {
      release = await store.lock(servicing ? `servicing:${entry.id}` : `entry:${entry.id}`)
    } catch (error) {
      if (!String(error).includes('cycle_locked')) throw error
      runs.push({ entry: entry.id, status: 'locked' })
      continue
    }
    try {
      for (const skill of dueSkills) {
        if (deadline - now() < 60000) {
          skipped.push({entry: entry.id, skill: skill.name})
          continue
        }
        const history = await store.entries()
        const last = history
          .filter(
            (e) => e.kind === 'supervisor_skill' && e.entry === entry.id && e.skill === skill.name,
          )
          .at(-1)
        const start = now()
        // Incomplete scans (including killed workers) retry on subsequent manual passes.
        // Only a completed report restores the normal weekly cadence.
        const pending = servicing &&
          (last?.complete === false || ['error', 'progress'].includes(String(last?.status)))
        const cadence = pending
          ? Math.min(skill.retryCadenceSecs ?? 600, skill.cadenceSecs)
          : skill.cadenceSecs
        if (!options.refresh && last && start - Number(last.finishedAt) < cadence * 1000) {
          runs.push({ entry: entry.id, skill: skill.name, status: 'not_due' })
          continue
        }
        const scope = `${entry.id}:${skill.name}`
        const cursor = async () => {
          if (options.runtime === 'serverless') {
            const row = (await store.entries()).filter(e => e.kind === 'servicing_checkpoint' && e.entry === entry.id).at(-1)
            return BigInt((row?.checkpoint as {through?: string} | undefined)?.through ?? '-1')
          }
          try { return BigInt(JSON.parse(await readFile(servicingCacheFile(entry, options.root ?? store.root, entry.chainId === 84532 ? options.fork : undefined), 'utf8')).through) }
          catch { return -1n }
        }
        const before = servicing ? await cursor() : -1n
        if (deadline - now() < 60000) {
          skipped.push({entry: entry.id, skill: skill.name})
          continue
        }
        try {
          const runOptions = {...options, root: options.root ?? store.root, journal: store}
          const budget = Math.min(dependencies.servicingBudgetMs ?? skill.budgetMs ?? SERVICING_BUDGET_MS, deadline - now())
          const result = options.runtime === 'serverless'
            ? servicing && !dependencies.runner
              ? await servicingInProcess(entry, runOptions, store, budget)
              : await inProcessBudget(() => runner(entry, skill.name, runOptions), servicing ? budget : Math.min(60000, deadline - now()), servicing ? 'servicing_timeout' : 'skill_timeout')
            : servicing
            ? dependencies.runner
              ? await withServicingBudget(() => runner(entry, skill.name, runOptions), budget)
              : await (await import('./servicing-worker')).servicingWorker(entry, runOptions, budget)
            : await runner(entry, skill.name, runOptions)
          if (skill.name === 'ops') {
            const failed = result.reserveReadFailed
            const streak = failed ? Number(last?.reserveFailures ?? 0) + 1 : 0
            result.reserveFailures = streak
            await reconcile(store, `${scope}-reserve`, streak >= 3 ? [condition(entry, 'reserve-read', 'engineer', 'escalation', 'Reserve read failed on three consecutive attempts; headroom is unknown.', ['/app/agentic/inbox'])] : [], now())
          }
          const finishedAt = now()
          const record = {
            kind: 'supervisor_skill',
            runId: id,
            entry: entry.id,
            engine: entry.address.toLowerCase(),
            chainId: entry.chainId,
            publicObservation,
            skill: skill.name,
            startedAt: start,
            finishedAt,
            durationMs: finishedAt - start,
            status: 'ok',
            ...result,
            modelUsage: {calls: 0, costUsd: 0},
          }
          await store.append(record)
          await reconcile(store, `${scope}-error`, [], finishedAt)
          await reconcile(
            store,
            scope,
            result.conditions,
            finishedAt,
            result.complete,
            undefined,
            !!result.actionsTaken,
          )
          runs.push({
            entry: entry.id,
            skill: skill.name,
            status: 'ok',
            durationMs: finishedAt - start,
          })
        } catch (error) {
          const finishedAt = now()
          const rawMessage = String(error).split('\n')[0]
          const message = options.runtime === 'serverless' ? errorClass(error) : rawMessage
          const after = servicing ? await cursor() : -1n
          const timeout = servicing && message.includes('servicing_timeout')
          const noProgress = timeout && after <= before ? Number(last?.noProgress ?? 0) + 1 : 0
          const progressNotice = timeout && noProgress < 3
          // A background scan resumes from its checkpoint, so one failed pass (usually a public RPC
          // hiccup) is a notice. Two in a row need an engineer. Price and appraisal checks escalate at once.
          const firstScanFailure = servicing && !timeout && last?.status !== 'error'
          const notice = progressNotice || firstScanFailure
          await store.append({
            cursorBefore: String(before), cursorAfter: String(after), noProgress,
            kind: 'supervisor_skill',
            runId: id,
            entry: entry.id,
            engine: entry.address.toLowerCase(),
            chainId: entry.chainId,
            publicObservation,
            skill: skill.name,
            startedAt: start,
            finishedAt,
            durationMs: finishedAt - start,
            status: progressNotice ? 'progress' : 'error',
            ...(options.runtime === 'serverless' ? {complete: false} : {}),
            error: message,
            decisions: 0,
            automatic: 0,
            modelUsage: {calls: 0, costUsd: 0},
          })
          await reconcile(store, scope, [], finishedAt, false)
          await reconcile(
            store,
            `${scope}-error`,
            [
              condition(
                entry,
                notice ? 'servicing-progress' : `skill-error:${skill.name}`,
                notice ? 'operations' : 'engineer',
                notice ? 'notice' : 'escalation',
                progressNotice ? `Servicing scan pending; completed through block ${after < 0n ? 'none' : after}. Retry next cadence; no partial report delivered.` : firstScanFailure ? `Servicing scan failed once (${message}); it resumes next cadence.` : `${skill.name} stopped: ${message}`,
                ['/app/agentic/inbox'],
              ),
            ],
            finishedAt,
            true,
          )
          runs.push({ entry: entry.id, skill: skill.name, status: progressNotice ? 'progress' : 'error', error: message })
        }
      }
    } finally {
      await release()
    }
  }
  if (deadline - now() >= 60000)
    await postWeeklyMeasures(store, entries, now(), dependencies.weeklyWorker, dependencies.weeklyBudgetMs, options.runtime)
  else skipped.push({entry: 'supervisor', skill: 'weekly-measures'})
  const record = { kind: 'supervisor_run', id, startedAt, finishedAt: now(), runs, ...(verifications.length ? {verifications} : {}), ...(options.runtime === 'serverless' ? {complete: skipped.length === 0, skipped} : {}) }
  await store.append(record)
  await deliverAlerts(store, entries, {...dependencies.alerts, deadline: options.runtime === 'serverless' ? deadline + 20000 : undefined})
  return record
}
