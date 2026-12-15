import { checkDeadline } from '../supervisor/budget'
import type { ScanCache } from './scan'
import { readRedemption, type RedemptionWatch, type QueueSummary } from '../redemption/read'
import { scanEvents } from './scan'
import { parseAbi, zeroAddress, type Address, type PublicClient } from 'viem'
import { readMarketEngineSnapshot } from '@/lib/gateway/marketEngine'
import { pin, readEngine } from '../capital/read'
import { capitalFacts } from '../capital/facts'
import type { Position, Snapshot } from '../capital/types'
import { abi as opsAbi } from '../ops/state'
import { digest } from '../ops/store'
import { project, type Item } from '../supervisor/inbox'
import { assertLocalForkRpc } from '../chains'
import { EntrySchema, type Entry } from '../supervisor/registry'

import type { NavSummary } from '../nav/servicing'

export type Citation =
  | { kind: 'document'; sourceHash: string; sourceUrl: string; reviewer: string; quote?: string; page?: number | null; sourceId?: string }
  | { kind: 'read'; block: string; blockHash: string; address: string; method: string }
  | { kind: 'event'; block: string; blockHash: string; txHash: string; logIndex: number; address: string }
  | { kind: 'journal'; entryId: string }
  | { kind: 'coverage'; fromBlock: string; throughBlock: string; blockHash: string; address: string }
