'use client'
// Charts for the earning side: small day lines for the live table, and the big blue price card you can point at.
// Every line is real data with its source named; nothing here is drawn from made-up numbers.
import { useCallback, useEffect, useRef, useState } from 'react'

type Pt = [number, number] // [x, value]

/** Turn points into an SVG path inside w×h, with a little room top and bottom. */
export function pathOf(pts: Pt[], w: number, h: number, pad = 6): { d: string; xy: [number, number][] } {
  if (pts.length < 2) return { d: '', xy: [] }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
  const xy = pts.map(([x, y]) => [((x - x0) / (x1 - x0 || 1)) * w, h - pad - ((y - y0) / (y1 - y0 || 1)) * (h - pad * 2)] as [number, number])
  return { d: 'M' + xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L'), xy }
}

/** A small line for one row. `hours` gives how long ago each value was, so uneven points sit at their real time. */
export function Spark({ values, hours, w = 120, h = 36, label }: { values: number[] | null; hours?: number[]; w?: number; h?: number; label?: string }) {
  if (!values || values.length < 2) return <span className="block text-[13px]" style={{ color: 'var(--mw-ink-3)', width: w }}>–</span>
  // Square-root time: the last hour gets room to show without hiding the rest of the day.
  const pts: Pt[] = values.map((v, i) => [hours ? -Math.sqrt(hours[i]) : i, v])
  const { d } = pathOf(pts, w, h, 4), up = values[values.length - 1] >= values[0]
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={label ?? (up ? 'Up over the day' : 'Down over the day')} className="block overflow-visible">
      <path d={d} fill="none" stroke={up ? '#2746FF' : '#E5603F'} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export const usdFmt = (n: number) => {
  if (n >= 1) return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (n <= 0) return '$0'
  const digits = Math.min(8, Math.max(2, 1 - Math.floor(Math.log10(n)) + 2))
  return `$${n.toFixed(digits)}`
}
export const pctFmt = (c: number | null) => c == null ? '–' : `${c < 0 ? '−' : c > 0 ? '+' : ''}${Math.abs(c).toFixed(Math.abs(c) < 10 ? 2 : 1)}%`

type Range = '1D' | '1W' | '1M'
type History = { points: [number, number][]; where: string }

/** Load real price history for one of our reference tokens. While a new range loads, the last line stays up. */
export function usePriceHistory(token: string | null, range: Range): { state: 'loading' | 'ok' | 'failed' | 'none'; data: History | null } {
  const key = token ? `${token}:${range}` : null
  const [got, setGot] = useState<{ key: string; state: 'ok' | 'failed' | 'none'; data: History | null } | null>(null)
  useEffect(() => {
    if (!key || !token) return
    let live = true, timer: ReturnType<typeof setTimeout> | undefined
    // One retry a few seconds after a failure: the price source sometimes turns away a burst of requests.
    const load = (retry: boolean) => fetch(`/api/gateway/price-history?token=${encodeURIComponent(token)}&range=${range}`).then(async (r) => {
      if (!live) return
      if (r.status === 404) return setGot({ key, state: 'none', data: null })
      const j = await r.json().catch(() => null)
      if (j?.success) return setGot({ key, state: 'ok', data: { points: j.points, where: j.where } })
      if (retry) { timer = setTimeout(() => void load(false), 4000 + Math.random() * 3000); return }
      setGot({ key, state: 'failed', data: null })
    }).catch(() => { if (!live) return; if (retry) timer = setTimeout(() => void load(false), 4000 + Math.random() * 3000); else setGot({ key, state: 'failed', data: null }) })
    void load(true)
    return () => { live = false; clearTimeout(timer) }
  }, [key, token, range])
  if (!key) return { state: 'none', data: null }
  if (got?.key === key) return got
  return { state: 'loading', data: got?.state === 'ok' ? got.data : null }
}

const when = (t: number, range: Range) => new Date(t * 1000).toLocaleString('en-US', range === '1M' ? { month: 'short', day: 'numeric' } : range === '1W' ? { weekday: 'short', hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' })

/**
 * The big blue card: a headline, then a real price line you can point at (or step through with the arrow keys).
 * `children` sits above the chart, for the figures the card is about.
 */
export function PriceCard({ token, name, children, note }: { token: string | null; name: string; children?: React.ReactNode; note?: string }) {
  const [range, setRange] = useState<Range>('1W')
  const h = usePriceHistory(token, range)
  const [at, setAt] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const W = 800, H = 190
  const pts = h.data?.points ?? []
  const { d, xy } = pathOf(pts, W, H, 22)
  const first = pts[0]?.[1], last = pts[pts.length - 1]?.[1]
  const move = useCallback((clientX: number) => {
    const b = box.current?.getBoundingClientRect()
    if (!b || !xy.length) return
    const x = ((clientX - b.left) / b.width) * W
    let best = 0
    for (let i = 1; i < xy.length; i++) if (Math.abs(xy[i][0] - x) < Math.abs(xy[best][0] - x)) best = i
    setAt(best)
  }, [xy])
  const shown = at != null && pts[at] ? pts[at] : null
  const change = first && last ? ((last - first) / first) * 100 : null
  return (
    <section className="ew-vivid p-6 pb-0" aria-label={`${name} price`}>
      <div className="flex justify-between gap-4 flex-wrap items-start">
        <div className="min-w-0">{children}</div>
        {token && <div className="flex gap-1 rounded-[12px] p-1" style={{ background: '#ffffff1f' }} role="group" aria-label="Time range">{(['1D', '1W', '1M'] as Range[]).map((r) => <button key={r} aria-pressed={range === r} onClick={() => { setRange(r); setAt(null) }} className="min-h-[34px] px-3 rounded-[9px] border-0 cursor-pointer text-[14px] font-semibold" style={range === r ? { background: '#fff', color: '#1F3BE0' } : { background: 'transparent', color: '#DFE8FF' }}>{r}</button>)}</div>}
      </div>
      {token && (
        <div className="mt-4">
          <p className="text-[14.5px] ew-dim">
            {shown ? <><b className="font-semibold text-white">{usdFmt(shown[1])}</b> {when(shown[0], range)}</> : h.state === 'ok' && last ? <><b className="font-semibold text-white">{name} {usdFmt(last)}</b> {change != null && <span>{pctFmt(change)} over {range === '1D' ? 'the day' : range === '1W' ? 'the week' : 'the month'}</span>}</> : h.state === 'failed' ? 'The real price can’t be loaded right now.' : 'Loading the real price…'}
          </p>
          <div ref={box} className="relative -mx-6 mt-2 outline-none touch-pan-y" tabIndex={h.state === 'ok' ? 0 : -1} aria-label={`${name} price chart. Use the arrow keys to read it.`}
            onPointerMove={(e) => move(e.clientX)} onPointerLeave={() => setAt(null)}
            onKeyDown={(e) => { if (!pts.length) return; if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setAt((a) => Math.max(0, Math.min(pts.length - 1, (a ?? pts.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1)))) } if (e.key === 'Escape') setAt(null) }}>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full h-[190px]" aria-hidden="true">
              <defs><linearGradient id={`pc-${token}`} x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".36" /><stop offset="1" stopColor="#fff" stopOpacity=".02" /></linearGradient></defs>
              {d ? <>
                <path d={`${d}L${W},${H}L0,${H}Z`} fill={`url(#pc-${token})`} />
                <path key={range} className="ew-grow" pathLength={1} d={d} fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </> : <path d={`M0 ${H - 40}H${W}`} stroke="#fff" strokeOpacity=".6" strokeWidth="2.5" strokeDasharray="2 8" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
            </svg>
            {shown && at != null && xy[at] && <>
              <i aria-hidden="true" className="absolute top-0 bottom-0 w-px" style={{ left: `${(xy[at][0] / W) * 100}%`, background: '#ffffff80' }} />
              <i aria-hidden="true" className="absolute w-3 h-3 rounded-full -translate-x-1/2 -translate-y-1/2" style={{ left: `${(xy[at][0] / W) * 100}%`, top: `${(xy[at][1] / H) * 100}%`, background: '#fff', boxShadow: '0 0 0 4px #ffffff40' }} />
            </>}
          </div>
        </div>
      )}
      {!token && <div className="-mx-6 mt-4"><svg viewBox={`0 0 ${W} 96`} preserveAspectRatio="none" className="block w-full h-[96px]" aria-hidden="true"><path d={`M0 70H${W}`} stroke="#fff" strokeOpacity=".75" strokeWidth="2.5" strokeDasharray="2 8" strokeLinecap="round" vectorEffect="non-scaling-stroke" /></svg></div>}
      {token && (note || h.data) && <p className="text-[12.5px] ew-dim pb-3 -mt-1">{note ?? ''}{h.data ? `${note ? ' ' : ''}Real price on ${h.data.where}, from GeckoTerminal.` : ''}</p>}
    </section>
  )
}
