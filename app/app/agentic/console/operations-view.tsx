import { Source } from './source'
import type { ConsoleData } from '@/lib/agentic/console/model'
import { weeklyMarkdown } from '@/lib/agentic/supervisor/weekly-markdown'

const ROOM = { watch: 'watches and reports', prepare: 'prepares; a person approves', act: 'acts within hard limits' } as const
/** The gate's verdict in plain words. It informs the owner; it never changes an agent's room by itself. */
function gateLine(gate: string, m: { weeks: number; reviewed: number; corrections: number }) {
  if (gate === 'not_measured') return 'Not measured yet — no recorded reviewer decisions for this agent in the last 8 weeks.'
  const counts = `${m.corrections} corrections in ${m.reviewed} reviewed runs over ${m.weeks} ${m.weeks === 1 ? 'week' : 'weeks'}`
  if (gate === 'pull_back') return `Pull back: over 20% corrected (${counts}).`
  if (gate === 'not_enough_data') return `Not enough data to expand yet: needs 4 weeks and 20 reviewed runs (${counts}).`
  if (gate === 'ready_to_expand') return `Ready for more room: 5% or fewer corrected (${counts}). The owner decides.`
  return `Hold: between 5% and 20% corrected (${counts}).`
}
const card = 'rounded-2xl border border-[#E4E4F2] bg-white p-6 space-y-3'
const link = 'text-[#2746FF] underline underline-offset-4'
const json = (value: unknown) => <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(value, null, 2)}</pre>
export function OperationsViews({ data, area, runs }: { data: ConsoleData; area: string; runs?: string }) {
  if (area === 'roster') return <section className="space-y-5" aria-label="Agent roster">
    <h2 className="text-2xl font-semibold">Agent roster</h2>
    <p>Last 30 days of recorded activity and reviewer corrections. A routing decision is not a transaction. Missing run logs remain unavailable.</p>
    {!data.roster?.length && <p className={card}>Agent activity records unavailable.</p>}
    <div className="grid gap-5 lg:grid-cols-2">{data.roster?.map(agent => <article id={`agent-${agent.id}`} className={card} key={agent.id}>
      <h3 className="text-xl font-semibold">{agent.name}</h3><p><strong>Limits:</strong> {agent.limit}</p>
      <p><strong>Owner:</strong> {agent.owner} · <strong>Room:</strong> {ROOM[agent.mode]}</p>
      <p><strong>Gate:</strong> {gateLine(agent.gate, agent.measured)}</p>
      <p><strong>Last run:</strong> {agent.runs[0] ? <Source evidence={data.evidence} id={agent.runs[0].source}>{new Date(agent.runs[0].at).toISOString()}</Source> : 'Unavailable — no run recorded in this window.'}</p>
      {!!agent.runs.length && <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <caption className="text-left">{runs === agent.id ? 'All' : 'Latest 5'} recorded runs · {agent.name}</caption>
        <thead><tr>{['Time (UTC)', 'Actions', 'Escalations', 'Link'].map(label => <th className="px-2 py-2" scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{(runs === agent.id ? agent.runs : agent.runs.slice(0, 5)).map(row => <tr className="border-t border-[#E4E4F2]" key={row.source}>
          <td className="px-2 py-2 whitespace-nowrap"><time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toISOString()}</time></td>
          <td className="px-2 py-2">{row.actions ?? 'Unavailable'}</td><td className="px-2 py-2">{row.escalations ?? 'Unavailable'}</td>
          <td className="px-2 py-2"><Source evidence={data.evidence} id={row.source}>Run JSON</Source></td>
        </tr>)}</tbody>
      </table></div>}
      {agent.runs.length > 5 && <a className={link} href={runs === agent.id ? `?area=roster#agent-${agent.id}` : `?area=roster&runs=${agent.id}#agent-${agent.id}`}>{runs === agent.id ? 'Show latest 5' : `Show all ${agent.runs.length} runs`}</a>}
      <p><strong>Reviewer corrections:</strong> {agent.corrections.length ? agent.corrections.map(c => <span key={c.id}><Source evidence={data.evidence} id={`candidate-${c.id}`}>{c.createdAt}</Source>{' '}</span>) : 'No corrections recorded in this window.'}</p>
    </article>)}</div>
    <article className={card}><h3 className="text-xl font-semibold">Corrections → eval candidates</h3><p>Rejections, edits and returned packages are pending human review. Nothing here changes an eval set. Accept a reviewed ID with the explicit local script using agentic-accept-correction.</p>
      {!data.corrections?.length && <p>No correction candidates recorded. Make a scoped reviewer correction to create one.</p>}
      {data.corrections?.map(c => <details key={c.id}><summary className="cursor-pointer text-[#2746FF]">{c.suite} · {c.id}</summary><Source evidence={data.evidence} id={`candidate-${c.id}`} />{json({ input: c.input, agentOutput: c.agentOutput, correction: c.correction })}</details>)}
    </article>
  </section>
  if (area === 'scorecard') return <section className="space-y-5" aria-label="Weekly scorecard"><h2 className="text-2xl font-semibold">Weekly scorecard</h2>
    <p>T35 weekly measures, unchanged. Stored weeks appear chronologically; each includes its previous-week comparison. <Source evidence={data.evidence} id="measures-journal">Measurement journal</Source></p>
    {!data.scorecards?.length && <p className={card}>No stored weeks available. Record supervisor activity to populate the report.</p>}
    {!!data.scorecards?.length && <div className={`${card} overflow-auto`}><h3 className="text-xl font-semibold">Trend over stored weeks</h3><table className="w-full text-left text-sm"><thead><tr><th>Week</th><th>Automatic share</th><th>Escalated decisions</th><th>Servicing answered share</th></tr></thead><tbody>{data.scorecards.map(report => <tr key={report.week}><td><Source evidence={data.evidence} id={`week-${report.week}`}>{report.week}</Source></td>{['automatic.all.share', 'automatic.all.escalate', 'questions.all.share'].map(key => <td key={key}><Source evidence={data.evidence} id={`week-${report.week}`}>{report.metrics[key]?.current.value == null ? 'No data' : key.endsWith('.share') ? `${(report.metrics[key].current.value! * 100).toFixed(1)}%` : report.metrics[key].current.value}</Source></td>)}</tr>)}</tbody></table><p>Shares are percentages rounded to one decimal; linked JSON retains the original T35 fractions. No averages across weeks.</p></div>}
    {data.scorecards?.map(report => <article className={card} key={report.week}><h3 className="text-xl font-semibold">{report.week}</h3><Source evidence={data.evidence} id={`week-${report.week}`}>Original T35 JSON</Source>
      <pre className="overflow-auto whitespace-pre-wrap text-sm">{weeklyMarkdown(report)}</pre>
      <details><summary className="cursor-pointer text-[#2746FF]">Metric values and exact journal rows</summary><dl>{Object.entries(report.metrics).map(([key, m]) => <div key={key} className="py-2"><dt>{key}</dt><dd>{m.current.value ?? 'No data'} · change {m.change.value ?? 'No data'}{' '}{m.change.entries.map(id => <span key={id}><Source evidence={data.evidence} id={`weekly-row-${id}`}>{id}</Source>{' '}</span>)}</dd></div>)}</dl></details>
      {data.alertAges?.filter(row => row.week === report.week).map(row => <div key={row.week}><h4 className="font-semibold">Open alerts by age</h4><p>As of {new Date(row.at).toISOString()}; observed journal only.</p>{!row.alerts.length && <p>No unresolved alerts in the available recording; missing observations do not establish a healthy system.</p>}{row.alerts.map(alert => <p key={alert.id}><Source evidence={data.evidence} id={alert.source}>{alert.title} · {alert.ageMs === null ? 'Age unavailable' : `${Math.floor(alert.ageMs / 60000)} minutes`}</Source></p>)}</div>)}
      {data.correctionRates?.filter(r => r.week === report.week).map(({ rate }) => <div key={report.week}><h4 className="font-semibold">Additional measure: reviewer correction rate</h4><p>{rate.value === null ? 'Unavailable — no recorded reviewer decisions this week.' : `${(rate.value * 100).toFixed(1)}% (${rate.corrected} corrections / ${rate.total} recorded decisions)`}</p>{rate.sources.map(id => <span key={id}><Source evidence={data.evidence} id={id} />{' '}</span>)}</div>)}
    </article>)}
    <p className={card}>Documents-to-live duration and confirmed keeper executions within limits versus refusals are unavailable: current recordings lack linked stage transitions and a complete execution ledger. T35 routing totals do not establish execution. Open alert history is available in the inbox evidence.</p>
  </section>
  if (area === 'governance') return <section className="space-y-5" aria-label="Governance"><h2 className="text-2xl font-semibold">Governance</h2>
    <article className={card}><h3 className="text-xl font-semibold">Safe queue</h3><p>Recorded unsigned proposals only. Live Safe queue unavailable; refresh simulation and nonce before signing.</p>
      {!data.governance?.safe.length && <p>No unexpired prepared proposals in the available recording.</p>}
      {data.governance?.safe.map(item => <div key={item.id}><h4>{item.title}</h4>{json(item.transaction)}<Source evidence={data.evidence} id="governance" /></div>)}
    </article>
    <article className={card}><h3 className="text-xl font-semibold">Timelocked changes in flight</h3><p>Time remaining is calculated at page load from the recorded ETA. Reaching ETA does not confirm execution.</p>
      {!data.governance?.pending.length && <p>No pending changes recorded; current on-chain state unavailable.</p>}
      {data.governance?.pending.map(({ item, eta, remainingMs }) => <div key={item.id}><p>{item.title}</p><p>{eta === null ? 'ETA unavailable.' : `${new Date(eta).toISOString()} · ${remainingMs === 0 ? 'ETA reached; explicit confirmation still required' : `${Math.ceil(remainingMs! / 60000)} minutes remaining`}`}</p><Source evidence={data.evidence} id="governance" /></div>)}
    </article>
    <article className={card}><h3 className="text-xl font-semibold">Role holders</h3><p>Current role holders are unverified. Below are historical observations; intended Safe/operator identities remain unassigned where null.</p>
      {data.roles ? <><Source evidence={data.evidence} id="roles">Intended assignments and limits</Source>{json(data.roles.identities)}</> : <p>{data.mode === 'hosted' ? 'Governance local files are available in local review.' : 'Role configuration unavailable.'}</p>}
      {data.roleAudit?.map((row, i) => <details key={i}><summary className="cursor-pointer text-[#2746FF]">{row.name} · chain {row.chainId} · block {row.block ?? 'unavailable'}</summary>{json(row.observed)}<Source evidence={data.evidence} id="role-audit" /></details>)}
    </article>
    <article className={card}><h3 className="text-xl font-semibold">Last key-rotation drill</h3><p>Internal record. No public drill evidence available.</p></article>
  </section>
  return null
}
