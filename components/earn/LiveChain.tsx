'use client'
// What's trading on Robinhood Chain right now. Read-only: Mintware doesn't run these pools and you can't earn in
// them here yet. The table refreshes every minute and says when it last did.
import { useEffect, useRef, useState } from 'react'
import { SPARK_HOURS, type FeedRow } from '@/lib/earn/feedTypes'
import { pctFmt, Spark, usdFmt } from './charts'
import { TokenDot } from './ui'

type Feed = { at: number; rows: FeedRow[]; stale: boolean }
type Filter = 'all' | 'stock' | 'crypto'

export function useChainFeed(every = 60_000) {
  const [s, set] = useState<{ state: 'loading' | 'ok' | 'failed'; data: Feed | null }>({ state: 'loading', data: null })
  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const r = await fetch('/api/gateway/chain-feed'), j = await r.json().catch(() => null)
        if (live) set((p) => j?.success ? { state: 'ok', data: { at: j.at, rows: j.rows, stale: !!j.stale } } : { state: p.data ? 'ok' : 'failed', data: p.data })
      } catch { if (live) set((p) => ({ state: p.data ? 'ok' : 'failed', data: p.data })) }
      // Pause while the tab is hidden; catch up when it's back.
      if (live) timer = setTimeout(function tick() { if (document.hidden) timer = setTimeout(tick, 5_000); else void load() }, every)
    }
    void load()
    return () => { live = false; clearTimeout(timer) }
  }, [every])
  return s
}

function useAgo(at: number | undefined) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(t) }, [])
  if (!at) return ''
  const s = Math.max(0, Math.round((now - at) / 1000))
  return s < 10 ? 'just now' : s < 60 ? `${s} seconds ago` : `${Math.round(s / 60)} min ago`
}

function Logo({ r, size = 40 }: { r: FeedRow; size?: number }) {
  const [bad, setBad] = useState(false)
  if (!r.image || bad) return <TokenDot symbol={r.symbol} size={size} />
  // eslint-disable-next-line @next/next/no-img-element -- allowlisted CoinGecko/GeckoTerminal hosts, tiny icons
  return <img src={r.image} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} className="shrink-0 rounded-full bg-[#EEF2FD]" style={{ width: size, height: size }} />
}

/** A price that flashes briefly when it changes, so you can see the table is live. */
function Price({ v }: { v: number }) {
  const prev = useRef(v), [flash, setFlash] = useState<'' | 'up' | 'down'>('')
  useEffect(() => {
    if (v === prev.current) return
    setFlash(v > prev.current ? 'up' : 'down'); prev.current = v
    const t = setTimeout(() => setFlash(''), 1200)
    return () => clearTimeout(t)
  }, [v])
  return <b className="font-semibold tabular-nums rounded-[6px] px-1 -mx-1 transition-colors duration-700" style={flash ? { background: flash === 'up' ? '#E6ECFF' : '#FFE6DC' } : undefined}>{usdFmt(v)}</b>
}

const Change = ({ c }: { c: number | null }) => <span className="font-semibold tabular-nums" style={{ color: c == null ? 'var(--mw-ink-3)' : c < 0 ? '#C2410C' : '#1F3BE0' }}>{pctFmt(c)}</span>

export function LivePulse({ at, stale }: { at?: number; stale?: boolean }) {
  const ago = useAgo(at)
  return (
    <span className="inline-flex items-center gap-2 text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>
      <span className="relative w-2.5 h-2.5" aria-hidden="true"><i className="absolute inset-0 rounded-full" style={{ background: stale ? '#C3CDEA' : '#22C55E' }} />{!stale && <i className="absolute inset-0 rounded-full ew-ping" style={{ background: '#22C55E' }} />}</span>
      {stale ? `Can’t refresh right now. Last updated ${ago}` : `Live. Updated ${ago}`}
    </span>
  )
}

