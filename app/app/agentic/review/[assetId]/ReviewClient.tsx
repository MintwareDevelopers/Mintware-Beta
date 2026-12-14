'use client'
import { useEffect, useRef, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { MwAuthGuard } from '@/components/web2/MwAuthGuard'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import type { applyDecisions } from '@/lib/agentic/facts/review'
import type { Fact } from '@/lib/agentic/facts/schema'
type Queue = ReturnType<typeof applyDecisions> & { documentsStale?: boolean }
type Item = Queue['queue'][number]
const enums: Record<string, string[]> = {
  right: ['beneficial_ownership', 'debt_claim', 'fund_share', 'price_tracker', 'llc_membership', 'other'], role: ['issuer', 'custodian', 'attestor', 'administrator', 'transfer_agent'],
  basis: ['domiciled_in', 'regulated_in', 'governing_law', 'incorporated_in'], priceAppliesTo: ['valuation', 'purchase', 'redemption'],
  who: ['residents_of', 'anyone', 'verified_customers', 'accredited_investors', 'qualified_purchasers', 'non_us_persons', 'institutions'], via: ['issuer', 'secondary_market', 'none'],
  kind: ['nav', 'oracle', 'market', 'accrual', 'fixed_offering', 'manager_valuation'], bound: ['min', 'max'], power: ['freeze', 'seize', 'refuse_redemption', 'mint_for_fees', 'pause', 'allowlist', 'refuse_transfer'],
  feeAction: ['redeem', 'subscribe', 'transfer', 'acquisition', 'asset_management', 'disposition'],
  action: ['redeem', 'subscribe', 'transfer'], holderAction: ['hold', 'buy_from_issuer', 'subscribe', 'redeem_with_issuer', 'transact_with_issuer', 'invest'],
}
const defaults: Record<string, Record<string, unknown>> = {
  token_standard: { standard: '', subject: '' },
  holder_right: { right: 'other', underlying: '' }, eligible_holders: { who: 'anyone', only: false, action: 'hold' }, redemption_route: { via: 'issuer', who: null, payoutAsset: null, deliveryLocation: '', only: false },
  party: { role: 'issuer', name: '', domicile: '' }, issuer_powers: { power: 'freeze', present: true }, price_source: { kind: 'nav', publisher: null, frequency: null, appliesTo: 'valuation', markup: '' }, jurisdiction: { place: '', basis: 'domiciled_in', subject: '', role: 'issuer' },
}
const button = 'rounded border px-3 py-2 disabled:opacity-40'
type LocalDefaults = { tenantId: string; version: number }
export default function ReviewClient({ assetId, local }: { assetId: string; local: LocalDefaults | null }) {
  return local ? <ReviewForm assetId={assetId} local={local}/> : <AuthenticatedReview assetId={assetId}/>
}
function AuthenticatedReview({ assetId }: { assetId: string }) {
  const { getAccessToken } = usePrivy(), { address } = useMintwareIdentity()
  async function credentials(): Promise<Record<string, string>> {
    const token = await getAccessToken()
    if (!token || !address) throw Error('Connect an authenticated reviewer wallet.')
    return { Authorization: `Bearer ${token}`, 'x-wallet-address': address }
  }
  return <MwAuthGuard><ReviewForm assetId={assetId} credentials={credentials}/></MwAuthGuard>
}
function ReviewForm({ assetId, local, credentials }: { assetId: string; local?: LocalDefaults; credentials?: () => Promise<Record<string, string>> }) {
  const [tenantId, setTenant] = useState(local?.tenantId ?? ''), [version, setVersion] = useState(local?.version ?? 1), [data, setData] = useState<Queue | null>(null)
  useEffect(() => { if (local) void request() }, []) // Local scope is fixed by the server on mount.
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [active, setActive] = useState(0)
  const [draft, setDraft] = useState<Fact | null>(null), [reason, setReason] = useState(''), [choice, setChoice] = useState<{
    run: 'A' | 'B'
    index: number
  } | undefined>()
  const cards = useRef<(HTMLElement | null)[]>([])
  async function request(decision?: object) {
    setBusy(true)
    setMessage('')
    try {
      const authHeaders = credentials ? await credentials() : {}
      const response = await fetch(`/api/agentic/review/${encodeURIComponent(assetId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders }, body: JSON.stringify({ tenantId, version, operation: decision ? 'decide' : 'queue', ...(decision ? { decision } : {}) }) })
      const result = await response.json()
      if (!response.ok)
        throw Error(result.error)
      setData(result)
      setDraft(null)
      setReason('')
      setChoice(undefined)
      setMessage(decision ? 'Decision recorded.' : 'Queue loaded.')
    }
    catch (e) {
      setMessage((e as Error).message)
    }
    finally {
      setBusy(false)
    }
  }
  const selected = (item: Item) => choice ? (choice.run === 'A' ? item.runA : item.runB)[choice.index] : [...item.runA, ...item.runB].length === 1 ? [...item.runA, ...item.runB][0] : undefined
  function edit(item: Item) {
    const original = selected(item)?.fact
    if (original)
      setDraft(structuredClone(original))
    else if (item.missing)
      setDraft({ factId: 'reviewer-add', type: item.missing.type, field: item.field, status: 'stated', value: defaults[item.missing.type], citations: [] } as unknown as Fact)
  }
  const send = (item: Item, decision: string, value?: Fact) => void request({ fingerprint: item.fingerprint, decision, reason, ...(choice ? { choice } : {}), ...(value ? { value } : {}) })
  function valueEditor(value: Record<string, unknown>, update: (v: Record<string, unknown>) => void, type: string) {
    const extra = type === 'eligible_holders' && value.who === 'residents_of' ? { region: '' } : type === 'price_source' ? { appliesTo: 'valuation', markup: '' } : type === 'jurisdiction' ? { basis: 'domiciled_in', subject: '', role: 'issuer' } : type === 'redemption_route' ? { payoutAsset: value.payout ?? null, deliveryLocation: '' } : {}
    return Object.entries({ ...extra, ...value, condition: value.condition ?? '', prospective: value.prospective ?? false }).map(([key, v]) => {
      const options = enums[key === 'action' && type === 'eligible_holders' ? 'holderAction' : key === 'action' && type === 'fee' ? 'feeAction' : key === 'appliesTo' && type === 'price_source' ? 'priceAppliesTo' : key]
      return <label key={key} className="block text-sm">{key.replaceAll('_', ' ')}{typeof v === 'boolean' ? <input className="ml-3" type="checkbox" checked={v} onChange={e => update({ ...value, [key]: e.target.checked })}/> : options ? <select className="m-2 border p-2" value={String(v ?? '')} onChange={e => update({ ...value, [key]: e.target.value || null })}>
          <option value="">Not stated</option>{options.map(o => <option key={o}>{o}</option>)}</select> : <input className="my-1 block w-full rounded border p-2" value={Array.isArray(v) ? v.join('; ') : String(v ?? '')} onChange={e => { const next = { ...value }; if (!e.target.value && ['condition', 'deliveryLocation', 'markup', 'region', 'domicile', 'rate', 'amount', 'unit', 'within', 'schedule'].includes(key))
        delete next[key]
      else
        next[key] = typeof v === 'number' ? Number(e.target.value) : Array.isArray(v) ? e.target.value.split(';').map(s => s.trim()) : e.target.value || null; update(next); }}/>}</label>
    })
  }
  return <>
          {local && <p role="note" className="sticky top-0 z-50 bg-amber-100 p-3 text-center font-semibold">Local review mode — testnet experiment, decisions stored only on this machine.</p>}
          <main className="mx-auto max-w-5xl space-y-5 p-8" onKeyDown={e => {
      if ((e.target as HTMLElement).matches('input,textarea,select,button') || busy)
        return
      const item = data?.queue[active]
      if (!item)
        return
      if (e.key === 'j' || e.key === 'k') {
        e.preventDefault()
        const n = Math.max(0, Math.min(data!.queue.length - 1, active + (e.key === 'j' ? 1 : -1)))
        setActive(n)
        setChoice(undefined)
        setDraft(null)
        cards.current[n]?.focus()
      }
      if (e.key === 'e')
        edit(item)
      if (e.key === 'a' && !item.superseded && selected(item) && !selected(item)?.blocked)
        send(item, choice ? 'pick' : 'approve')
      if (e.key === 'r' && reason.trim() && selected(item) && !selected(item)?.blocked)
        send(item, 'reject')
    }}>
  <header>
          <p className="rounded bg-amber-50 p-3">Testnet / sample data · Experimental, pre-audit software</p>
          {local && <p>Document review only. Token identity is unverified; the local chain address is a schema placeholder, not MIFT1. This draft cannot be launched.</p>}
          <h1 className="mt-5 text-3xl font-semibold">Review facts · {assetId}</h1>
          <p>Check each sentence against its source. Shortcuts: a approve, e edit, r reject (reason required), j/k move.</p>
          </header>
  <form className="flex flex-wrap gap-3" onSubmit={e => { e.preventDefault(); void request(); }}>
          <label>Organization ID<input required className="block border p-2" value={tenantId} onChange={e => { setTenant(e.target.value); setData(null); }}/>
          </label>
          <label>Version<input type="number" min={1} className="block w-24 border p-2" value={version} onChange={e => { setVersion(Number(e.target.value)); setData(null); }}/>
          </label>
          <button disabled={busy} className={button}>Load queue</button>
          </form>
  <p role="status">{message}</p>
  {data && <>
          <p className="sticky top-0 bg-white p-3 font-medium">{data.progress.decided} of {data.progress.total} decided · Mandatory: {data.coverage.shown} shown + {data.coverage.confirmedAbsent} confirmed absent / {data.coverage.total}</p>
   {data.identityBlocked && <p role="alert">Token identity is blocked. No fact decisions can be recorded for this asset.</p>}
   {!!data.flags.length && <p role="alert">{data.flags.length} previous decisions need re-review and were not applied.</p>}
   {data.documentsStale && <p role="alert">Documents changed. Prior decisions need re-review; publish a new source version before deciding.</p>}
   {data.queue.map((item, i) => <section tabIndex={0} ref={el => { cards.current[i] = el; }} onFocus={() => { if (active !== i) {
        setActive(i)
        setDraft(null)
        setChoice(undefined)
        setReason('')
      } }} key={item.fingerprint} className={`space-y-3 rounded border p-5 ${active === i ? 'border-emerald-700' : 'border-slate-200'}`}>
    <h2 className="text-xl font-medium">{item.field} {item.missing ? `· Missing ${item.missing.label}` : ''}</h2>
          <p>{item.explanation}</p>
    {item.superseded && <p>Superseded by an approved fact in this group. Reject that approval before choosing another version.</p>}
    {item.decision && <p className="text-sm">{item.decision.decision} · {item.decision.reviewer} · {item.decision.createdAt}</p>}
    {(['A', 'B'] as const).map(run => (run === 'A' ? item.runA : item.runB).map((v, index) => <div key={`${run}${index}`} className="space-y-2 border-l-2 pl-4">
          <strong>Run {run} · {v.sentence}</strong>{v.blocked && <p className="text-red-700">Cannot be approved: {v.blocked}</p>}{v.passages.map((c, n) => <figure key={n}>
          <blockquote className="whitespace-pre-wrap">{c.span && c.scope ? <>{c.text.slice(0, c.span.start - c.scope.start)}<mark>{c.text.slice(c.span.start - c.scope.start, c.span.end - c.scope.start)}</mark>{c.text.slice(c.span.end - c.scope.start)}</> : c.quote}</blockquote>
          <figcaption className="text-sm text-slate-500">{c.sourceId} · Page {c.page ?? 'all'} · Full scope sentence</figcaption>
          </figure>)}{item.runA.length + item.runB.length > 1 && <button className={button} disabled={busy || !!data?.identityBlocked || !!v.blocked} onClick={() => { setChoice({ run, index }); setDraft(null); }}>Choose run {run}, version {index + 1}</button>}</div>))}
    {active === i && <>
          <label className="block">Reason (required for edit, reject, add or absent)<input maxLength={280} className="block w-full border p-2" value={reason} onChange={e => setReason(e.target.value)}/>
          </label>
     {draft && <div className="space-y-3 rounded bg-slate-50 p-4">
          <h3>Edit fact · {draft.type}</h3>{(draft.status === 'conflicting' ? draft.sides : [draft]).map((side, n) => <div key={n}>{side.value && valueEditor(side.value, v => setDraft(draft.status === 'conflicting' ? { ...draft, sides: draft.sides.map((s, j) => j === n ? { ...s, value: v } : s) } as Fact : { ...draft, value: v } as Fact), draft.type)}
      {item.missing && <select aria-label="Saved source passage" className="w-full border p-2" defaultValue="" onChange={e => { const [s, p] = e.target.value.split(':').map(Number); const source = data.sources[s], part = source.passages[p]; setDraft({ ...draft, citations: [{ sourceId: source.sourceId, page: part.page, quote: part.text.slice(0, 2000) }] } as Fact); }}>
          <option value="" disabled>Select a saved source passage</option>{data.sources.flatMap((s, si) => s.passages.map((p, pi) => <option disabled={!!s.trust} key={`${si}:${pi}`} value={`${si}:${pi}`}>{s.sourceId} · {p.text.slice(0, 100)}</option>))}</select>}
      {side.citations.map((c, j) => <label key={j}>Exact quote<textarea className="block min-h-24 w-full border p-2" maxLength={2000} value={c.quote} onChange={e => { const cs = side.citations.map((c, k) => k === j ? { sourceId: c.sourceId, page: c.page, quote: e.target.value } : c); const next = structuredClone(draft); delete next.scope; if (next.status === 'conflicting') {
              next.sides[n].citations = cs
              delete next.sides[n].scope
            }
            else
              next.citations = cs; setDraft(next); }}/>
          </label>)}</div>)}<button className={button} disabled={busy || item.superseded || !!data?.identityBlocked || !reason.trim()} onClick={() => send(item, item.missing ? 'add' : choice ? 'pick' : 'edit', draft)}>Save and approve</button>
          </div>}
     <div className="flex flex-wrap gap-2">{item.missing ? <>
          <button className={button} disabled={busy || data.identityBlocked} onClick={() => edit(item)}>Add fact</button>
          {item.decision?.decision === 'add' && <button className={button} disabled={busy || data.identityBlocked || !reason.trim()} onClick={() => send(item, 'reject')}>Reject added fact</button>}
          {!item.missing.supplemental && <button className={button} disabled={busy || !!data?.identityBlocked || !reason.trim()} onClick={() => send(item, 'confirm_absent')}>Confirm absent</button>}
          </> : <>
          <button className={button} disabled={busy || item.superseded || !!data?.identityBlocked || !selected(item) || !!selected(item)?.blocked} onClick={() => send(item, choice ? 'pick' : 'approve')}>{choice ? 'Pick selected version' : 'Approve'}</button>
          <button className={button} disabled={busy || item.superseded || !!data?.identityBlocked || !selected(item) || !!selected(item)?.blocked} onClick={() => edit(item)}>Edit</button>
          <button className={button} disabled={busy || !!data?.identityBlocked || !reason.trim() || !selected(item) || !!selected(item)?.blocked} onClick={() => send(item, 'reject')}>Reject</button>
          </>}</div>
    </>}
   </section>)}<details>
          <summary>Decision history and rule metrics</summary>
          <pre className="overflow-auto text-xs">{JSON.stringify({ history: data.history, metrics: data.metrics, flags: data.flags }, null, 2)}</pre>
          </details>
          </>}
 </main>
          </>
}
