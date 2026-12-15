'use client'
import { useEffect, useRef, useState } from 'react'
import { useWalletClient } from 'wagmi'
import { usePrivy } from '@privy-io/react-auth'
import { assertReview, type ReviewAction } from '@/lib/agentic/console/action-model'
import type { Address, Hex } from 'viem'

export function SignAction({ action }: { action: ReviewAction }) {
  const { data: wallet } = useWalletClient()
  const { getAccessToken } = usePrivy()
  const [now, setNow] = useState(Date.now()), [busy, setBusy] = useState(false), [message, setMessage] = useState('')
  const [hash, setHash] = useState<Hex>()
  const running = useRef(false)
  const p = action.transaction!
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  // Preserve a broadcast hash across a reload or failed journal response; never send twice to retry recording.
  useEffect(() => { const saved = localStorage.getItem(`mintware-action:${action.id}`); if (saved && /^0x[0-9a-fA-F]{64}$/.test(saved)) setHash(saved as Hex) }, [action.id])
  const seconds = Math.max(0, Math.ceil((Date.parse(p.expiresAt) - now) / 1000))
  async function post(operation: string, body: unknown) {
    const token = await getAccessToken()
    if (!token) throw Error('Sign in as an admin first')
    const response = await fetch(`/api/agentic/console/actions/${action.id}/${operation}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    })
    const result = await response.json()
    if (!response.ok) throw Error(result.error ?? 'Request failed')
    return result
  }
  async function sign() {
    if (running.current) return
    running.current = true; setBusy(true); setMessage('')
    try {
      let txHash = hash
      if (!txHash) {
        if (!wallet) throw Error('Connect the required wallet')
        const account = (await wallet.getAddresses())[0]
        const input = { account, chainId: await wallet.getChainId(), to: p.to, data: p.data, value: p.value }
        assertReview(action, input)
        setMessage('Re-reading chain state and simulating…')
        const result = await post('simulate', input)
        if (!result.ok) throw Error('Simulation failed. Refresh the preparation.')
        // Recheck provider identity after asynchronous simulation, immediately before opening its send prompt.
        assertReview(action, { ...input, account: (await wallet.getAddresses())[0], chainId: await wallet.getChainId() })
        setMessage(`Simulation succeeded at block ${result.block}. Confirm this action in your wallet.`)
        txHash = await wallet.sendTransaction({ account: p.from as Address, chain: wallet.chain, to: p.to as Address, data: p.data as Hex, value: BigInt(p.value) })
        setHash(txHash)
        localStorage.setItem(`mintware-action:${action.id}`, txHash)
      }
      await post('submitted', { txHash })
      setMessage('Hash recorded. The next agent run will verify the receipt. Reload to see its result.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Action failed') }
    finally { running.current = false; setBusy(false) }
  }
  return <section className="space-y-3 rounded-xl border p-5">
    <p aria-live="off">{seconds ? `Expires in ${seconds} seconds` : 'Preparation expired'}</p>
    <button className="rounded-lg bg-[#5B5BE6] px-4 py-3 text-white disabled:opacity-50" disabled={busy || (!hash && (!seconds || !wallet))} onClick={sign}>
      {busy ? 'Working…' : hash ? 'Record transaction hash again' : 'Re-simulate and sign in my wallet'}
    </button>
    {hash && <p className="break-all">Sent transaction: {hash}</p>}
    <p role="status">{message}</p>
  </section>
}
