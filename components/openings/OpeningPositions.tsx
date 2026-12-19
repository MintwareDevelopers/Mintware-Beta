'use client'
// Portfolio: the openings this wallet is part of, each with what happens next. Read from the opening's contract
// (through /api/openings), worked out by the same rules the agents use. Shows nothing for a wallet with none.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { OPENINGS, liveView } from '@/lib/openings/openings'
import type { OpeningLive } from '@/lib/openings/read'
import { openingNext, type NextStep } from '@/lib/platform/next'

type Row = { slug: string; name: string; example: boolean; next: NextStep }
const ACTION: Record<NonNullable<NextStep['action']>, string> = { claim: 'Claim your share', refund: 'Get your USDC back', close: 'Close it', take_out: 'Take out' }

export function OpeningPositions() {
  const { address } = useMintwareIdentity()
  // Keyed by wallet, so a switched or disconnected wallet never shows the last one's rows.
  const [read, setRead] = useState<{ wallet: string; rows: Row[]; unread: boolean } | null>(null)
  useEffect(() => {
    if (!address) return
    let on = true
    void Promise.all(OPENINGS.filter((o) => o.live).map(async (o): Promise<Row | null | 'failed'> => {
      try {
        const r = await fetch(`/api/openings/${o.slug}?account=${address}`)
        const body = (await r.json()) as OpeningLive | { ok: false }
        if (!r.ok || !body.ok) return 'failed'
        const next = openingNext(liveView(body, Math.floor(Date.now() / 1000)), body.account)
        return next ? { slug: o.slug, name: o.name, example: o.example, next } : null
      } catch { return 'failed' }
    })).then((all) => {
      if (on) setRead({ wallet: address, rows: all.filter((x): x is Row => !!x && x !== 'failed'), unread: all.includes('failed') })
    })
    return () => { on = false }
  }, [address])

  const { rows, unread } = read && read.wallet === address ? read : { rows: [], unread: false }
  if (!rows.length && !unread) return null
  return (
    <section className="mt-10">
      <h2 className="text-[26px]">Your openings</h2>
      <div className="ew-card mt-3 px-6 max-sm:px-5">
        {rows.map((r, i) => (
          <div key={r.slug} className="flex items-start gap-4 py-5 flex-wrap" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}>
            <span className="flex-1 min-w-[220px]">
              <b className="font-semibold text-[17px]">{r.name}{r.example ? <small className="ml-2 text-[13px] font-medium" style={{ color: 'var(--mw-ink-3)' }}>Example, test money</small> : null}</b>
              <span className="block mt-1 text-[15px] font-semibold">{r.next.headline}</span>
              <small className="block mt-0.5 text-[14.5px] leading-[1.5]" style={{ color: 'var(--mw-ink-2)' }}>{r.next.detail}</small>
            </span>
            <Link href={`/app/openings/${r.slug}`} className={r.next.action ? 'ew-btn' : 'ew-btn-2'}>{r.next.action ? ACTION[r.next.action] : 'View'}</Link>
          </div>
        ))}
        {unread && <p role="alert" className="py-4 text-[15px]">An opening can’t be read right now. Anything you paired is still in it and hasn’t moved.</p>}
      </div>
    </section>
  )
}
