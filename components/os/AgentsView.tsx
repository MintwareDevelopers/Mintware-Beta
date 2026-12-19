'use client'
// The agents: what each may do, when it last ran, and whether the schedule is keeping up.
import type { OsData } from '@/lib/agentic/os/model'
import { Ago, H1, Lead, Pill } from './ui'

const ROOM = { watch: 'Watches and reports', prepare: 'Prepares; a person approves', act: 'Acts within hard limits' } as const

export function AgentsView({ data }: { data: OsData }) {
  const s = data.schedule, behind = s.runs24h < s.expected24h / 2
  return (
    <div>
      <H1>Agents</H1>
      <Lead>They read the markets and prepare steps. Moving money needs a person; the keeper only takes steps anyone is allowed to take. Each agent has an owner and a set amount of room.</Lead>
      <section className="ew-card p-6 mt-6 flex flex-wrap gap-6 items-center justify-between">
        <div><small className="text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>Schedule</small><p className="font-display text-[26px] leading-[1.2]">{s.runs24h} of {s.expected24h} runs in the last 24 hours</p><p className="text-[15px] mt-1 max-w-[62ch]" style={{ color: 'var(--mw-ink-2)' }}>Meant to run every 15 minutes. Last run <Ago at={s.lastRun} />.{behind ? ' The schedule that starts them often skips runs; making it reliable is the next piece of work.' : ''}</p></div>
        {behind ? <Pill warn>Behind schedule</Pill> : <Pill>On schedule</Pill>}
      </section>
      <div className="grid gap-4 mt-4 min-[900px]:grid-cols-2">
        {data.agents.map((a) => (
          <section key={a.id} className="ew-card p-6">
            <div className="flex justify-between gap-3 items-start"><h2 className="text-[22px]">{a.name}</h2>{a.problems24h > 0 ? <Pill warn>{a.problems24h} unfinished today</Pill> : <Pill>All finished today</Pill>}</div>
            <p className="text-[14.5px] mt-2 leading-[1.5]" style={{ color: 'var(--mw-ink-2)' }}>{a.limit}</p>
            <dl className="grid grid-cols-2 gap-3 mt-4 text-[14.5px]">
              <div><dt style={{ color: 'var(--mw-ink-3)' }}>Last ran</dt><dd className="m-0 font-semibold"><Ago at={a.lastRun} /></dd></div>
              <div><dt style={{ color: 'var(--mw-ink-3)' }}>Runs, last 24 hours</dt><dd className="m-0 font-semibold">{a.runs24h}</dd></div>
              <div><dt style={{ color: 'var(--mw-ink-3)' }}>Owner</dt><dd className="m-0 font-semibold">{a.owner}</dd></div>
              <div><dt style={{ color: 'var(--mw-ink-3)' }}>Room</dt><dd className="m-0 font-semibold">{ROOM[a.mode]}</dd></div>
            </dl>
          </section>
        ))}
      </div>
      {data.agents.length === 0 && <p className="ew-card p-6 mt-4">No agent runs are in the recorded window.</p>}
    </div>
  )
}
