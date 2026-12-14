'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
export function AcknowledgeAction({ id }: { id: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function acknowledge() {
    setBusy(true)
    try {
      const response = await fetch('/api/agentic/console/ack', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
      })
      if (!response.ok) throw Error('Acknowledgement refused. Reload before retrying.')
      setMessage('Acknowledged. The blocker remains open.'); router.refresh()
    } catch { setMessage('Acknowledgement refused. Reload before retrying.') }
    finally { setBusy(false) }
  }
  return <div className="mt-4"><button disabled={busy} onClick={() => void acknowledge()} className="rounded-lg border px-4 py-2 disabled:opacity-50">Acknowledge</button><p role="status">{message}</p></div>
}
