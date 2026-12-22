'use client'
import { useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import type { IssuerRecord } from '@/lib/agentic/issuer/model'
import { OpeningPrepare } from './OpeningPrepare'
export function HostedIssuerClient({ tenantId, assetId, initial, admin }: { tenantId: string; assetId: string; initial: IssuerRecord | null; admin: boolean }) {
  const { getAccessToken } = usePrivy()
  const [record, setRecord] = useState(initial)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function send(command: object) {
    setBusy(true); setMessage('')
    try {
      const token = await getAccessToken()
      const response = await fetch(`/api/agentic/onboarding/${encodeURIComponent(assetId)}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ tenantId, ...command }) })
      const data = await response.json()
      if (!response.ok) throw Error(data.error)
      setRecord(data.record); setMessage('Saved.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to save.') }
    finally { setBusy(false) }
  }
  return <main className="mx-auto max-w-4xl space-y-6 p-8">
    <h1 className="text-3xl font-semibold">{assetId} · Issuer onboarding</h1>
    <p>Private to your organization and Mintware operators. Review records do not move funds or publish an asset.</p>
    <p role="status">{message}</p>
    {!record ? <form className="space-y-3" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void send({ action: 'start', token: { chainId: Number(f.get('chain')), address: f.get('address'), decimals: Number(f.get('decimals')) } }) }}>
      <label className="block">Chain ID <input name="chain" type="number" min="1" required className="border p-2" /></label>
      <label className="block">Token address <input name="address" required pattern="0x[0-9a-fA-F]{40}" className="border p-2" /></label>
      <label className="block">Decimals <input name="decimals" type="number" min="0" max="255" required className="border p-2" /></label>
      <button disabled={busy} className="rounded border p-2">Start onboarding</button>
    </form> : <>
      <p>Status: {record.status} · Revision {record.revision}</p>
      <button disabled={busy} onClick={() => void send({ action: 'read' })} className="rounded border p-2">Reload</button>
      <form className="space-y-3" onSubmit={async e => {
        e.preventDefault(); const f = new FormData(e.currentTarget); const file = f.get('document') as File
        if (!file?.size || file.size > 128000) { setMessage('Choose a text or PDF document up to 128 KB.'); return }
        const bytes = new Uint8Array(await file.arrayBuffer()); let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte)
        await send({ action: 'upload', revision: record.revision, name: file.name, format: file.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'text', purpose: f.get('purpose'), content: btoa(binary) })
      }}>
        <label className="block">Document type <select name="purpose" className="border p-2"><option value="dossier">Dossier evidence</option><option value="nav">NAV report</option><option value="issuer_pack">Signed issuer pack</option></select></label>
        <input type="file" name="document" accept=".txt,.pdf" required aria-label="Private document" />
        <button disabled={busy} className="rounded border p-2">Upload document</button>
        <p className="text-sm">Text or PDF, up to 128 KB; 20 documents per asset. Each dossier upload creates a new draft from that document and resets its questions. NAV reports and issuer packs await operator review.</p>
      </form>
      <ul>{record.documents.map(d => <li key={d.id}><a className="underline" href={`/api/agentic/onboarding/${encodeURIComponent(assetId)}?tenantId=${tenantId}&document=${d.id}`}>{d.name}</a> · {d.purpose}</li>)}</ul>
      {record.dossier && <section className="space-y-3"><h2 className="text-xl font-semibold">Agent dossier · draft {record.dossier.version}</h2>
        <p>Document statements only. Token identity is unverified. Unknowns require evidence and operator review.</p>
        {Object.entries(record.dossier.dossier ?? {}).map(([field, value]) => <article key={field} className="rounded border p-4"><h3>{field} · {value.status}</h3><p>{value.value ?? 'Not established in this document.'}</p>{value.citations.map((c, i) => <blockquote key={i}>“{c.quote}” · page {c.page}</blockquote>)}</article>)}
      </section>}
      <section className="space-y-3"><h2 className="text-xl font-semibold">Questions</h2>{record.questions.map(q => <form key={`${record.revision}-${q.id}`} onSubmit={e => { e.preventDefault(); void send({ action: 'answer', revision: record.revision, question: q.id, value: new FormData(e.currentTarget).get('answer') }) }}>
        <label className="block">{q.text}<textarea name="answer" required maxLength={4000} defaultValue={q.answer ?? ''} className="block w-full rounded border p-2" /></label><button disabled={busy} className="rounded border p-2">Save answer</button>
      </form>)}</section>
      {record.review && <p>Operator: {record.review.decision} · {record.review.note}</p>}
      {admin && <form onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void send({ action: 'review', revision: record.revision, decision: f.get('decision'), note: f.get('note') }) }}>
        <h2 className="text-xl font-semibold">Operator review</h2><select name="decision" className="border p-2"><option value="return">Return for evidence</option><option value="approve">Approve intake review</option></select>
        <textarea aria-label="Review note" name="note" required maxLength={2000} className="block w-full border p-2" /><button disabled={busy} className="rounded border p-2">Record review</button>
      </form>}
      {admin && record.status === 'approved' && <OpeningPrepare tenantId={tenantId} assetId={assetId} record={record} />}
    </>}
  </main>
}