export type Cited<T> = { value: T; citations: Citation[] }
export type ActivityEvent = { name: string; args: Record<string, string>; citation: Extract<Citation, {kind:'event'}> }
export const eventsAbi = parseAbi([
  'event Deposited(address indexed account,uint256 amount0,uint256 amount1,uint256 shares)',
  'event Withdrawn(address indexed account,address indexed recipient,uint256 sharesBurned,uint256 amount0,uint256 amount1)',
  'event FeesCollected(uint256 amount0,uint256 amount1)',
  'event TradingFeesCollected(uint256 gross0,uint256 gross1,uint256 fee0,uint256 fee1)',
  'event AdapterYieldCollected(address indexed token,uint256 gross,uint256 fee)',
  'event PositionRecentered(int24 oldLower,int24 oldUpper,int24 newLower,int24 newUpper,uint128 liquidity)',
  'event Paused(address account)', 'event Unpaused(address account)',
  'event AppraisalPosted(int24 tick,int24 previousTick,uint64 at,address indexed by)',
])
const cited = <T>(value: T, citations: Citation[]): Cited<T> => ({ value, citations })
export function activity(events: ActivityEvent[], tokens: string[], coverage: Citation[]) {
  const select = (name: string) => events.filter(e => e.name === name)
  const sum = (rows: ActivityEvent[], key: string) => rows.reduce((n,e) => n + BigInt(e.args[key]), 0n)
  const refs = (rows: ActivityEvent[]) => [...coverage, ...rows.map(e => e.citation)]
  const flows = (name: string, shareKey: string) => {
    const rows = select(name)
    return cited({ count: rows.length, amounts: [String(sum(rows,'amount0')),String(sum(rows,'amount1'))], shares: String(sum(rows,shareKey)) }, refs(rows))
  }
  const deposits = flows('Deposited','shares'), withdrawals = flows('Withdrawn','sharesBurned')
  // New engines emit both net FeesCollected and gross TradingFeesCollected in the same transaction.
  // Never count both. Legacy events give holder receipts only; gross/protocol split is unknown.
  const trading = select('TradingFeesCollected')
  const legacy = select('FeesCollected').filter(e => !trading.some(t => t.citation.txHash === e.citation.txHash))
  const yieldRows = select('AdapterYieldCollected')
  if (yieldRows.some(e => !tokens.some(t => t.toLowerCase() === e.args.token.toLowerCase()))) throw Error('unknown_yield_token')
  const fees = tokens.map((token,i) => {
    const y = yieldRows.filter(e => e.args.token.toLowerCase() === token.toLowerCase())
    const gross = sum(trading,`gross${i}`) + sum(y,'gross')
    const protocol = sum(trading,`fee${i}`) + sum(y,'fee')
    if (protocol > gross) throw Error('invalid_fee_events')
    return { token, gross: legacy.length ? null : String(gross), protocol: legacy.length ? null : String(protocol), holders: String(gross-protocol+sum(legacy,`amount${i}`)) }
  })
  return {
    deposits, withdrawals,
    net: cited({ amounts: deposits.value.amounts.map((v,i) => String(BigInt(v)-BigInt(withdrawals.value.amounts[i]))), shares: String(BigInt(deposits.value.shares)-BigInt(withdrawals.value.shares)) }, refs([...select('Deposited'),...select('Withdrawn')])),
    harvests: cited({ count: new Set([...trading,...legacy,...yieldRows].map(e => e.citation.txHash)).size, fees, scope: 'engine-wide; retained by holders, not paid to individual wallets' }, refs([...trading,...legacy,...yieldRows])),
    recenters: cited(select('PositionRecentered').length,refs(select('PositionRecentered'))),
    appraisals: cited(select('AppraisalPosted').length,refs(select('AppraisalPosted'))),
    pauses: cited(select('Paused').length,refs(select('Paused'))),
    events,
  }
}
export function operations(entry: Entry, journal: Record<string, unknown>[] | null, fromMs: number, throughMs: number) {
  if (journal === null) return null
  const rows = journal.map((row,index) => ({ row, citation: {kind:'journal' as const, entryId:`${index}:${digest(row)}`} }))
  const time = (r: Record<string,unknown>) => Number(r.finishedAt ?? r.at ?? (r.item as Item | undefined)?.updatedAt)
  const through = rows.filter(({row}) => time(row) <= throughMs)
  const period = through.filter(({row}) => time(row) >= fromMs)
  const runs = period.filter(({row}) => row.kind === 'supervisor_skill' && row.entry === entry.id && row.skill !== 'servicing')
  const belongs = (subject?: {market?:string;type?:string;id?:string}) =>
    (subject?.market ?? (subject?.type === 'market' ? subject.id : undefined))?.toLowerCase() === entry.address.toLowerCase()
  const scopedCheck = (key: string) => {
    try { const [, , type, id, , market] = JSON.parse(key); return belongs({type,id,market:market || undefined}) }
    catch { return false }
  }
  const decisions = runs.flatMap(({row,citation}) => {
    const raw = row.evidence as {decisions?: {routing:string;reason:string}[]; checked?: string[]; findings?: {dedupeKey:string;severity:string;reason:string}[]} | undefined
    if (raw?.decisions) return raw.decisions.map(d => cited(d,[citation]))
    if (row.skill === 'monitor' && raw?.checked && raw.findings) return raw.checked.filter(scopedCheck).map(key => {
      const finding = raw.findings!.find(f => f.dedupeKey === key)
      return cited({routing:finding && finding.severity !== 'info' ? 'escalate':'auto',reason:finding?.reason ?? 'monitor_check_clear'},[citation])
    })
    return []
  })
  const inbox = project(through.map(r => r.row),throughMs).filter(i => i.scope === entry.id && i.key !== 'servicing-report' && ['open','acknowledged'].includes(i.state))
  const inboxRows = through.filter(({row}) => row.kind === 'inbox' && (row.item as Item).scope === entry.id)
  const responses = new Map<string,Cited<{itemId:string;milliseconds:number}>>()
  for (const {row,citation} of period) if (row.kind === 'inbox') {
    const i = row.item as Item
    if (i.scope === entry.id && i.respondedAt !== undefined && i.respondedAt >= fromMs && i.respondedAt <= throughMs)
      responses.set(`${i.id}:${i.createdAt}`,cited({itemId:i.id,milliseconds:i.respondedAt-i.createdAt},[citation]))
  }
  return {
    decisions,
    routing: cited(Object.fromEntries(['auto','ask','escalate'].map(route => [route,decisions.filter(d => d.value.routing === route).length])),runs.map(r => r.citation)),
    escalationReasons: decisions.filter(d => d.value.routing === 'escalate'),
    detectionToActionOrEscalation: [...responses.values()],
    openInbox: cited(inbox,inboxRows.map(r => r.citation)),
    monitoring: runs.filter(({row}) => row.skill === 'monitor').map(({row,citation}) => cited(((row.evidence as {findings?: {subject?:{market?:string;type?:string;id?:string}}[]})?.findings ?? []).filter(f => belongs(f.subject)),[citation])),
    coverage: 'Observed local journal only; no unobserved incident times or decisions inferred.',
  }
}
export type Report = {
  version: 'servicing-v1'; entry: string; chainId: number; engine: string
  period: { fromBlock: string; throughBlock: string; fromTimestamp: number; throughTimestamp: number; blockHash: string }
  state: Cited<{ quoteAsset: string; quoteDecimals: number; nav: string|null; supply: string; sharePrice: { numerator: string; denominator: string; unit: string }|null; balances: Position['balances']; range: Position['range']; feePolicy: Position['feePolicy']|null; reserve: Position['reserve']; appraisal: Position['appraisal']; appraisalAgeSeconds: number|null; activity: Position['activity'] }>
  activity: ReturnType<typeof activity>|null
  operations: ReturnType<typeof operations>
  capital: Cited<Snapshot>|null
  redemptions?: QueueSummary[]
  administratorNav?: Cited<NavSummary>
  gaps: string[]
}
export type ReportOptions = { client: PublicClient; entry: Entry; fromBlock: bigint; throughBlock?: bigint; wallet?: Address; journal?: Record<string,unknown>[]|null; fork?: string; cacheFile?: string; scanCache?: ScanCache; redemptionWatches?: RedemptionWatch[] }
export async function readReport(o: ReportOptions): Promise<Report> {
  EntrySchema.parse(o.entry)
  if (o.fork) assertLocalForkRpc(o.fork)
  if (o.entry.kind === 'card_fixture') throw Error('engine_required')
  if ((await o.client.getChainId()) !== (o.fork ? 31337 : o.entry.chainId)) throw Error('rpc_chain_mismatch')
  const head = await o.client.getBlock(o.throughBlock === undefined ? {} : {blockNumber:o.throughBlock})
  if (head.number === null || head.hash === null || o.fromBlock < 0n || o.fromBlock > head.number) throw Error('invalid_period')
  const start = await o.client.getBlock({blockNumber:o.fromBlock})
  const client = pin(o.client,head), address = o.entry.address as Address
  const journal = o.journal ?? null
  const ops = operations(o.entry,journal,Number(start.timestamp)*1000,Number(head.timestamp)*1000)
  // Checkpoint history before slower state reads, so a killed backfill makes progress.
  let events: ActivityEvent[] | null = null
  try { events = await scanEvents(o.client, o.entry, o.fromBlock, head.number, o.cacheFile, o.scanCache) }
  catch (error) {
    checkDeadline()
    if (o.scanCache) throw error // Hosted scans retain the safe error class in the supervisor journal.
    // Local reports retain an explicit gap; never publish partial totals.
  }
  const p = await readEngine(o.entry,o.wallet ?? zeroAddress,o.client,head,{fork:o.fork,inbox:ops?.openInbox.value,skipLifetimeFees:true})
  const base = await readMarketEngineSnapshot(client,address,head.number)
  const quoteAsset = await client.readContract({address,abi:opsAbi,functionName:'quoteAsset',blockNumber:head.number})
  const quoteDecimals = p.balances.find(b => b.token.toLowerCase() === quoteAsset.toLowerCase())?.decimals
  if (quoteDecimals === undefined) throw Error('quote_token_missing')
  const citation: Citation = {kind:'read',block:String(head.number),blockHash:head.hash,address,method:'capital.readEngine + readMarketEngineSnapshot (pinned eth_call; no transaction)'}
  const coverage: Citation[] = [address,...(o.entry.hook ? [o.entry.hook] : [])].map(target => ({kind:'coverage',fromBlock:String(o.fromBlock),throughBlock:String(head.number),blockHash:head.hash!,address:target}))
  const gaps: string[] = []
  let periodActivity: Report['activity'] = null
  try {
    if (!events) throw Error('event_history_unavailable')
    periodActivity = activity(events,p.balances.map(b => b.token),coverage)
  } catch { gaps.push('Period event history unavailable; no partial totals or zero counts inferred.') }
  if (!ops) gaps.push('Supervisor journal unavailable.')
  if (base.nav === null) gaps.push('NAV unavailable at the pinned block.')
  const redemptions: QueueSummary[] = []
  for (const watch of o.redemptionWatches ?? []) {
    if (watch.market.toLowerCase() !== address.toLowerCase()) continue
    if (!p.balances.some(b=>b.token.toLowerCase() === watch.wrapper.toLowerCase())) throw Error('redemption_market_binding_mismatch')
    redemptions.push(await readRedemption(o.client,watch,o.fromBlock,head.number))
  }
  // Detect a reorg during the report rather than combining two block histories.
  if ((await o.client.getBlock({blockNumber:head.number})).hash !== head.hash) throw Error('report_block_changed')
  const snapshot: Snapshot = {label:'Testnet only',wallet:o.wallet ?? zeroAddress,blocks:{[o.entry.chainId]:{number:String(head.number),hash:head.hash,timestamp:Number(head.timestamp)}},positions:[p],unavailable:[],excluded:[]}
  // Lifetime totals have a separate historical window; period answers use activity instead.
  snapshot.positions[0].fees = {...p.fees,amounts:null,reason:'Use the cited period harvest totals; personal earnings are not inferred.'}
  return { version:'servicing-v1',entry:o.entry.id,chainId:o.entry.chainId,engine:address,
    period:{fromBlock:String(o.fromBlock),throughBlock:String(head.number),fromTimestamp:Number(start.timestamp),throughTimestamp:Number(head.timestamp),blockHash:head.hash},
    state:cited({quoteAsset,quoteDecimals,nav:base.nav,supply:base.supply,sharePrice:base.nav !== null && BigInt(base.supply) ? {numerator:base.nav,denominator:base.supply,unit:'quote base units per share base unit; exact rational'} : null,balances:p.balances,range:p.range,feePolicy:p.feePolicy ?? null,reserve:p.reserve ?? null,appraisal:p.appraisal,appraisalAgeSeconds:p.appraisal ? Math.max(0,Number(head.timestamp)-p.appraisal.observedAt) : null,activity:p.activity},[citation]),
    ...(redemptions.length ? {redemptions} : {}),activity:periodActivity,operations:ops,capital:o.wallet ? cited(snapshot,[citation]) : null,gaps }
}
export type Sentence = { id: string; text: string; citations: Citation[] }
export function reportFacts(r: Report): Sentence[] {
  const facts: Sentence[] = [
    {id:'status',text:`Market state: ${r.state.value.activity}. NAV: ${r.state.value.nav ?? 'unavailable'} base units of ${r.state.value.quoteAsset}; share supply: ${r.state.value.supply} share base units.`,citations:r.state.citations},
    {id:'appraisal',text:r.state.value.appraisalAgeSeconds === null ? 'No verified appraisal age is available for this market.' : `Appraisal age: ${r.state.value.appraisalAgeSeconds} seconds at the pinned block. Fresh: ${r.state.value.appraisal?.fresh}; exit valuation ready: ${r.state.value.appraisal?.ready}.`,citations:r.state.citations},
    {id:'earnings-scope',text:'Personal earnings cannot be inferred from engine-wide harvests or current marked value.',citations:r.state.citations},
  ]
  for (const s of r.redemptions ?? []) if (s.value.mode === 1) {
    const v = s.value
    facts.push({id:`wrapper-exit:${v.wrapper}`,text:`Async wrapper exit: requestRedeem locks shares; wait for issuer fulfilment, then claim using redeem or withdraw. Stated notice: ${v.terms.noticeSeconds} seconds. This is not a settlement guarantee; issuer controls and receiver eligibility still apply.`,citations:s.citations})
    facts.push({id:`wrapper-queue:${v.wrapper}`,text:`Wrapper ${v.wrapper}: pending ${v.pendingShares} shares; claimable ${v.claimableShares} shares and ${v.claimableAssets} underlying atomic units. Oldest pending queue age: ${v.oldestPendingAgeSeconds ?? 'none'} seconds (${v.ageConvention}). Period fulfilments: ${v.fulfilments.count}, ${v.fulfilments.shares} shares, ${v.fulfilments.assets} assets; claims: ${v.claims.count}, ${v.claims.shares} shares, ${v.claims.assets} assets.`,citations:s.citations})
  }
  if (r.administratorNav && !r.administratorNav.value.stale && !r.administratorNav.value.issues.length) {
    const n = r.administratorNav.value
    facts.push({ id: 'administrator-nav', text: `Approved administrator NAV as of ${n.asOf}: ${n.navPerUnit} ${n.currency} atomic units per whole asset unit; total ${n.totalNav}. Appraisal tick in use: ${n.appraisalTick ?? 'unavailable'}. Deviation in basis points: ${n.deviationBps ?? 'unavailable'}. Days to next report: ${n.daysToNextReport}. Source hash: ${n.sourceHash}.`, citations: r.administratorNav.citations })
  }
  if (r.activity) for (const f of r.activity.harvests.value.fees) facts.push({id:`fees:${f.token}`,text:`Period engine-wide harvest for ${f.token}: gross ${f.gross ?? 'unavailable'}, protocol fee ${f.protocol ?? 'unavailable'}, retained for holders ${f.holders} token base units.`,citations:r.activity.harvests.citations})
  else facts.push({id:'fees-unavailable',text:'Period harvest history unavailable; no earnings total is inferred.',citations:r.state.citations})
  if (r.capital) for (const f of capitalFacts(r.capital.value)) {
    if (f.id.endsWith(':fees') || f.id.includes(':blocker-') || f.id.includes(':dossier-')) continue
    facts.push({id:`capital:${f.id}`,text:f.text,citations:r.capital.citations})
  }
  // Journal text is untrusted data, never promoted into answer prose.
  if (r.operations) for (const [i,d] of r.operations.decisions.entries()) if (/^[a-z_]+$/.test(d.value.routing) && /^[a-z0-9_:-]+$/.test(d.value.reason)) facts.push({id:`decision:${i}`,text:`Recorded ${d.value.routing} decision reason: ${d.value.reason}.`,citations:d.citations})
  return facts
}
export const reportJson = (r: Report) => JSON.stringify(r,null,2)
/** JSON is included so every field and citation survives markdown rendering without model prose. */
export const reportMarkdown = (r: Report) => `# Market servicing report\n\nTestnet only. Amounts are atomic units; NAV is a mark, not a payout promise.\n\n\`\`\`json\n${reportJson(r).replaceAll('`','\\u0060')}\n\`\`\`\n`
