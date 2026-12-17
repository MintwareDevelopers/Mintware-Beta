'use client'
// The permanent record: what people approved or acknowledged, every agent run and alert. It can't be edited.
import { useMemo, useState } from 'react'
import type { RecordRow } from '@/lib/agentic/os/model'
import { H1, Lead } from './ui'

const KINDS = ['All', 'Approval', 'Acknowledgement', 'Agent run', 'Alert'] as const
export function RecordsView({ rows }: { rows: RecordRow[] }) {
  const [kind, setKind] = useState<(typeof KINDS)[number]>('All'), [q, setQ] = useState('')
  const shown = useMemo(() => rows.filter((r) => (kind === 'All' || r.kind === kind) && (!q || `${r.kind} ${r.who} ${r.what} ${r.market ?? ''} ${r.proof ?? ''}`.toLowerCase().includes(q.toLowerCase()))).slice(0, 300), [rows, kind, q])
  return (
    <div>
      <H1>Records</H1>
      <Lead>Every approval, acknowledgement, agent run and alert, newest first. Nothing here can be changed or deleted.</Lead>
      <div className="flex flex-wrap gap-3 mt-6 items-center">
        <div className="ew-seg">{KINDS.map((k) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)} className="!px-3.5">{k}</button>)}</div>
        <label className="flex-1 min-w-[220px]"><span className="sr-only">Search records</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search records" className="w-full rounded-[12px] bg-white px-4 min-h-[44px] text-[15px] outline-none" style={{ boxShadow: '0 0 0 1px #E3E9F8' }} /></label>
      </div>
      <div className="ew-card mt-4 px-6 max-sm:px-4">
        <div className="grid gap-x-5 py-3 text-[13px] font-medium max-md:hidden grid-cols-[150px_140px_minmax(0,1.4fr)_1fr_auto]" style={{ color: 'var(--mw-ink-3)' }}><span>When</span><span>Type</span><span>What</span><span>Who</span><span>Proof</span></div>
        {shown.map((r, i) => (
          <div key={`${r.at}-${i}`} className="grid gap-x-5 gap-y-1 py-3 items-baseline md:grid-cols-[150px_140px_minmax(0,1.4fr)_1fr_auto]" style={{ borderTop: '1px solid #E0E6F6' }}>
            <span className="text-[14px] tabular-nums" style={{ color: 'var(--mw-ink-3)' }} suppressHydrationWarning>{new Date(r.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
            <span className="text-[14px] font-semibold">{r.kind}</span>
            <span className="text-[15px]">{r.what}{r.market && <small className="block text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>{r.market}</small>}</span>
            <span className="text-[14.5px]">{r.who}</span>
            <span className="text-[13.5px] font-mono" title={r.proof}>{r.proof ? (r.proofUrl ? <a href={r.proofUrl} target="_blank" rel="noreferrer" className="underline" style={{ color: '#2746FF' }}>{`${r.proof.slice(0, 8)}…${r.proof.slice(-4)}`}<span className="sr-only"> (opens the network explorer)</span></a> : `${r.proof.slice(0, 8)}…${r.proof.slice(-4)}`) : '–'}</span>
          </div>
        ))}
        {shown.length === 0 && <p className="py-6 text-[15px]" style={{ color: 'var(--mw-ink-3)' }}>No records match.</p>}
      </div>
      <p className="mt-3 text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>Showing the last 100 agent runs and everything people did in that time{rows.length > 300 ? `; the newest 300 of ${rows.length} are listed` : ''}.</p>
    </div>
  )
}
