'use client'
import { useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { MwAuthGuard } from '@/components/web2/MwAuthGuard'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import type { MonitorView } from '@/lib/agentic/monitor/repository'
import { notices, type StoredFinding, type Role } from '@/lib/agentic/monitor/checks'
export default function MonitorPage() {
  const { getAccessToken } = usePrivy(), { address } = useMintwareIdentity()
  const [runs, setRuns] = useState<MonitorView['runs']>([])
  const [tenant, setTenant] = useState(''), [rows, setRows] = useState<StoredFinding[]>([]), [message, setMessage] = useState(''), [busy, setBusy] = useState(false)
  async function load(id?: string, note?: string) {
    setBusy(true)
    try {
      const token = await getAccessToken()
      const res = await fetch('/api/agentic/monitor', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-wallet-address': address ?? '' }, body: JSON.stringify({ tenantId: tenant, id, note }) })
      const data = await res.json(); if (!res.ok) throw Error(data.error)
      setRows(data.findings); setRuns(data.runs); setMessage(id ? 'Acknowledged. The finding remains active until the check passes.' : 'Findings loaded.')
    } catch (e) { setMessage((e as Error).message) } finally { setBusy(false) }
  }
  const card = (f: StoredFinding) => <article key={f.id} className="space-y-2 rounded border p-4">
    <h3 className="font-semibold">{f.reason.replaceAll('_', ' ')} · {f.status}</h3><p>{f.severity === 'critical' || f.kind === 'documents' ? notices[f.kind] : `${f.kind.replaceAll('_', ' ')} requires attention.`}</p>
    <p className="break-all">{f.subject.id} · Chain {f.chainId} · Block {f.blockNumber}</p><p>First seen {new Date(f.firstSeen * 1000).toISOString()} · Last seen {new Date(f.lastSeen * 1000).toISOString()}</p>
    <details><summary>Evidence and thresholds</summary><pre className="overflow-auto text-xs">{JSON.stringify(f.values, null, 2)}</pre></details>
    {f.kind === 'documents' && f.subject.assetId && <a className="underline" href={`/app/agentic/review/${encodeURIComponent(f.subject.assetId)}`}>Open reviewer queue</a>}
    {f.status !== 'resolved' && <form onSubmit={e => { e.preventDefault(); void load(f.id, String(new FormData(e.currentTarget).get('note'))) }} className="flex gap-2"><input name="note" aria-label="Acknowledgement note" required maxLength={280} className="rounded border p-2" placeholder="Action note" /><button disabled={busy} className="rounded border p-2">Acknowledge</button></form>}
  </article>
  return <MwAuthGuard><main className="mx-auto max-w-4xl space-y-6 p-8"><header><p className="rounded bg-amber-100 p-3">Testnet · Experimental monitoring · No notifications or transactions</p><h1 className="mt-4 text-3xl font-semibold">Monitoring</h1></header>
    <form onSubmit={e => { e.preventDefault(); void load() }} className="flex gap-3"><input aria-label="Organization ID" value={tenant} onChange={e => { setTenant(e.target.value); setRows([]); setRuns([]) }} placeholder="Organization ID" className="rounded border p-2" required /><button disabled={busy}>Load findings</button></form><p role="status">{message}</p>
    <section aria-label="Check coverage"><h2 className="text-xl">Latest checks</h2><p>Empty findings do not establish health. Checks with errors retain their prior findings.</p>{runs.map(r => <div key={r.chainId} className="my-3 rounded border p-3"><p>Chain {r.chainId} · Block {r.blockNumber} · {new Date(r.observedAt * 1000).toISOString()}</p>{r.errors?.map(e => <p role="alert" className="break-all" key={e.check}>{e.check}: {e.reason}</p>)}</div>)}</section>
    {(['operator', 'issuer', 'reviewer', 'investor_notice'] as Role[]).map(role => <section key={role} className="space-y-3"><h2 className="text-xl font-semibold">{role.replaceAll('_', ' ')}</h2>{(['critical', 'warn', 'info'] as const).map(severity => { const group = rows.filter(f => f.status !== 'resolved' && f.route.includes(role) && f.severity === severity); return group.length ? <div key={severity} className="space-y-2"><h3>{severity.toUpperCase()}</h3>{group.map(card)}</div> : null })}</section>)}
    <details><summary>Resolved history</summary>{rows.filter(f => f.status === 'resolved').map(card)}</details>
  </main></MwAuthGuard>
}
