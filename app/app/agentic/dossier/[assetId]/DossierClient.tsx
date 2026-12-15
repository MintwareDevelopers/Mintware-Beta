'use client'
import { use, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { MwAuthGuard } from '@/components/web2/MwAuthGuard'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import type { AssetVersion } from '@/lib/agentic/domain'
import { fieldNames } from '@/lib/agentic/dossier/schema'
function safeLink(value:string) { try { const url=new URL(value); return url.protocol==='https:' && url.hostname!=='evidence.invalid' ? url.href : null } catch { return null } }
export default function DossierPage({ params }: { params:Promise<{ assetId:string }> }) {
  const { assetId }=use(params)
  const { getAccessToken }=usePrivy(); const { address }=useMintwareIdentity()
  const [tenantId,setTenant]=useState(''); const [version,setVersion]=useState(1)
  const [asset,setAsset]=useState<AssetVersion|null>(null); const [message,setMessage]=useState(''); const [busy,setBusy]=useState(false)
  const [factDiagnostics, setFactDiagnostics] = useState<unknown>(null)
  const [confirmed,setConfirmed]=useState(false)
  async function operate(operation:'read'|'review'|'publish') {
    setBusy(true); setMessage('')
    try {
      const token=await getAccessToken(); if(!token || !address)throw Error('Connect an authenticated reviewer wallet.')
      const response=await fetch(`/api/agentic/dossier/${encodeURIComponent(assetId)}`,{ method:'POST',headers:{ 'Content-Type':'application/json',Authorization:`Bearer ${token}`,'x-wallet-address':address },
        body:JSON.stringify({ tenantId,version,operation }) })
      const data=await response.json(); if(!response.ok)throw Error(data.error)
      setAsset(data.asset);setFactDiagnostics(data.factDiagnostics);setConfirmed(false);setMessage(operation==='read'?'Dossier loaded.':operation==='review'?'Review recorded.':'Dossier published.')
    } catch(error) { setMessage(error instanceof Error?error.message:'Operation failed.') }
    finally { setBusy(false) }
  }
  return <MwAuthGuard><main className="mx-auto max-w-4xl space-y-6 p-8">
    <header><p className="text-sm text-slate-500">Mintware · Asset review</p><h1 className="text-3xl font-semibold">{assetId}</h1><p>Review the cited facts, unresolved questions, and source dates before publication.</p></header>
    <form onSubmit={e=>{e.preventDefault();void operate('read')}} className="flex flex-wrap items-end gap-4">
      <label>Organization ID<input aria-label="Organization ID" className="block rounded border p-2" value={tenantId} onChange={e=>{setTenant(e.target.value);setAsset(null)}} required /></label>
      <label>Version<input aria-label="Version" className="block w-24 rounded border p-2" type="number" min={1} value={version} onChange={e=>{setVersion(Number(e.target.value));setAsset(null)}} /></label>
      <button className="rounded bg-slate-900 px-4 py-2 text-white" disabled={busy}>Load dossier</button>
    </form>
    <p role="status">{message}</p>
    {asset && <>
      <div className="rounded border p-4"><strong>{asset.status.toUpperCase()}</strong> · Version {asset.version} · Chain {asset.token.chainId}<p className="break-all font-mono text-sm">{asset.token.address}</p><p>Decimals: {asset.token.decimals} · Instrument: {asset.instrument}</p></div>
      {asset.dossier ? fieldNames.map(name=>{const field=asset.dossier![name]; return <section key={name} className={`rounded border p-5 ${field.status==='unknown'?'border-amber-300 bg-amber-50':field.status==='conflicting'?'border-red-300 bg-red-50':'border-slate-200'}`}>
        <h2 className="text-lg font-semibold">{name} <span className="ml-2 text-xs uppercase">{field.status}</span></h2><p>{field.value ?? 'Not established in the examined sources.'}</p>
        <p className="mt-1 text-sm text-slate-500">{field.reason.replaceAll('_',' ')}</p>
        {field.citations.map((citation,i)=>{const evidence=asset.evidence.find(e=>e.sourceId===citation.sourceId);const link=evidence?safeLink(evidence.locator):null;return <figure className="mt-4 border-l-2 border-slate-300 pl-4" key={i}>
          <blockquote className="whitespace-pre-wrap">“{citation.quote}”</blockquote><figcaption className="mt-1 text-sm text-slate-500">{link?<a className="underline" href={link} target="_blank" rel="noreferrer">{citation.sourceId}</a>:citation.sourceId}{citation.page!==null?` · Page/section ${citation.page}`:''}
          {evidence && <p>Observed {evidence.observedAt} · Expires {evidence.expiresAt}</p>}</figcaption></figure>})}
      </section>}) : <p>This version has no extracted dossier. Create a dossier version before reviewing here.</p>}
      {asset.typedFacts && <section className="rounded border p-5">
        <h2 className="text-lg font-semibold">Typed facts for investor explanations</h2>
        <a className="underline" href={`/app/agentic/review/${encodeURIComponent(assetId)}`}>Open fact review queue</a>
        <p>Review each typed value against its quotations. Listed enum confirmations override missing wording cues only; they never override missing literals or invalid quotations.</p>
        <p>Explicit enum confirmations: {asset.typedFacts.confirmedEnumFactIds?.join(', ') || 'None'}</p>
        <details className="mt-3"><summary>Verification and two-run review reasons</summary>
          <p>Facts needing review are withheld from investor explanations. Disagreements retain both versions below.</p>
          <pre className="overflow-auto whitespace-pre-wrap text-sm">{JSON.stringify(factDiagnostics, null, 2)}</pre>
        </details>
        {asset.typedFacts.facts.map(fact => <details key={fact.factId} className="mt-3">
          <summary>{fact.factId} · {fact.field} · {fact.status}</summary>
          <pre className="overflow-auto whitespace-pre-wrap text-sm">{JSON.stringify(fact, null, 2)}</pre>
        </details>)}
      </section>}
      <footer className="space-y-3 border-t pt-5"><label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />I reviewed this version, its source evidence, and all unknowns and conflicts.</label>
        <div className="flex gap-3"><button className="rounded border px-4 py-2 disabled:opacity-40" disabled={busy||!confirmed||!asset.dossier||asset.status!=='draft'||asset.instrument==='unknown'} onClick={()=>void operate('review')}>Review version</button>
        <button className="rounded bg-emerald-700 px-4 py-2 text-white disabled:opacity-40" disabled={busy||!confirmed||!asset.dossier||asset.status!=='reviewed'} onClick={()=>void operate('publish')}>Publish version</button></div>
        <p className="text-sm text-slate-500">A reviewer other than the author must review. The same reviewer must publish. Publication does not admit a market.</p></footer>
    </>}
  </main></MwAuthGuard>
}