/** The full table for the market page. `compact` is the short version for the homepage. */
export function LiveChain({ compact = false }: { compact?: boolean }) {
  const f = useChainFeed()
  const [filter, setFilter] = useState<Filter>('all')
  const rows = (f.data?.rows ?? []).filter((r) => filter === 'all' || r.kind === filter).slice(0, compact ? 6 : 16)
  const fiveMin = (f.data?.rows ?? []).reduce((s, r) => s + r.trades5m, 0)
  return (
    <div>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <LivePulse at={f.data?.at} stale={f.data?.stale} />
        {f.state === 'ok' && fiveMin > 0 && <span className="text-[14px]" style={{ color: 'var(--mw-ink-3)' }}><b className="font-semibold tabular-nums" style={{ color: 'var(--mw-ink)' }}>{fiveMin.toLocaleString('en-US')}</b> trades in the last 5 minutes in these pools</span>}
      </div>
      {!compact && (
        <div className="ew-seg mt-4 max-w-[420px]" role="group" aria-label="Show">
          {([['all', 'All'], ['stock', 'Stock Tokens'], ['crypto', 'Crypto']] as [Filter, string][]).map(([k, t]) => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{t}</button>)}
        </div>
      )}
      {f.state === 'loading' ? (
        <div role="status" aria-label="Loading" className="ew-card px-6 py-3 mt-4">{Array.from({ length: compact ? 4 : 8 }, (_, i) => <div key={i} className="flex items-center gap-3.5 py-4"><span className="ew-shim w-10 h-10 !rounded-full shrink-0" /><span className="ew-shim h-4" style={{ width: `${[30, 22, 26][i % 3]}%` }} /><span className="ew-shim h-4 w-[14%] ml-auto" /></div>)}</div>
      ) : f.state === 'failed' ? (
        <p className="ew-card p-6 mt-4 text-[16px]">We can’t load what’s trading on Robinhood Chain right now. This doesn’t affect anything you have.</p>
      ) : (
        <div className="ew-card mt-4 px-6 max-sm:px-4">
          <div className="grid gap-x-5 py-3 text-[13px] font-medium max-md:hidden grid-cols-[minmax(0,1.6fr)_1fr_.8fr_128px_1fr]" style={{ color: 'var(--mw-ink-3)' }}><span>Token</span><span>Price</span><span>24 hours</span><span>Last 24 hours</span><span className="text-right">Trades today</span></div>
          {rows.map((r) => (
            <div key={r.id} className="grid items-center gap-x-5 py-3.5 grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1.6fr)_1fr_.8fr_128px_1fr]" style={{ borderTop: '1px solid #E0E6F6' }}>
              <span className="flex items-center gap-3 min-w-0">
                <Logo r={r} />
                <span className="min-w-0"><b className="font-semibold text-[16px] block truncate">{r.name}</b><small className="block text-[13.5px] truncate" style={{ color: 'var(--mw-ink-3)' }}>{r.symbol}{r.kind === 'stock' ? ', Stock Token' : ''}<span className="max-md:hidden"> · paired with {r.pairedWith} on {r.venue}</span></small></span>
              </span>
              <span className="max-md:text-right"><Price v={r.priceUsd} /><small className="md:hidden block"><Change c={r.change24} /></small></span>
              <span className="max-md:hidden"><Change c={r.change24} /></span>
              <span className="max-md:hidden"><Spark values={r.spark} hours={SPARK_HOURS} w={128} label={`${r.name} over the last 24 hours`} /></span>
              <span className="text-right max-md:hidden"><b className="font-semibold tabular-nums">{r.trades24.toLocaleString('en-US')}</b>{r.trades5m > 0 && <small className="block text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>{r.trades5m} in the last 5 min</small>}</span>
            </div>
          ))}
          {rows.length === 0 && <p className="py-6 text-[15px]" style={{ color: 'var(--mw-ink-3)' }}>Nothing to show in this group right now.</p>}
        </div>
      )}
      <p className="mt-3 text-[13.5px] leading-[1.5] max-w-[72ch]" style={{ color: 'var(--mw-ink-3)' }}>
        Busiest pools on Robinhood Chain, from GeckoTerminal. Pools with very little money in them, or with trading figures that look staged, are left out. Mintware doesn’t run these pools, and you can’t earn in them here yet. Stock Tokens aren’t offered to US persons.
      </p>
    </div>
  )
}
