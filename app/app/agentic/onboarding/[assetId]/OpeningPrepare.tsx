'use client'
import { useEffect, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import type { IssuerRecord } from '@/lib/agentic/issuer/model'
import { openingChecklist, openingReason, type OpeningStep } from '@/lib/agentic/issuer/openingChecklist'

/** Operators only, after intake approval: what's left before this issuer's opening, and "Prepare opening". */
export function OpeningPrepare({ tenantId, assetId, record }: { tenantId: string; assetId: string; record: IssuerRecord }) {
  const { getAccessToken } = usePrivy()
  const { address } = useMintwareIdentity()
  const [steps, setSteps] = useState<OpeningStep[] | null>(() => openingChecklist(record, null))
  const [reasons, setReasons] = useState<string[]>([])
  const [taskId, setTaskId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  async function post(body: object) {
    const token = await getAccessToken()
    const response = await fetch('/api/agentic/launch/prepare', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-wallet-address': address ?? '' },
      body: JSON.stringify({ tenantId, assetId, ...body }) })
    const data = await response.json()
    if (!response.ok) throw Error(data.error === 'invalid_terms' ? 'Some terms are in the wrong format.' : 'Not available with your access.')
    return data
  }
  async function call(body: object) {
    const data = await post(body)
    if (data.checklist) setSteps(data.checklist)
    return data
  }
  // Read the documents' real status once the operator's wallet is known.
  useEffect(() => {
    if (!address) return
    post({ operation: 'check' }).then(data => { if (data.checklist) setSteps(data.checklist) }, () => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, record.revision])

  const published = steps?.find(s => s.key === 'published')?.done
  if (!steps) return null
  return <section className="space-y-4 rounded border p-4">
    <h2 className="text-xl font-semibold">Market opening</h2>
    <ol className="space-y-2">{steps.map(s => <li key={s.key}>
      <p className="font-medium">{s.done ? '✓' : '○'} {s.title}</p><p className="text-sm">{s.detail}</p>
    </li>)}</ol>
    {taskId ? <p>Launch package saved. <a className="underline" href={`/app/agentic/launch/${taskId}`}>Open it for approval</a> and load it with organization ID {tenantId}.</p>
    : <form className="grid gap-3 sm:grid-cols-2" onSubmit={async e => {
      e.preventDefault(); setBusy(true); setMessage(''); setReasons([])
      const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
      try {
        const data = await call({ operation: 'prepare', issuerWallet: f.issuerWallet, note: f.note, terms: {
          name: f.name, symbol: f.symbol, slug: f.slug, teamTokens: f.teamTokens, priceUsdc: f.priceUsdc,
          minFillUsdc: f.minFillUsdc, walletCapUsdc: f.walletCapUsdc, windowDays: f.windowDays, lockDays: f.lockDays } })
        if (data.taskId) { setTaskId(data.taskId); setMessage('Saved for approval.') } else setReasons(data.reasons ?? [data.error])
      } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to prepare.') }
      finally { setBusy(false) }
    }}>
      <label className="sm:col-span-2">Issuer’s wallet (puts up the tokens; nobody else can)<input name="issuerWallet" required pattern="0x[0-9a-fA-F]{40}" className="block w-full rounded border p-2" /></label>
      <label>Market name<input name="name" required maxLength={80} className="block w-full rounded border p-2" /></label>
      <label>Symbol<input name="symbol" required pattern="[A-Za-z0-9]{2,11}" className="block w-full rounded border p-2" /></label>
      <label>Page address (lowercase, dashes)<input name="slug" required pattern="[a-z0-9-]{2,60}" className="block w-full rounded border p-2" /></label>
      <label>Tokens put up<input name="teamTokens" required inputMode="decimal" className="block w-full rounded border p-2" /></label>
      <label>Price per token, USDC<input name="priceUsdc" required inputMode="decimal" className="block w-full rounded border p-2" /></label>
      <label>Minimum to open, USDC<input name="minFillUsdc" required inputMode="decimal" className="block w-full rounded border p-2" /></label>
      <label>Per-wallet limit, USDC<input name="walletCapUsdc" required inputMode="decimal" className="block w-full rounded border p-2" /></label>
      <label>Days to pair (1–60)<input name="windowDays" type="number" min={1} max={60} required className="block w-full rounded border p-2" /></label>
      <label>Team lock, days (90 or more)<input name="lockDays" type="number" min={90} defaultValue={90} required className="block w-full rounded border p-2" /></label>
      <label className="sm:col-span-2">Where these terms come from<textarea name="note" required maxLength={2000} className="block w-full rounded border p-2" /></label>
      <div className="sm:col-span-2 space-y-1">
        <button disabled={busy || !published || !address} className="rounded border px-4 py-2 disabled:opacity-40">Prepare opening</button>
        {!published && <p className="text-sm">Available once the documents are published.</p>}
        <p className="text-sm">This checks the terms and saves a launch package for approval. It doesn’t sign or deploy anything.</p>
      </div>
    </form>}
    {message && <p role="status">{message}</p>}
    {reasons.length > 0 && <ul className="list-disc pl-5 text-sm">{reasons.map(r => <li key={r}>{openingReason(r)}</li>)}</ul>}
  </section>
}
