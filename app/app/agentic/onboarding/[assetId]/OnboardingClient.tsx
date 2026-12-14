'use client'
import { useState } from 'react'
import type { OnboardingPackage } from '@/lib/agentic/onboarding/types'
export function OnboardingClient({assetId}: {assetId: string}) {
  const [token,setToken] = useState(''), [reason,setReason] = useState(''), [error,setError] = useState(''), [busy,setBusy] = useState(false)
  const [data,setData] = useState<{package: OnboardingPackage; decisions: {action?: string; packageFingerprint?: string; reason?: string}[]} | null>(null)
  async function action(action: 'read' | 'approve' | 'return') {
    setBusy(true); setError('')
    try {
      const response = await fetch(`/api/agentic/onboarding/${encodeURIComponent(assetId)}`, {method:'POST', headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},
        body: JSON.stringify(action === 'read' ? {action} : {action, packageFingerprint:data!.package.packageFingerprint, ...(action === 'return' ? {reason} : {})})})
      const result = await response.json()
      if (!response.ok) throw Error(result.error)
      setData(result)
    } catch(e) {setError(String(e))} finally {setBusy(false)}
  }
  const p = data?.package
  const decided = data?.decisions.some(d => d.packageFingerprint === p?.packageFingerprint)
  return <main className="mx-auto max-w-4xl space-y-6 p-8">
    <h1 className="text-2xl font-semibold">Onboarding · {assetId}</h1>
    <p>Review the complete package and make one decision. This local fixture review grants no deployment authority.</p>
    <form onSubmit={e => {e.preventDefault(); void action('read')}} className="flex gap-3">
      <label>Local session token <input aria-label="Local session token" type="password" value={token} onChange={e=>setToken(e.target.value)} className="rounded border p-2"/></label>
      <button disabled={busy} className="rounded border px-4">Load package</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {p && <>
      <h2 className="text-xl">{p.template} · {p.status.replaceAll('_',' ')}</h2>
      <ul>{p.templateReasons.map((text,i)=><li key={i}>{text}</li>)}</ul>
      <h2>Settings</h2><pre className="overflow-auto rounded border p-4 text-sm">{JSON.stringify(p.launchPackage ?? 'Awaiting intake resolution',null,2)}</pre>
      <h2>Fork test</h2><p>{p.forkTest?.status ?? 'Not attempted'}: {p.forkTest?.reason ?? 'Intake is blocked.'}</p>
      <h2>Monitoring and operations approvals</h2><pre className="overflow-auto text-sm">{JSON.stringify(p.monitoring,null,2)}</pre>
      <h2>Issuer questions</h2>{p.questionNotice && <p>{p.questionNotice}</p>}<ul>{p.questions.map(q=><li key={q.id}>{q.text} <small>Question ID: {q.id}</small></li>)}</ul>
      <h2>Operations tasks</h2><ul>{p.operationsTasks.map(t=><li key={t.id}>{t.text}</li>)}</ul>
      <h2>Escalations</h2><ul>{p.escalations.map((e,i)=><li key={i}>{e.reason}</li>)}</ul>
      <h2>Routing log</h2>
      <details><summary>{p.routing.filter(r=>r.outcome==='auto').length} automatic steps</summary><ul>{p.routing.filter(r=>r.outcome==='auto').map((r,i)=><li key={i}>{r.step}: {r.reason}</li>)}</ul></details>
      <ul>{p.routing.filter(r=>r.outcome!=='auto').map((r,i)=><li key={i}>{r.step} · {r.outcome}: {r.reason}</li>)}</ul>
      <details><summary>Facts, issuer statements and package notes</summary><pre className="overflow-auto text-sm">{JSON.stringify(p.profile,null,2)}</pre></details>
      <p className="break-all text-sm">Package fingerprint: {p.packageFingerprint}</p>
      <button disabled={busy || decided || p.status!=='ready_for_signoff'} onClick={()=>void action('approve')} className="rounded bg-emerald-700 px-4 py-2 text-white">Approve package</button>
      <form onSubmit={e=>{e.preventDefault();void action('return')}} className="flex gap-3">
        <label>Return reason <textarea required value={reason} onChange={e=>setReason(e.target.value)} className="rounded border p-2"/></label>
        <button disabled={busy || decided || !reason.trim()} className="rounded border px-4">Return</button>
      </form>
      <h2>Decision history</h2><ul>{data.decisions.map((d,i)=><li key={i}>{d.action}: {d.reason ?? 'Package approved'} <small>{d.packageFingerprint}</small></li>)}</ul>
    </>}
  </main>
}
