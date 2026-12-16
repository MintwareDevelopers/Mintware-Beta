'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { usePrivy } from '@privy-io/react-auth'

const RESULT = {
  done: 'Done. The transaction was confirmed and checked on chain.',
  failed: 'The transaction was sent but failed on chain. Nothing was moved.',
  submitted: 'Sent, not confirmed yet. The next agent run will check it. Do not approve it again.',
}

/** Operator approval for testnet pools owned by a Privy server wallet. The server re-simulates, signs and sends. */
export function ApproveAction({ id, expiresAt }: { id: string; expiresAt: string }) {
  const router = useRouter()
  const { getAccessToken } = usePrivy()
  const [now, setNow] = useState<number | null>(null), [busy, setBusy] = useState(false), [sent, setSent] = useState(false), [message, setMessage] = useState('')
  const running = useRef(false)
  useEffect(() => { setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const seconds = now === null ? null : Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000))
  async function approve() {
    if (running.current || sent) return
    running.current = true; setBusy(true); setMessage('Testing it again, then signing with Privy…')
    try {
      const token = await getAccessToken()
      if (!token) throw Error('Sign in again first')
      const response = await fetch(`/api/agentic/console/actions/${id}/approve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' })
      const result = await response.json()
      if (!response.ok) throw Error(result.error ?? 'Approval failed')
      setSent(true); setMessage(`${RESULT[result.status as keyof typeof RESULT]} Transaction: ${result.txHash}`)
      router.refresh()
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Approval failed') }
    finally { running.current = false; setBusy(false) }
  }
  return <section className="space-y-3 rounded-xl border p-5">
    <p>Privy signs this for the pool’s wallet. You do not need your own wallet or test gas.</p>
    <p aria-live="off">{seconds === null ? '' : seconds ? `Expires in ${Math.floor(seconds / 60)} min ${seconds % 60} s` : 'This proposal has expired'}</p>
    <button className="rounded-lg bg-[#5B5BE6] px-4 py-3 text-white disabled:opacity-50" disabled={busy || sent || !seconds} onClick={approve}>
      {busy ? 'Working…' : sent ? 'Approved' : 'Approve and send'}
    </button>
    <p role="status" className="break-all">{message}</p>
  </section>
}
