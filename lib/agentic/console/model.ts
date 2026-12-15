import { digest } from '../ops/store'
import { stepFor, type Pack } from '../golive/model'
import type { roster, scorecards, governanceQueue, correctionRate, alertAges } from './operations'
import type { Candidate } from './corrections'
import type { Snapshot, Position } from '../capital/types'
import { project } from '../supervisor/inbox'
import type { OnboardingPackage } from '../onboarding/types'
import type { createFactRepository } from '../facts/repository'

export type ReviewQueue = Awaited<ReturnType<ReturnType<typeof createFactRepository>['queue']>>
export type Evidence = { id: string; label: string; value: unknown; sourcePath?: string }
export type Reading = { label: string; text: string; source: string }
export type Decision = {
  id: string; title: string; kind: string; urgency: 'Urgent' | 'Review' | 'Routine'
  saw: string; rule: string; recommendation: string; source: string
  packHref?: string; reviewHref?: string; factFingerprint?: string; transaction?: unknown
}
export type Market = { id: string; readings: Reading[]; source: string }
export const stages = ['Documents', 'Dossier', 'Review', 'Wrap/list screen', 'Launch package', 'Live', 'Servicing'] as const
export type Pipeline = { id: string; stage: typeof stages[number]; waiting: string; time: string; source: string }
export type ConsoleData = { mode?: 'hosted'; decisions: Decision[]; markets: Market[]; pipeline: Pipeline[]; evidence: Evidence[]; notices: string[]
  roster?: ReturnType<typeof roster>; scorecards?: ReturnType<typeof scorecards>
  corrections?: Candidate[]; correctionRates?: { week: string; rate: ReturnType<typeof correctionRate> }[]
  governance?: ReturnType<typeof governanceQueue>; roles?: Record<string, unknown>
  roleAudit?: { name: string; chainId: number; block: string; observed: Record<string, string> }[]
  alertAges?: { week: string; at: number; alerts: ReturnType<typeof alertAges> }[]
  alerts?: ReturnType<typeof import('../supervisor/alert-model').consoleAlerts>
  golive?: Pack
  drill?: string
}
export function sortDecisions(items: Decision[]) {
  const rank = { Urgent: 0, Review: 1, Routine: 2 }
  return [...items].sort((a, b) => rank[a.urgency] - rank[b.urgency] || a.id.localeCompare(b.id))
}
export function inboxDecisions(events: Record<string, unknown>[], now: number): Decision[] {
  return project(events, now).filter(i => i.blocking && ['open', 'acknowledged'].includes(i.state)).map(i => ({
    id: `inbox-${i.id}`, title: i.title, kind: i.type === 'prepared' ? 'Prepared transaction' : i.audience === 'issuer' ? 'Issuer request' : 'Escalation',
    urgency: i.type === 'escalation' ? 'Urgent' : 'Review', saw: `${i.scope}: ${i.title}`,
    rule: i.key, recommendation: i.type === 'prepared' ? 'Review the recorded action and re-simulate before signing in your wallet.' : `Resolve with ${i.recipient}; acknowledgement does not clear the blocker.`,
    source: 'supervisor', transaction: i.transaction,
    reviewHref: i.type === 'prepared' ? `/app/agentic/console/review/${digest({itemId: i.id, transaction: i.transaction})}` : undefined,
    packHref: i.audience === 'owner_signer' && stepFor(i.scope,i.key) ? `?area=golive#pack-${stepFor(i.scope,i.key)}` : undefined,
  }))
}
export function factDecisions(queue: ReviewQueue): Decision[] {
  return queue.queue.filter(q => !q.decision && !q.superseded).map(q => ({
    id: `fact-${q.fingerprint}`, title: `MartelInvest · ${q.field}`, kind: 'Fact review', urgency: 'Review',
    saw: [...q.runA, ...q.runB].map(v => v.sentence).join(' / ') || q.missing?.label || 'Required fact missing',
    rule: queue.documentsStale ? 'Documents changed; publish a new source version.' : queue.identityBlocked ? 'Asset identity blocked.' : q.explanation,
    recommendation: 'Check the saved passages; approve, reject or edit in scoped fact review.', source: 'facts',
    // This is navigation, never a grant or a mutation. The existing reviewer revalidates every decision.
    factFingerprint: !queue.documentsStale && !queue.identityBlocked && queue.simpleActions?.[q.fingerprint]?.includes('approve') && queue.simpleActions[q.fingerprint].includes('reject') ? q.fingerprint : undefined,
    reviewHref: !queue.documentsStale && !queue.identityBlocked ? '/app/agentic/review/martelinvest' : undefined,
  }))
}
const amount = (raw: string, decimals: number) => {
  const value = BigInt(raw), scale = 10n ** BigInt(decimals)
  const fraction = (value % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${value / scale}${fraction ? `.${fraction}` : ''}`
}
export function marketCards(snapshot: Snapshot): Market[] {
  return snapshot.positions.filter(p => ['market', 'rwa'].includes(p.kind)).map((p: Position) => {
    const source = `market-${p.id}`
    const row = (label: string, text: string): Reading => ({ label, text, source })
    return { id: p.id, source, readings: [
      row('Chain / engine', `${p.chainId} · ${p.address}`),
      row('Pair', p.balances.map(b => b.token).join(' / ') || 'Token identities missing'),
      row('Recorded block', `${p.block} · ${snapshot.blocks[String(p.chainId)] ? new Date(snapshot.blocks[String(p.chainId)].timestamp * 1000).toISOString() : 'Timestamp missing'}`),
      ...p.balances.map(b => row('Idle / deployed / cash', `${b.token}: ${amount(b.idle, b.decimals)} idle · ${b.deployed === null ? 'deployed balance unavailable' : `${amount(b.deployed, b.decimals)} deployed`} · ${amount(b.cash, b.decimals)} cash (token units)`)),
      row('Lent / yield by venue', p.venueAdapters?.some(Boolean) ? p.venueAdapters.flatMap(a => a?.venues.map(v => `${a.asset} at ${v.address}: principal ${v.principal} raw units; reported ${v.reported ?? 'unavailable'}; source ${v.source}; realized yield / APY not recorded`) ?? []).join('; ') : 'Venue principal and yield observations missing; idle balances do not establish lending income.'),
      row('Fees harvested', p.fees.amounts ? `${p.fees.amounts.map(a => `${amount(a.amount, a.decimals)} ${a.token}`).join('; ')} · engine lifetime through block ${p.fees.throughBlock}, not personal earnings` : p.fees.reason || 'Fee history unavailable'),
      row('Range position', p.range ? `Tick ${p.range.tick}; range ${p.range.lower} to ${p.range.upper} · ${p.activity}` : `Range unavailable · ${p.activity}`),
      row('Feed age', 'Feed update timestamp missing from this capital snapshot.'),
      row('Last keeper action', 'Keeper execution timestamp missing from this capital snapshot.'),
      row('Open alerts', p.monitoring === 'unavailable' ? 'Monitoring unavailable' : p.blockers.filter(b => b.blocking && ['open', 'acknowledged'].includes(b.state)).map(b => b.title).join('; ') || 'No open alerts in this recorded snapshot'),
    ] }
  })
}
export function packageRows(packages: OnboardingPackage[]): Pick<ConsoleData, 'decisions' | 'pipeline'> {
  const decisions: Decision[] = [], pipeline: Pipeline[] = []
  for (const p of packages) {
    const source = `package-${p.assetId}`
    pipeline.push({ id: p.assetId, stage: p.launchPackage ? 'Launch package' : 'Wrap/list screen',
      waiting: [...p.escalations.map(e => e.reason), ...p.questions.map(q => q.text), ...p.operationsTasks.map(t => t.text)].join('; ') || 'Human package sign-off; fixture validation is not a launch.',
      time: 'Unavailable — stage-entry timestamp was not recorded.', source })
    for (const [index, e] of p.escalations.entries()) decisions.push({ id: `${source}-escalation-${index}`, title: `${p.assetId} · ${e.step}`, kind: 'Escalation', urgency: 'Urgent', saw: e.reason, rule: e.step, recommendation: 'Resolve the cited blocker and rebuild the package.', source })
    for (const q of p.questions) decisions.push({ id: q.id, title: `${p.assetId} · ${q.field}`, kind: 'Issuer request', urgency: 'Review', saw: q.text, rule: 'Unknown fact requires a fingerprint-bound issuer answer.', recommendation: 'Return the requested evidence through the existing onboarding answer workflow.', source })
    if (p.status === 'ready_for_signoff') decisions.push({ id: `${source}-signoff`, title: `${p.assetId} · Package sign-off`, kind: 'Package review', urgency: 'Review', saw: p.templateReasons.join('; '), rule: 'Human approval required; executable is false.', recommendation: 'Save this package with agentic-onboard before using the existing token-scoped onboarding review. This preview grants no approval.', source })
    for (const policy of p.monitoring?.policies ?? []) decisions.push({ id: `${source}-${policy.path}`, title: `${p.assetId} · Policy review`, kind: 'Policy change', urgency: 'Routine', saw: policy.path, rule: policy.action, recommendation: 'Approve an engine-specific policy through the existing governance workflow. No console approval or signature is available.', source })
  }
  return { decisions, pipeline }
}

/** T13 and incomplete ad-hoc reports can share the demo directory; they are not T10 PAXG. */
export function isT10Report(value: unknown): value is Record<string, any> {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, any>
  if (r.localOnly !== true || r.forkBlock !== 68622085 || r.modelCostMicrousd !== 0) return false
  if (r.status !== 'passed') return ['failed', 'running'].includes(r.status)
  const address = (v: unknown) => typeof v === 'string' && /^0x[0-9a-f]{40}$/i.test(v)
  return r.fork?.chainId === 31337 && r.anvilStopped === true && r.postgresStopped === true &&
    address(r.deployment?.engine) && address(r.deployment?.config?.poolKey?.currency0) && address(r.deployment?.config?.poolKey?.currency1) && !!r.journey
}
