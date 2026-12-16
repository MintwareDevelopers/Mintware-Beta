'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
// Fixed public review scope; never import the server session reader into a client bundle.
const localScope = { tenantId: '00000000-0000-4000-8000-000000000001', assetId: 'martelinvest', version: 1 }
export function FactActions({ fingerprint }: { fingerprint: string }) {
  const router = useRouter()
  const [decided, setDecided] = useState(false)
  const [busy, setBusy] = useState(false), [reason, setReason] = useState(''), [message, setMessage] = useState('')
  async function decide(decision: 'approve' | 'reject') {
    setBusy(true); setMessage('')
    try {
      const response = await fetch(`/api/agentic/review/${localScope.assetId}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId: localScope.tenantId, version: localScope.version, operation: 'decide', decision: { fingerprint, decision, reason } }),
      })
      if (!response.ok) throw Error('Review refused or session ended. Reload the queue before retrying.')
      setDecided(true); setMessage('Decision recorded in scoped fact review.'); router.refresh()
    } catch (error) { setMessage((error as Error).message) }
    finally { setBusy(false) }
  }
  return <div className="mt-5 space-y-3">
    <label className="block text-sm">Review reason (required to reject)<input maxLength={280} className="mt-1 block w-full rounded-lg border border-[#E4E4F2] bg-white p-2" value={reason} onChange={e => setReason(e.target.value)} /></label>
    <div className="flex gap-3"><button disabled={busy || decided} onClick={() => void decide('approve')} className="rounded-lg bg-[#2746FF] px-4 py-2 text-white disabled:opacity-50">Approve fact</button><button disabled={busy || decided || !reason.trim()} onClick={() => void decide('reject')} className="rounded-lg border border-[#E7B8A7] bg-[#FFF0EB] px-4 py-2 text-[#9B4933] disabled:opacity-50">Reject fact</button></div>
    <p role="status" className="text-sm">{message}</p>
  </div>
}
