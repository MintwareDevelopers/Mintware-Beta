'use client'
import { use, useEffect, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { MwAuthGuard } from '@/components/web2/MwAuthGuard'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import type { reviewJourney } from '@/lib/agentic/journey/tasks'
type Review=Awaited<ReturnType<typeof reviewJourney>>
export default function JourneyPage({params}:{params:Promise<{taskId:string}>}) {
 const {taskId}=use(params);const {getAccessToken}=usePrivy();const {address}=useMintwareIdentity()
 const [tenantId,setTenant]=useState('');const [review,setReview]=useState<Review|null>(null)
 const [handoff,setHandoff]=useState<number|null>(null)
 useEffect(()=>{
  if(handoff===null||!review)return
  const timer=setTimeout(()=>setHandoff(null),Math.max(0,Date.parse(review.plan.expiresAt)-Date.now()))
  return ()=>clearTimeout(timer)
 },[handoff,review,address])
 const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');const [hash,setHash]=useState('')
 async function operate(operation:'read'|'approve'|'confirm',forWallet:number|null=null) {
  setBusy(true);setMessage('');setHandoff(null)
  try {
   const token=await getAccessToken();if(!token||!address)throw Error('Connect your investor wallet.')
   const response=await fetch(`/api/agentic/journey/${encodeURIComponent(taskId)}`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,'x-wallet-address':address},body:JSON.stringify({tenantId,operation,...(operation==='approve'&&review?{expectedRevision:review.task.revision,planDigest:review.task.plan_digest}:{}),...(operation==='confirm'?{hash}:{})})})
   const data=await response.json();if(!response.ok)throw Error(data.error)
   setReview(data);setHandoff(data.validation?.ok&&data.task.state==='result_ready'?forWallet:null)
   setMessage(forWallet!==null?(data.validation?.ok?'Re-check passed. Review the transaction in your wallet immediately.':'Signing blocked. Resolve the eligibility issue and create a fresh plan.'):operation==='approve'&&data.validation?.ok?'Preparation approved. Re-check before using your wallet.':'Journey loaded.')
  }catch(e){setMessage(e instanceof Error?e.message:'Request failed');setReview(null)}finally{setBusy(false)}
 }
 return <MwAuthGuard><main className="mx-auto max-w-4xl space-y-6 p-8">
  <header><p>Mintware · Testnet investor journey</p><h1 className="text-3xl font-semibold">Understand and prepare</h1><p>Amounts below are in token base units. Approval permits preparation; your wallet signs each transaction separately.</p></header>
  <form onSubmit={e=>{e.preventDefault();void operate('read')}} className="flex gap-4"><label>Organization ID<input className="block rounded border p-2" value={tenantId} disabled={busy} onChange={e=>{setTenant(e.target.value);setReview(null);setHandoff(null)}} required /></label><button disabled={busy} className="rounded border px-4">Load journey</button></form>
  <p role="status">{message}</p>
  {review&&<>
   {(review.monitoringNotices??review.plan.explanation.monitoringNotices??[]).map(s=><p role="alert" className="rounded border border-amber-400 bg-amber-50 p-4" key={s}>{s}</p>)}
   {!review.monitoringNotices?.some(s=>s.startsWith('Documents changed')) && <section><h2 className="text-xl">Asset explanation</h2>{review.plan.explanation.sections ? review.plan.explanation.sections.map((section, index) => <section key={index} className="my-4">
    <h3 className="text-lg font-medium">{section.heading}</h3>
    {section.items.map((item, i) => 'connector' in item ? <p key={i}>{item.connector}</p> : <div key={item.fact.factId} className="my-3 rounded border p-4" data-fact-id={item.fact.factId}>
     <p>{item.fact.text}</p>
     {item.fact.citations.length ? item.fact.citations.map((c, j) => <p key={j} className="mt-2 whitespace-pre-wrap text-sm">Source: {c.sourceId}{c.page ? `, page ${c.page}` : ''} — {c.quote}</p>) : <p className="mt-2 text-sm">Source: Not stated in the examined documents.</p>}
    </div>)}
   </section>) : review.plan.explanation.statements.map((s,i)=><div key={i} className="my-3 rounded border p-4">
    <p>{s.fieldIds.join(', ')} — {s.status}: {s.text}</p>
    {s.fallback && <p className="text-sm font-medium">Verbatim fallback</p>}
    {s.sources?.map(source => <p key={source.fieldId} className="mt-2 whitespace-pre-wrap text-sm">Source: {source.fieldId} ({source.status}) — {source.value ?? 'Not stated'}</p>)}
   </div>)}<ul>{review.plan.explanation.disclosures.map(s=><li key={s}>{s}</li>)}</ul></section>}
   <section><h2 className="text-xl">Eligibility</h2><pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(review.validation??review.plan.eligibility,null,2)}</pre><p>Chain {review.plan.chainId} · observed block {review.plan.block} · expires {review.plan.expiresAt}</p></section>
   <section><h2 className="text-xl">Quote and slippage floors</h2><pre className="overflow-auto">{JSON.stringify(review.plan.quote,null,2)}</pre></section>
   <section><h2 className="text-xl">Unsigned transactions</h2><p>Use your external wallet on the specified testnet. Re-check immediately before each wallet signature, including token approvals. Submit approvals before the market transaction. If the plan expires, request a new plan.</p>{review.plan.transactions.map((tx,i)=><div key={i} className="my-3 rounded border p-4"><h3>{i+1}. {tx.decode.function}</h3><button disabled={busy||review.task.state!=='result_ready'} onClick={()=>void operate('read',i)} className="rounded border px-4 py-2">Re-check before wallet handoff</button>{handoff===i&&review.validation?.ok&&review.plan.wallet.toLowerCase()===address?.toLowerCase()&&Date.now()<Date.parse(review.plan.expiresAt)&&<pre className="overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(tx,null,2)}</pre>}</div>)}</section>
   <button className="rounded border px-4 py-2 disabled:opacity-40" disabled={busy||review.task.state!=='awaiting_approval'||!review.validation?.ok} onClick={()=>void operate('approve')}>Approve preparation</button>
   <form onSubmit={e=>{e.preventDefault();void operate('confirm')}}><label>Deposit or withdrawal transaction hash<input className="block w-full rounded border p-2" value={hash} onChange={e=>setHash(e.target.value)} pattern="0x[0-9a-fA-F]{64}" required /></label><button disabled={busy||review.task.state!=='result_ready'} className="mt-2 rounded border px-4 py-2">Confirm settlement</button></form>
   {review.settlement&&<p role="status">{review.settlement.ok?`Confirmed ${review.settlement.event}: ${review.settlement.shares} shares, ${review.settlement.amount0} token0 and ${review.settlement.amount1} token1 (base units).${'partial' in review.settlement&&review.settlement.partial?' Partial withdrawal; some shares remain.':''}`:review.settlement.reason}</p>}
  </>}
 </main></MwAuthGuard>
}
