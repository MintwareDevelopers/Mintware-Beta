'use client'
// Today: what needs a person first, then the money and the agents at a glance, then what happened, newest first.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { FeedItem, NeedsYou, OsData } from '@/lib/agentic/os/model'
import { useMarkets, dollars } from '@/components/earn/useEarn'
import { Ago, Clock, dayLabel, Expires, H1, Pill, ToneDot, useNow } from './ui'

export function TodayView({ data, preview }: { data: OsData; preview: boolean }) {
  const [pick, setPick] = useState<string | null>(data.needsYou[0]?.id ?? null)
  const chosen = data.needsYou.find((n) => n.id === pick) ?? data.needsYou[0] ?? null
  const n = data.needsYou.length
  return (
    <div>
      <section className="ew-vivid p-[clamp(20px,3vw,30px)]">
        <H1>{n === 0 ? 'Nothing needs you' : n === 1 ? '1 thing needs you' : `${n} things need you`}</H1>
        <p className="mt-2 text-[16.5px] ew-dim max-w-[70ch]">{n ? data.needsYou.map((x) => `${x.market}: ${x.title}`).join(' ') : 'The agents haven’t raised anything that needs a person.'}</p>
        <RunStrip data={data} />
      </section>

      <Stats data={data} />

      {n > 0 && (
        <div className="grid gap-4 mt-6 min-[1050px]:grid-cols-[340px_minmax(0,1fr)] items-start">
          <section aria-labelledby="needs">
            <h2 id="needs" className="text-[22px] mb-3">Needs you <span style={{ color: 'var(--mw-ink-3)' }}>({n})</span></h2>
            <ul className="grid gap-2.5 list-none p-0 m-0">
              {data.needsYou.map((x) => (
                <li key={x.id}>
                  <button onClick={() => setPick(x.id)} aria-pressed={chosen?.id === x.id} className="w-full text-left ew-card p-4 cursor-pointer border-0 flex gap-3 items-start" style={chosen?.id === x.id ? { boxShadow: '0 0 0 2px #2746FF, var(--mw-card)' } : undefined}>
                    <ToneDot tone={x.kind === 'problem' ? 'problem' : 'step'} />
                    <span className="min-w-0"><small className="block text-[13px]" style={{ color: x.kind === 'problem' ? '#A43C17' : 'var(--mw-ink-3)' }}>{x.kind === 'problem' ? 'Problem' : x.kind === 'step' ? 'Ready to approve' : 'Question'} · <Ago at={x.since} /></small><b className="font-semibold text-[16px] leading-[1.3] block mt-0.5">{x.title}</b><small className="block text-[13.5px] mt-1" style={{ color: 'var(--mw-ink-3)' }}>{x.market}{x.expiresAt ? <> · <Expires at={x.expiresAt} /></> : null}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {chosen && <Detail x={chosen} preview={preview} />}
        </div>
      )}

      <div className="grid gap-6 mt-9 min-[1050px]:grid-cols-[minmax(0,1fr)_340px] items-start">
        <Feed data={data} />
        <Notes data={data} />
      </div>
    </div>
  )
}

/** One dot per agent run in the last 24 hours, on a line that would hold one every 15 minutes. */
function RunStrip({ data }: { data: OsData }) {
  const now = useNow(), s = data.schedule
  const start = (now ?? data.now) - 86_400_000
  return (
    <div className="mt-6">
      <div className="relative h-[34px]" aria-hidden="true">
        <i className="absolute left-0 right-0 top-1/2 border-t-2 border-dashed" style={{ borderColor: '#ffffff73' }} />
        {s.recent.map((r) => <i key={r.at} className="absolute top-1/2 w-3.5 h-3.5 rounded-full -translate-x-1/2 -translate-y-1/2" style={{ left: `${Math.max(0, Math.min(100, ((r.at - start) / 86_400_000) * 100))}%`, background: r.unfinished ? '#FFB59B' : '#fff', boxShadow: '0 0 0 4px #ffffff30' }} title={`${r.unfinished} unfinished`} />)}
        
      </div>
      <div className="flex justify-between gap-3 text-[13.5px] ew-dim mt-1 text-center"><span className="shrink-0">24 h ago</span><span>{s.runs24h} of {s.expected24h} expected agent runs{s.recent.some((r) => r.unfinished) ? '. Coral means some checks didn’t finish' : ''}</span><span className="shrink-0">Now</span></div>
    </div>
  )
}

function Stats({ data }: { data: OsData }) {
  const m = useMarkets(), s = data.schedule
  const money = m.state === 'ok' ? m.data.reduce((t, x) => t + (x.navQuote ?? 0), 0) : null
  const cell = (k: string, v: React.ReactNode, note: React.ReactNode, warn = false) => (
    <div className="p-5" key={k}><small className="text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{k}</small><p className="font-display text-[28px] leading-[1.2]" style={warn ? { color: '#A43C17' } : undefined}>{v}</p><small className="text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{note}</small></div>
  )
  return (
    <div className="ew-card mt-4 grid grid-cols-2 min-[900px]:grid-cols-4 divide-x divide-[#E0E6F6] max-[899px]:[&>*:nth-child(3)]:border-l-0">
      {cell('Test money in our markets', money == null ? (m.state === 'loading' ? '…' : 'Unavailable') : dollars(money), m.state === 'ok' ? `${m.data.length} markets, read from chain` : 'Read from chain')}
      {cell('Needs a person', String(data.needsYou.length), `${data.notices.length} notes for information`)}
      {cell('Agent runs, last 24 hours', `${s.runs24h} of ${s.expected24h}`, 'Meant to run every 15 minutes', s.runs24h < s.expected24h / 2)}
      {cell('Last agent run', <Ago at={s.lastRun} />, s.onTime ? 'On schedule' : 'Late', !s.onTime)}
    </div>
  )
}

function Detail({ x, preview }: { x: NeedsYou; preview: boolean }) {
  return (
    <section className="ew-card p-[clamp(20px,3vw,30px)]" aria-label="Details">
      <div className="flex items-center gap-3"><ToneDot tone={x.kind === 'problem' ? 'problem' : 'step'} size={40} /><span><b className="font-semibold">{x.who}</b><small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{x.market} · raised <Ago at={x.since} /></small></span>{x.acknowledged && <span className="ml-auto"><Pill>Acknowledged</Pill></span>}</div>
      <h2 className="text-[clamp(24px,2.6vw,32px)] leading-[1.15] mt-5">{x.title}</h2>
      <p className="mt-2 text-[16px] leading-[1.55] max-w-[60ch]" style={{ color: 'var(--mw-ink-2)' }}>{x.detail}</p>
      {(x.facts.length > 0 || x.expiresAt) && (
        <dl className="grid grid-cols-2 min-[700px]:grid-cols-3 gap-3 mt-5">
          {x.facts.map(([k, v]) => <div key={k} className="rounded-[14px] p-4" style={{ boxShadow: 'inset 0 0 0 1px #E3E9F8' }}><dt className="text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>{k}</dt><dd className="m-0 font-semibold text-[16px] mt-0.5">{v}</dd></div>)}
          {x.expiresAt && <div className="rounded-[14px] p-4" style={{ boxShadow: 'inset 0 0 0 1px #E3E9F8' }}><dt className="text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>Time to approve</dt><dd className="m-0 font-semibold text-[16px] mt-0.5"><Expires at={x.expiresAt} /></dd></div>}
        </dl>
      )}
      {x.facts.length > 0 && <p className="mt-2 text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>As the agent recorded them.</p>}
      <div className="rounded-[16px] p-5 mt-5" style={{ background: '#F1F4FD' }}>
        <b className="font-semibold text-[15px]" style={{ color: '#1F3BE0' }}>{x.kind === 'step' ? 'What happens if you approve' : 'What clears it'}</b>
        <p className="mt-1 text-[15.5px] leading-[1.55]">{x.kind === 'step' ? 'You see exactly what will be sent, it’s checked again, and it’s signed with the operator’s Privy wallet. It’s written to the permanent record either way.' : 'The agent checks again on its next run. When the problem is gone, this clears by itself. Acknowledging it tells the team someone is on it; it doesn’t clear it.'}</p>
      </div>
      <div className="flex gap-2.5 flex-wrap mt-5">
        {x.kind === 'step' && x.reviewHref && (preview ? <span className="ew-btn opacity-50 cursor-not-allowed" aria-disabled="true">Review and approve</span> : <Link href={x.reviewHref} className="ew-btn">Review and approve</Link>)}
        {x.kind !== 'step' && !x.acknowledged && <Ack id={x.id} preview={preview} />}
        <Link href="/app/os/markets" className="ew-btn-2">See the market</Link>
      </div>
      {preview && <p className="mt-3 text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>Actions are switched off in this preview.</p>}
    </section>
  )
}

function Ack({ id, preview }: { id: string; preview: boolean }) {
  const router = useRouter(), [state, set] = useState<'' | 'busy' | 'done' | 'failed'>('')
  if (preview) return <span className="ew-btn opacity-50 cursor-not-allowed" aria-disabled="true">Acknowledge</span>
  const go = async () => {
    set('busy')
    try { const r = await fetch('/api/agentic/console/ack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }); if (!r.ok) throw Error(); set('done'); router.refresh() } catch { set('failed') }
  }
  return <span className="inline-flex items-center gap-3"><button onClick={() => void go()} disabled={state === 'busy' || state === 'done'} className="ew-btn">{state === 'busy' ? 'Saving…' : state === 'done' ? 'Acknowledged' : 'Acknowledge'}</button><span role="status" className="text-[14px]" style={{ color: state === 'failed' ? '#A43C17' : 'var(--mw-ink-3)' }}>{state === 'failed' ? 'That didn’t save. Reload and try again.' : state === 'done' ? 'Saved to the record. It stays open until fixed.' : ''}</span></span>
}

function Feed({ data }: { data: OsData }) {
  const now = useNow(), feed = data.feed
  const groups = useMemo(() => {
    const out: [string, FeedItem[]][] = []
    for (const f of feed.slice(0, 40)) { const k = now ? dayLabel(f.at, now) : ''; const last = out.at(-1); if (last && last[0] === k) last[1].push(f); else out.push([k, [f]]) }
    return out
  }, [feed, now])
  return (
    <section aria-labelledby="feed">
      <h2 id="feed" className="text-[22px]">What’s happening</h2>
      {data.feed.length === 0 ? <p className="ew-card p-6 mt-3 text-[15.5px]" style={{ color: 'var(--mw-ink-3)' }}>Nothing recorded yet.</p> : groups.map(([day, rows]) => (
        <div key={day + rows[0].at} className="mt-4">
          <h3 className="text-[14px] font-semibold mb-2" style={{ color: 'var(--mw-ink-3)' }} suppressHydrationWarning>{day}</h3>
          <ol className="ew-card px-5 list-none m-0">{rows.map((f, i) => (
            <li key={f.at + f.title + i} className="flex gap-3.5 py-3.5 items-start" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}>
              <ToneDot tone={f.tone} size={32} />
              <span className="flex-1 min-w-0"><b className="font-semibold text-[15.5px]">{f.title}</b><small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{[f.market, f.detail].filter(Boolean).join(' · ')}</small></span>
              <small className="text-[13.5px] shrink-0" style={{ color: 'var(--mw-ink-3)' }}><Clock at={f.at} /></small>
            </li>))}</ol>
        </div>
      ))}
      <p className="mt-3 text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>From the permanent record: the last 100 agent runs and everything people did. <Link href="/app/os/records" className="underline" style={{ color: 'inherit' }}>See all records</Link></p>
    </section>
  )
}

function Notes({ data }: { data: OsData }) {
  return (
    <aside aria-labelledby="notes">
      <h2 id="notes" className="text-[22px]">For information</h2>
      <p className="text-[14.5px] mt-1" style={{ color: 'var(--mw-ink-3)' }}>Notes the agents left. Nothing needs doing.</p>
      {data.notices.length === 0 ? <p className="ew-card p-5 mt-3 text-[15px]" style={{ color: 'var(--mw-ink-3)' }}>No notes right now.</p> : (
        <ul className="ew-card px-5 mt-3 list-none">{groupNotes(data.notices).map(([title, markets], i) => <li key={title} className="py-3.5" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}><b className="font-semibold text-[15px] leading-[1.35] block">{title}</b><small className="text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{markets.join(', ')}</small></li>)}</ul>
      )}
    </aside>
  )
}

/** The same note on several markets reads once, with the markets listed. */
function groupNotes(notes: NeedsYou[]): [string, string[]][] {
  const m = new Map<string, string[]>()
  for (const n of notes) m.set(n.title, [...new Set([...(m.get(n.title) ?? []), n.market])])
  return [...m.entries()]
}
