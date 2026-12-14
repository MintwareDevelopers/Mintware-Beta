import { withServicingBudget } from './servicing-worker'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { SupervisorStore } from '../ops/journal'
import type { Entry } from './registry'
import { reconcile } from './inbox'
import { lastClosedWeek, weekBounds, weeklyMarkdown, type WeeklyReport } from './weekly'

export const WEEKLY_BUDGET_MS = 5000
export async function weeklyProcess(args: string[], budget: number): Promise<WeeklyReport> {
  try {
    const {stdout} = await promisify(execFile)(process.execPath, args,
      {timeout: budget, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024})
    return JSON.parse(stdout) as WeeklyReport
  } catch (error) {
    if ((error as {killed?: boolean}).killed) throw Error('weekly_measures_timeout')
    throw error
  }
}
export const weeklyWorker = (week: string, root: string, budget: number, backend: 'local' | 'supabase' = 'local') =>
  weeklyProcess(['--import', 'tsx', 'scripts/agentic-measures-worker.ts', JSON.stringify({week, root, backend})], budget)

/** Latest closed week on the next manual pass. Independent lock; no outbound transport. */
export async function postWeeklyMeasures(store: SupervisorStore, entries: Entry[], now: number,
  worker = weeklyWorker, budget = WEEKLY_BUDGET_MS) {
  const week = lastClosedWeek(now)
  const history = await store.entries()
  // A fresh installation has no completed observation week. A later empty week is still reported.
  const closedAt = weekBounds(week).end
  if (!history.some(e => ['supervisor_skill', 'servicing_question', 'human_action'].includes(String(e.kind)) &&
    Number(e.finishedAt ?? e.at) < closedAt)) return
  let release: () => Promise<void>
  try { release = await store.lock('weekly-measures') }
  catch (error) { if (String(error).includes('cycle_locked')) return; throw error }
  try {
    const latest = (await store.entries()).filter(e => e.kind === 'weekly_measures' && e.week === week).at(-1)
    if (latest?.status === 'ok' || latest?.status === 'error' && now - Number(latest.at) < 60000) return
    try {
      const report = worker === weeklyWorker
        ? await worker(week, store.root, budget, store.backend ?? 'local')
        : await withServicingBudget(() => worker(week, store.root, budget), budget, 'weekly_measures_timeout')
      if (report.week !== week || report.version !== 'weekly-measures-v1') throw Error('weekly_report_mismatch')
      const recipients = [...new Set(entries.map(e => e.owners.operations))].sort()
      await reconcile(store, 'weekly-measures:report', recipients.map(recipient => ({
        key: `weekly-report:${recipient}`, audience: 'operations', recipient, type: 'notice',
        title: weeklyMarkdown(report), evidence: [`weekly:${week}`],
      })), now)
      await reconcile(store, 'weekly-measures:error', [], now)
      await store.append({kind: 'weekly_measures', week, at: now, status: 'ok', report})
    } catch (error) {
      const message = String(error).split('\n')[0].slice(0, 500)
      await store.append({kind: 'weekly_measures', week, at: now, status: 'error', error: message})
      await reconcile(store, 'weekly-measures:error', [{key: 'weekly-measures-error', audience: 'engineer',
        recipient: entries[0].owners.engineer, type: 'escalation', title: `Weekly measures stopped: ${message}`,
        evidence: ['docs/agentic/operations-supervisor.md']}], now, false)
    }
  } finally { await release() }
}
