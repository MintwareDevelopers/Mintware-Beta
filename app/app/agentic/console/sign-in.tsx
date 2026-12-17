'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { usePrivy } from '@privy-io/react-auth'
import type { ConsoleDenial } from '@/lib/agentic/console/access'

const REASON = {
  signed_out: 'Your browser did not send a sign-in for this address. Sign out, then sign in again here.',
  unverified: 'The site could not verify your sign-in. Sign out, then sign in again here. If this message comes back, the problem is in the site setup, not your wallet.',
  not_operator: 'You are signed in, but none of the wallets linked to this login can open this page.',
} satisfies Record<Exclude<ConsoleDenial, 'off'>, string>

/** Shown instead of a bare 404 when the console is on but the request carries no operator session. The Privy
 * cookie is per-host, SameSite=Strict and expires with its token, so a signed-in operator can arrive without
 * one: renew it, then ask the server again once. Access is still decided only on the server. */
export function ConsoleSignIn({ denied }: { denied: Exclude<ConsoleDenial, 'off'> }) {
  const router = useRouter()
  const { ready, authenticated, user, login, logout, linkWallet, getAccessToken } = usePrivy()
  const triedFor = useRef<string | null>(null)
  const [checked, setChecked] = useState(false)
  const wallets = (user?.linkedAccounts ?? []).flatMap(a => (a.type === 'wallet' || a.type === 'smart_wallet') && a.address ? [a.address] : [])
  const identity = authenticated && user ? [user.id, ...wallets].join() : null

  useEffect(() => {
    if (!ready || !identity || triedFor.current === identity) return
    triedFor.current = identity
    setChecked(false)
    getAccessToken().catch(() => null).then(() => { router.refresh(); setTimeout(() => setChecked(true), 4000) })
  }, [ready, identity, getAccessToken, router])

  const button = 'rounded-lg bg-[#2746FF] px-4 py-3 text-white'
  return <main className="mx-auto max-w-xl space-y-5 p-8">
    <h1 className="text-3xl font-semibold">Team sign-in</h1>
    {!ready ? <p role="status">Checking your sign-in…</p>
      : !identity ? <>
        <p>This page is for the Mintware team. Sign in with your team wallet to continue.</p>
        <button className={button} onClick={() => login({ loginMethods: ['wallet', 'email'], walletChainType: 'ethereum-only' })}>Sign in</button>
      </>
      : !checked ? <p role="status">Checking your access…</p>
      : <>
        <p role="status">{REASON[denied]}</p>
        <div><p>Wallets linked to this login:</p>
          <ul className="break-all font-mono text-sm">{wallets.length ? wallets.map(w => <li key={w}>{w}</li>) : <li>None</li>}</ul></div>
        <div className="flex flex-wrap gap-3">
          {denied === 'not_operator' && <button className={button} onClick={() => linkWallet({ walletChainType: 'ethereum-only' })}>Link another wallet</button>}
          <button className="rounded-lg border px-4 py-3" onClick={() => { triedFor.current = null; void logout() }}>Sign out</button>
        </div>
      </>}
  </main>
}
