import { AlertsPanel } from './alerts-panel'
import { Source } from './source'
import { OperationsViews } from './operations-view'
import { AcknowledgeAction } from './AcknowledgeAction'
import { FactActions } from './FactActions'
import { stages, type ConsoleData } from '@/lib/agentic/console/model'
const areas = [['inbox', 'Decisions inbox'], ['markets', 'Markets'], ['pipeline', 'Issuer pipeline'], ['roster', 'Agent roster'], ['scorecard', 'Weekly scorecard'], ['governance', 'Governance'], ['golive', 'Go-live owner pack']] as const
const card = 'rounded-2xl border border-[#E4E4F2] bg-white p-6 shadow-sm'
const link = 'text-[#2746FF] underline underline-offset-4'
export function ConsoleView({ data, area, runs }: { data: ConsoleData; area: string; runs?: string }) {
  const selected = areas.some(([id]) => id === area) ? area : 'inbox'
  return <main className="min-h-screen bg-[#F8F8FC] text-slate-800">
    <div className="mx-auto max-w-7xl space-y-8 px-5 py-10 md:px-10">
      <header className="space-y-3">
        <p className="text-sm font-semibold uppercase tracking-widest text-[#2746FF]">Mintware / Operations</p>
        <h1 className="text-4xl font-semibold tracking-tight">Operator console</h1>
        <p className="max-w-3xl text-slate-600">Decisions that need you. {data.mode === 'hosted' ? 'Recorded hosted observations.' : 'Recorded fixtures and local review only.'} Review prepared actions and sign in your own wallet.</p>
        <p className="inline-block rounded-full bg-[#FFF0EB] px-4 py-2 text-sm text-[#9B4933]">Historical observations · Refresh evidence before acting</p>
      </header>
      <nav aria-label="Console areas" className="flex flex-wrap gap-2">
        {data.mode === 'hosted' && <a href="/app/agentic/console/review" className="rounded-xl border bg-white px-4 py-3 text-sm">Review and sign</a>}
        {areas.map(([id, name], index) => <a key={id} href={`?area=${id}`} aria-current={selected === id ? 'page' : undefined} className={`rounded-xl border px-4 py-3 text-sm ${selected === id ? 'border-[#2746FF] bg-[#EEEEFF] text-[#2746FF]' : 'border-[#E4E4F2] bg-white text-slate-600'}`}>
          {name}
        </a>)}
      </nav>
      {!!data.notices.length && <aside className="space-y-2 rounded-xl border border-[#F1CFC3] bg-[#FFF7F3] p-4" aria-label="Missing evidence">{data.notices.map(n => <p key={n}>{n}</p>)}</aside>}
      {selected === 'inbox' && <section className="space-y-5" aria-label="Decisions inbox">
        <AlertsPanel alerts={data.alerts ?? []} hosted={data.mode === 'hosted'} />
        <div><h2 className="text-2xl font-semibold">Waiting on a person</h2><p className="mt-2 text-slate-600">Urgent blockers first, then reviews and policy requests. Scoped review opens the existing approval workflow.</p></div>
        {!data.decisions.length && <p className={card}>No pending items in the available evidence. Load supervisor records and a local fact review queue to see decisions.</p>}
        {data.decisions.map(item => <article key={item.id} className={card}>
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3"><div><p className="text-sm text-slate-500">{item.kind}</p><h3 className="mt-1 text-lg font-semibold">{item.title}</h3></div><span className={`rounded-full px-3 py-1 text-sm ${item.urgency === 'Urgent' ? 'bg-[#FFF0EB] text-[#9B4933]' : 'bg-[#EEEEFF] text-[#2746FF]'}`}>{item.urgency}</span></div>
          <dl className="grid gap-4 md:grid-cols-3">{[['What the agent saw', item.saw], ['Rule that stopped it', item.rule], ['Recommendation', item.recommendation]].map(([label, value]) => <div key={label}><dt className="text-sm font-medium text-slate-500">{label}</dt><dd className="mt-1 break-words">{value} <Source evidence={data.evidence} id={item.source}>Evidence</Source></dd></div>)}</dl>
          {item.transaction !== undefined && <details className="mt-4 rounded-xl bg-[#F8F8FC] p-4"><summary className="cursor-pointer text-[#2746FF]">Unsigned transaction and recorded simulation</summary><pre className="mt-3 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(item.transaction, null, 2)}</pre><p className="mt-3 text-sm">A missing simulation is unavailable, never success. Open Review and sign to re-simulate before signing in your wallet.</p></details>}
          {item.packHref && data.golive?.steps.some(step => item.packHref === `?area=golive#pack-${step.id}`) && <a href={item.packHref} className="mt-4 inline-block text-[#2746FF] underline">View owner pack step</a>}
          {data.mode === 'hosted' && item.id.startsWith('inbox-') && <AcknowledgeAction id={item.id.slice(6)} />}
          {item.factFingerprint && <FactActions fingerprint={item.factFingerprint} />}
          {item.reviewHref && <a href={item.reviewHref} className="mt-5 inline-block rounded-lg border border-[#2746FF] bg-[#EEEEFF] px-4 py-2 text-[#2746FF]">Open scoped review</a>}
        </article>)}
      </section>}
      {selected === 'markets' && <section className="space-y-5" aria-label="Markets"><h2 className="text-2xl font-semibold">Markets</h2><p className="text-slate-600">Amounts stay separate by token and chain. Saved snapshots describe their recorded block, not today.</p>
        {!data.markets.length && <p className={card}>Market observations missing. Supply a recorded capital snapshot or complete the local demo.</p>}
        <div className="grid items-start gap-5 lg:grid-cols-2">{data.markets.map(m => <article key={m.id} className={card}><h3 className="mb-5 text-xl font-semibold">{m.id}</h3><dl className="space-y-4">{m.readings.map((r, i) => <div key={`${r.label}-${i}`}><dt className="text-sm text-slate-500">{r.label}</dt><dd className="mt-1 break-words"><Source evidence={data.evidence} id={r.source}>{r.text}</Source></dd></div>)}</dl><p className="mt-5 border-t border-[#E4E4F2] pt-4"><Source evidence={data.evidence} id={m.source === 'demo-report' ? m.source : `log-${m.id}`}>Engine decision log</Source></p></article>)}</div>
      </section>}
      {data.mode === 'hosted' && (selected === 'golive' || (selected === 'pipeline' && !data.pipeline.length)) && <p>Available in local review.</p>}
      {selected === 'pipeline' && (data.mode !== 'hosted' || data.pipeline.length > 0) && <section className="space-y-5" aria-label="Issuer pipeline"><h2 className="text-2xl font-semibold">Issuer pipeline</h2><p className="text-slate-600">Stage reflects saved evidence. Fixture sign-off never means public launch.</p><ol className="flex flex-wrap gap-2" aria-label="Pipeline stages">{stages.map(s => <li key={s} className="rounded-full bg-[#EEEEFF] px-3 py-2 text-sm text-[#2746FF]">{s}</li>)}</ol>
        {!data.pipeline.length && <p className={card}>Asset intake and stage history missing. Load onboarding fixtures or the local review session.</p>}
        {data.pipeline.map(p => <article key={p.id} className={card}><div className="flex flex-wrap justify-between gap-3"><h3 className="text-xl font-semibold">{p.id}</h3><span className="text-[#2746FF]">{p.stage}</span></div><p className="mt-3"><strong>Waiting on:</strong> {p.waiting}</p><p className="my-3 text-slate-500"><strong>Time in stage:</strong> {p.time}</p><Source evidence={data.evidence} id={p.source}>Stage evidence</Source></article>)}
      </section>}
      {data.mode !== 'hosted' && selected === 'golive' && <section aria-label="Go-live owner pack" className="space-y-5">
        <h2 className="text-2xl font-semibold">Go-live owner pack</h2>
        <p>Recorded {data.golive?.createdAt ?? 'preflight unavailable'}. Refresh before signing. Dependencies must be satisfied in order.</p>
        <ol className="space-y-4">{data.golive?.steps.map(step => <li id={`pack-${step.id}`} key={step.id} className={card}>
          <h3 className="text-lg font-semibold">{step.title} · {step.status}</h3><p>{step.market} · Requires: {step.dependsOn.join(', ') || 'none'}</p>
          <p className="mt-3 whitespace-pre-wrap break-words">{step.detail}</p>
          {step.bundleIds.map(id => <details key={id}><summary>Unsigned bundle {id}</summary><pre className="overflow-auto text-xs">{JSON.stringify(data.golive?.bundles.find(b => b.id === id),null,2)}</pre></details>)}
          <Source evidence={data.evidence} id="golive">Recorded pack and transaction checks</Source>
        </li>)}</ol>
      </section>}
      <OperationsViews data={data} area={selected} runs={runs} />
      <section className="space-y-3 border-t border-[#E4E4F2] pt-6" aria-label="Evidence"><h2 className="text-xl font-semibold">Source records</h2><p className="text-sm text-slate-500">Exact recorded values and their provenance. Links above refer to these records.</p>{data.evidence.map(e => <details id={`source-${e.id}`} key={e.id} className="scroll-mt-6 rounded-xl border border-[#E4E4F2] bg-white p-4"><summary className="cursor-pointer break-words text-[#2746FF]">{e.label}</summary><pre className="mt-4 max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(e.value, null, 2)}</pre></details>)}</section>
    </div>
  </main>
}
