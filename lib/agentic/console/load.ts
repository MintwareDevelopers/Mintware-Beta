import { consoleAlerts } from '../supervisor/alert-model'
import publicSources from './public-sources.json'
import { PackSchema, ordered } from '../golive/model'
import { isoWeek } from '../supervisor/weekly'
import { roster, scorecards, governanceQueue, correctionRate, alertAges, eventTime, type Event } from './operations'
import { readCandidates } from './corrections'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { OnboardingStore } from '../onboarding/store'
import { OpsStore, digest } from '../ops/store'
import { AssetIntakeSchema, OnboardingPackageSchema } from '../onboarding/types'
import { createFactRepository } from '../facts/repository'
import { localScope } from '../local-review/session'
import type { Snapshot } from '../capital/types'
import { isT10Report, factDecisions, inboxDecisions, marketCards, packageRows, sortDecisions, type ConsoleData } from './model'

const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
/** Fixed worktree inputs only. No RPC, providers, execution, environment-selected paths or writes. */
export async function loadConsole(host: string): Promise<ConsoleData> {
  const data: ConsoleData = { decisions: [], markets: [], pipeline: [], evidence: [], notices: [] }
  let supervisor: Event[] = []
  const activity: Event[] = [], reviews: Event[] = []
  const evidence = (id: string, label: string, value: unknown, sourcePath?: string) => data.evidence.push({ id, label, value, sourcePath })
  try {
    const stored = await new OpsStore('tmp/agentic-supervisor').entries()
    const path = stored.length ? 'tmp/agentic-supervisor/cycles.jsonl' : 'evals/agentic/supervisor/live-journal.jsonl'
    const events = stored.length ? stored : (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    supervisor = events
    data.alerts = consoleAlerts(events)
    activity.push(...events.filter(e => e.kind === 'supervisor_skill' || e.kind === 'servicing_question'))
    data.decisions.push(...inboxDecisions(events, Date.now()))
    for (const scope of ['base-engine', 'robinhood-engine', 'rwa-engine']) evidence(`log-${scope}`, `${path} · ${scope} decision log`, events.filter(e => e.entry === scope || e.item?.scope === scope))
    evidence('supervisor', `${path} · recorded observations, not current conditions`, events)
  } catch { data.notices.push('Supervisor recording missing or invalid; decisions unavailable.') }
  try {
    const path = publicSources.capital
    const { snapshot } = await json(path) as { snapshot: Snapshot }
    data.markets = marketCards(snapshot)
    for (const market of data.markets) evidence(market.source, `${path} · positions/${market.id}`, { position: snapshot.positions.find(p => p.id === market.id), blocks: snapshot.blocks }, path)
  } catch { data.markets = []; data.notices.push('Capital snapshot missing or invalid; market balances unavailable.') }
  const catalogPath = 'docs/agentic/console-onboarding.json'
  const catalog: unknown = await json(catalogPath).catch(() => null)
  if (!Array.isArray(catalog)) data.notices.push('Saved onboarding catalog missing or invalid; fixture stages unavailable.')
  for (const record of Array.isArray(catalog) ? catalog : []) {
    let asset = 'Unknown asset'
    try {
      const intake = AssetIntakeSchema.parse(record.intake)
      asset = intake.assetId
      let p = OnboardingPackageSchema.parse(record.package)
      if (p.assetId !== asset || !p.fixture) throw Error('invalid_console_fixture')
      let saved: Awaited<ReturnType<OnboardingStore['read']>> | undefined
      try { saved = await new OnboardingStore().read(asset) } catch (error) {
        if ((error as Error).message !== 'package_not_found') data.notices.push(`${asset}: saved package invalid; showing offline fixture preview.`)
      }
      if (saved?.package.fixture) p = saved.package
      else saved = undefined
      const rows = packageRows([p])
      const decided = saved?.decisions.some(d => d.packageFingerprint === p.packageFingerprint)
      if (decided) {
        rows.decisions = rows.decisions.filter(d => d.id !== `package-${asset}-signoff`)
        rows.pipeline[0].waiting = 'Package decision recorded. Inspect scoped onboarding history; no launch or registry admission is implied.'
      }
      if (saved && !decided && process.env.AGENTIC_ONBOARDING_ENABLED === 'true') {
        const signoff = rows.decisions.find(d => d.id === `package-${asset}-signoff`)
        if (signoff) { signoff.reviewHref = `/app/agentic/onboarding/${asset}`; signoff.recommendation = 'Approve or return this saved fingerprint-bound package in the existing token-scoped onboarding review.' }
      }
      // A package save is not proof of when a stage began. Expose the timestamp as a last-save
      // observation only; leave time-in-stage unknown without transition history.
      const savedEvents = saved ? (await new OpsStore('tmp/agentic-onboarding').entries()).filter(e => e.assetId === asset) : undefined
      for (const event of savedEvents ?? []) {
        if (event.kind === 'onboarding_package') activity.push({ ...event, skill: 'onboarding' })
        if (event.kind === 'onboarding_decision') reviews.push({ ...event, kind: 'reviewer_decision', agent: 'wrap' })
      }
      data.decisions.push(...rows.decisions); data.pipeline.push(...rows.pipeline)
      evidence(`package-${asset}`, 'Saved offline onboarding fixture · internal record', { intake, sources: saved ? undefined : record.sources, package: p, savedEvents })
    } catch { data.notices.push(`${asset}: onboarding fixture unavailable; no stage inferred.`) }
  }
  try {
    const queue = await createFactRepository().queue({ accessToken: '', wallet: '', requestHost: host }, localScope)
    data.decisions.push(...factDecisions(queue))
    data.pipeline = data.pipeline.filter(p => p.id !== localScope.assetId)
    data.pipeline.push({ id: localScope.assetId, stage: 'Review', waiting: queue.documentsStale ? 'Documents changed; publish a new source version.' : queue.identityBlocked ? 'Resolve blocked identity.' : 'Review remaining facts in the local session; token identity is unverified.', time: 'Unavailable — review-stage entry timestamp was not recorded.', source: 'facts' })
    for (const decision of queue.history) reviews.push({ ...decision, kind: 'reviewer_decision', action: decision.decision, agent: 'intake' })
    evidence('facts', 'Local session · existing scoped fact repository', queue)
  } catch { data.notices.push('Local fact queue unavailable. Start the local review launcher and retain its reviewer grant. No approval controls are available.') }
  // Read the newest saved T10 report, never start its fork/database or follow its RPC URL.
  try {
    const root = 'tmp/agentic-demo'
    const dirs = (await readdir(root, { withFileTypes: true })).filter(d => d.isDirectory())
    const reports = await Promise.all(dirs.map(async d => {
      const path = join(root, d.name, 'report.json')
      try { return { path, modified: (await stat(path)).mtimeMs } } catch { return null }
    }))
    let latest: { path: string; report: Record<string, any> } | undefined
    for (const candidate of reports.filter(r => r !== null).sort((a, b) => b.modified - a.modified)) {
      const report = await json(candidate.path)
      if (isT10Report(report)) { latest = { path: candidate.path, report }; break }
      // A damaged T10 success must not silently fall back to an older successful run.
      if (report.forkBlock === 68622085) throw Error('invalid_t10_report')
    }
    if (latest) {
      const r = latest.report
      evidence('demo-report', `${latest.path} · saved local fork result`, { status: r.status, chainId: r.fork?.chainId, limitations: r.limitations, dossier: r.dossier, deployment: r.deployment, journey: r.journey, error: r.error })
      if (r.status === 'passed' || r.dossier) data.pipeline.push({
        id: 'PAXG · T10 replay', stage: r.status === 'passed' ? 'Live' : 'Dossier', source: 'demo-report',
        waiting: r.status === 'passed' ? 'Local demo completed and stopped; no public market or servicing history implied.' : 'Latest demo incomplete; inspect saved failure before retrying.',
        time: 'Unavailable — stage-entry timestamp was not recorded.',
      })
      else data.notices.push('Latest T10 report has no dossier evidence; stage unknown.')
      if (r.status === 'passed' && r.deployment?.config?.poolKey) {
        const c = r.deployment.config
        data.markets.push({ id: 'PAXG · T10 local demo (stopped)', source: 'demo-report', readings: [
          { label: 'Chain / engine', text: `${r.fork.chainId} · ${r.deployment.engine}`, source: 'demo-report' },
          { label: 'Pair', text: `${c.poolKey.currency0} / ${c.poolKey.currency1}`, source: 'demo-report' },
          ...['Idle / deployed / lent', 'Yield by venue', 'Fees accrued', 'Feed age', 'Last keeper action', 'Current range', 'Open alerts'].map(label => ({ label, text: 'No current observation; demo fork is stopped. Inspect the recorded decision timeline.', source: 'demo-report' })),
        ] })
      }
    } else data.notices.push('No saved T10 execution report; dossier and execution stages unavailable.')
  } catch { data.notices.push('Saved T10 execution report unavailable; no live stage inferred.') }
  for (const m of data.markets.filter(m => m.source !== 'demo-report')) if (!data.evidence.some(e => e.id === `log-${m.id}`)) evidence(`log-${m.id}`, `${m.id} decision log unavailable`, { missing: 'Supervisor recording missing or invalid.' })
  try { data.corrections = await readCandidates() } catch { data.notices.push('Correction review list invalid; inspect its local journal.') }
  data.roster = roster(activity, data.corrections ?? [], Date.now(), reviews)
  activity.forEach((event, index) => evidence(`activity-${index}`, `Recorded activity row ${index}`, event))
  reviews.forEach((event, index) => evidence(`review-${index}`, `Committed reviewer decision ${index}`, event))
  for (const candidate of data.corrections ?? []) evidence(`candidate-${candidate.id}`, 'Reviewer correction candidate · pending explicit eval acceptance', candidate)
  try {
    // Prefer the stored local T35 journal; a missing journal uses the labelled recording.
    const stored = await new OpsStore('tmp/agentic-supervisor').entries()
    const measures = stored.length ? stored : supervisor
    evidence('measures-journal', stored.length ? 'tmp/agentic-supervisor/cycles.jsonl' : 'Recorded supervisor fixture journal', measures)
    data.scorecards = scorecards(measures, reviews.map(eventTime).filter(Number.isFinite).map(isoWeek))
    for (const report of data.scorecards) {
      evidence(`week-${report.week}`, `T35 get_weekly_measures · ${report.week} · unchanged JSON`, report)
    }
    measures.forEach((row, index) => evidence(`weekly-row-${index}:${digest(row)}`, `T35 journal row ${index}`, row))
    for (const report of data.scorecards) for (const metric of Object.values(report.metrics)) for (const id of metric.change.entries) {
      if (!data.evidence.some(e => e.id === `weekly-row-${id}`)) evidence(`weekly-row-${id}`, `Missing T35 source ${id}`, { missing: 'Stored report citation no longer present in the available journal.' })
    }
    data.alertAges = data.scorecards.map(report => {
      const at = Math.min(Date.now(), report.period.end - 1)
      return { week: report.week, at, alerts: alertAges(measures, at) }
    })
    data.correctionRates = data.scorecards.map(report => ({ week: report.week, rate: correctionRate(reviews, report.week) }))
  } catch { data.notices.push('Weekly measures unavailable: stored journal/report invalid.') }
  try {
    data.roles = await json(publicSources.roles)
    evidence('roles', `${publicSources.roles} · intended assignments, not deployment evidence`, data.roles, publicSources.roles)
    data.roleAudit = await json('docs/agentic/roles-audit.json').catch(() => undefined)
    if (data.roleAudit) evidence('role-audit', 'Internal record · historical observed roles, not live reads', data.roleAudit)
    const governanceEvents = await new OpsStore('tmp/t29-governance-supervisor').entries()
    data.governance = governanceQueue([...supervisor, ...governanceEvents], Date.now())
    evidence('governance', 'Recorded supervisor and T29 governance journal · no Safe service queries', [...supervisor, ...governanceEvents])
  } catch { data.notices.push('Governance records missing or invalid; no live role or drill inferred.') }
  try {
    const names = (await readdir('docs/agentic/golive')).filter(n => /^preflight-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().reverse()
    if (names[0]) {
      const pack = PackSchema.parse(await json(join('docs/agentic/golive',names[0])))
      if (pack.mode !== 'public-read-only') throw Error('public_pack_required')
      data.golive = {...pack,steps:ordered(pack.steps)}
      evidence('golive','Internal record · historical read-only preflight',pack)
    } else data.notices.push('No saved go-live preflight. Run pnpm agentic:golive locally.')
  } catch { data.notices.push('Latest go-live preflight invalid; no older pack substituted.') }
  data.decisions = sortDecisions(data.decisions)
  return data
}
