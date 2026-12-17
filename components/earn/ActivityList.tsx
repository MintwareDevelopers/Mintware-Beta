'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { marketChain } from '@/lib/chains/marketChains'
import { pairSymbols, tokenName } from '@/lib/earn/labels'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { marketHref, useMarkets } from './useEarn'
import { EmptyPage, Skeleton, TokenDot } from './ui'
import { ActivityPreview } from './SignedOut'

type Ev = { hash: string; kind: 'in' | 'out'; pool: string; chainId: number; at: string }
export function ActivityList() {
  const { address } = useMintwareIdentity()
  const m = useMarkets()
  const [s, set] = useState<{ state: 'loading' | 'ok' | 'failed'; data: Ev[] }>({ state: 'loading', data: [] })
  const load = useCallback(() => {
    if (!address) { set({ state: 'ok', data: [] }); return }
    set({ state: 'loading', data: [] })
    fetch(`/api/gateway/activity?address=${address}`).then((r) => r.json()).then((d) => set(d?.success ? { state: 'ok', data: d.events } : { state: 'failed', data: [] })).catch(() => set({ state: 'failed', data: [] }))
  }, [address])
  useEffect(() => { load() }, [load])
  if (!address) return <ActivityPreview />
  return (
    <div>
      <h1 className="text-[clamp(34px,4.6vw,52px)] leading-[1.04]">Activity</h1>
      {s.state === 'loading' ? <Skeleton rows={3} /> : s.state === 'failed' ? (
        <div role="alert" className="ew-card p-7 mt-5 max-w-[640px]"><h2 className="text-[22px]">We can’t load your history right now</h2><p className="mt-1.5 text-[16px]" style={{ color: 'var(--mw-ink-2)' }}>It only affects this list. Your tokens haven’t moved.</p><button onClick={load} className="ew-btn mt-5">Try again</button></div>
      ) : s.data.length === 0 ? <EmptyPage title="Nothing here yet" body="Everything you do here shows up in plain words."><Link href="/app/markets" className="ew-btn-2">See the market</Link></EmptyPage> : (
        <div className="ew-card mt-5 px-6 max-sm:px-5">
          {s.data.map((e, i) => {
            const mk = m.data.find((x) => x.poolAddress.toLowerCase() === e.pool.toLowerCase()), [b] = pairSymbols(mk?.pairLabel), ex = marketChain(e.chainId)?.explorer
            return (
              <div key={e.hash} className="flex items-center gap-4 py-4 flex-wrap" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}>
                <TokenDot symbol={mk ? b : '?'} />
                <span className="flex-1 min-w-[200px]"><b className="font-semibold">{e.kind === 'in' ? 'You put money to work' : 'You took money out'}</b><small className="block text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>{mk ? <Link href={marketHref(e.pool, mk.pairLabel)} className="underline" style={{ color: 'inherit' }}>{tokenName(b)}</Link> : 'A market that has closed'}, {new Date(e.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small></span>
                {ex && <a href={`${ex}/tx/${e.hash}`} target="_blank" rel="noreferrer" className="text-[14px] underline" style={{ color: '#2746FF' }}>See it on the network</a>}
              </div>
            )
          })}
        </div>
      )}
      {s.data.length > 0 && <p className="mt-4 text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>This lists what you did through Mintware. The network itself is the full record.</p>}
    </div>
  )
}
