'use client'
import { use, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { MwAuthGuard } from '@/components/web2/MwAuthGuard'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { ownedDisclosures } from '@/lib/agentic/launch/disclosures'
import { openingSummary } from '@/lib/agentic/launch/openingSummary'
import type { reviewLaunch } from '@/lib/agentic/launch/review'
type Review = Awaited<ReturnType<typeof reviewLaunch>>
export default function LaunchPage({params}:{params:Promise<{taskId:string}>}) {
  const {taskId}=use(params);const {getAccessToken}=usePrivy();const {address}=useMintwareIdentity()
  const [tenantId,setTenant]=useState('');const [review,setReview]=useState<Review|null>(null)
  const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');const [confirmed,setConfirmed]=useState(false)
  async function operate(operation:'read'|'approve') {
    setBusy(true);setMessage('')
    try {
      const token=await getAccessToken();if(!token||!address)throw Error('Connect your reviewer wallet.')
      const response=await fetch(`/api/agentic/launch/${encodeURIComponent(taskId)}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,'x-wallet-address':address},body:JSON.stringify({tenantId,operation,...(operation==='approve'&&review?{expectedRevision:review.task.revision,planDigest:review.task.plan_digest}:{})})})
      const data=await response.json();if(!response.ok)throw Error(data.error)
      setReview(data);setConfirmed(false);setMessage(operation==='approve'?'Preparation approved. No deployment or signing authority granted.':'Package loaded; on-chain validation refreshed.')
    }catch(error){setMessage(error instanceof Error?error.message:'Request failed');setReview(null)}finally{setBusy(false)}
  }
  return <MwAuthGuard><main className="mx-auto max-w-4xl space-y-6 p-8">
    <header><p>Mintware · Launch review</p><h1 className="text-3xl font-semibold">Review launch package</h1><p>Approve this version for issuer preparation. Owner and guardian are supplied by a human at deployment.</p></header>
    <form onSubmit={e=>{e.preventDefault();void operate('read')}} className="flex gap-4"><label>Organization ID<input className="block rounded border p-2" value={tenantId} disabled={busy} onChange={e=>{setTenant(e.target.value);setReview(null);setConfirmed(false)}} required /></label><button disabled={busy} className="rounded border px-4">Load package</button></form>
    <p role="status">{message}</p>
    {review&&<><section className="rounded border p-4"><h2 className="text-xl">Validation: {review.validation.ok?'Passed':'Blocked'}</h2><ul>{review.validation.reasons.map(reason=><li key={reason}>{reason}</li>)}</ul><p>{'deploymentNote' in review.validation&&review.validation.deploymentNote}</p></section>
      <section><h2 className="text-xl">Rationale</h2><p className="whitespace-pre-wrap">{review.artifact.proposal.rationale}</p></section>
      {review.artifact.proposal.package.engineKind === 'owned_pool' && <section><h2 className="text-xl">Permissioned note disclosures</h2><ul>{ownedDisclosures.map(text=><li key={text}>{text}</li>)}</ul><p>Keeper: human-supplied at installation; no keeper address is selected by the model.</p><p>Exit mode: {review.artifact.proposal.package.exitMode}</p></section>}
      {review.artifact.proposal.package.engineKind === 'opening' && <section><h2 className="text-xl">Market opening</h2><ul>{openingSummary(review.artifact.proposal.package).map(text=><li key={text}>{text}</li>)}</ul><p>Issuer wallet recorded by the operator: {review.artifact.issuerWallet ?? 'none recorded'}. Validation only accepts that wallet as the team.</p></section>}
      <section><h2 className="text-xl">Package</h2><pre className="overflow-auto rounded bg-slate-100 p-4">{JSON.stringify(review.artifact.proposal.package,null,2)}</pre></section>
      <section><h2 className="text-xl">Installer environment</h2><pre className="overflow-auto rounded bg-slate-100 p-4">{JSON.stringify('env' in review.validation?review.validation.env:null,null,2)}</pre></section>
      <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />I reviewed this package, rationale, and validation results.</label>
      <button className="rounded bg-emerald-700 px-4 py-2 text-white disabled:opacity-40" disabled={busy||!confirmed||!review.validation.ok||review.task.state!=='awaiting_approval'} onClick={()=>void operate('approve')}>Approve preparation</button>
    </>}
  </main></MwAuthGuard>
}
