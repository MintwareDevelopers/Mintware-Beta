'use client'
// Small shared pieces for Mintware OS: relative times (formatted in the browser, so they're in the reader's time
// zone), day headings, tone dots and the empty and unavailable states.
import { useEffect, useState } from 'react'
import type { FeedItem } from '@/lib/agentic/os/model'

export function useNow(every = 30_000) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => { const tick = () => setNow(Date.now()); const first = setTimeout(tick, 0), t = setInterval(tick, every); return () => { clearTimeout(first); clearInterval(t) } }, [every])
  return now
}
export function ago(at: number | null, now: number | null) {
  if (at == null) return 'Never'
  if (now == null) return ''
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60); if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24); return `${d} days ago`
}
/** "Expires in 12 min" / "Expired", ticking every 30 seconds. */
export function Expires({ at }: { at: number }) {
  const now = useNow()
  if (now == null) return null
  const left = at - now
  if (left <= 0) return <span style={{ color: '#A43C17' }}>Expired</span>
  const m = Math.ceil(left / 60_000)
  return <span style={{ color: m <= 15 ? '#A43C17' : undefined }}>Expires in {m < 60 ? `${m} min` : `${Math.round(m / 60)} h`}</span>
}
export const Ago = ({ at }: { at: number | null }) => { const now = useNow(); return <span suppressHydrationWarning>{ago(at, now)}</span> }
export const Clock = ({ at }: { at: number }) => <span suppressHydrationWarning className="tabular-nums">{new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>
export function dayLabel(at: number, now: number) {
  const d = new Date(at), n = new Date(now), y = new Date(now - 86_400_000)
  if (d.toDateString() === n.toDateString()) return 'Today'
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
}

const TONE: Record<FeedItem['tone'], [string, string, string]> = {
  agent: ['#E6ECFF', '#1F3BE0', 'M4 10h3l2-5 4 10 2-5h1'],
  person: ['#E6ECFF', '#1F3BE0', 'M10 4a3 3 0 110 6 3 3 0 010-6zM5 17c0-3 2.2-4.5 5-4.5s5 1.5 5 4.5'],
  problem: ['#FFE6DC', '#A43C17', 'M10 5v6M10 14.5v.1'],
  cleared: ['#E6ECFF', '#1F3BE0', 'M5 10.5l3 3 7-7'],
  step: ['#F1F4FD', '#566089', 'M4 10h12M11 5l5 5-5 5'],
}
export function ToneDot({ tone, size = 34 }: { tone: FeedItem['tone']; size?: number }) {
  const [bg, fg, d] = TONE[tone]
  return <span className="rounded-full grid place-items-center shrink-0" style={{ width: size, height: size, background: bg, color: fg }} aria-hidden="true"><svg width={size * 0.5} height={size * 0.5} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg></span>
}

export const H1 = ({ children }: { children: React.ReactNode }) => <h1 className="text-[clamp(30px,3.6vw,42px)] leading-[1.06]">{children}</h1>
export const Lead = ({ children }: { children: React.ReactNode }) => <p className="mt-2 text-[16.5px] max-w-[64ch]" style={{ color: 'var(--mw-ink-3)' }}>{children}</p>
export const Unavailable = () => <div role="alert" className="ew-card p-7 mt-6 max-w-[640px]"><h2 className="text-[22px]">The journal can’t be read right now</h2><p className="mt-1.5 text-[16px]" style={{ color: 'var(--mw-ink-2)' }}>Nothing has changed in the markets. This only affects what you can see here. Reload in a moment.</p></div>
export const Pill = ({ children, warn }: { children: React.ReactNode; warn?: boolean }) => <span className="text-[12.5px] font-semibold rounded-[7px] px-2 py-0.5 whitespace-nowrap" style={warn ? { background: '#FFE6DC', color: '#A43C17' } : { background: '#E6ECFF', color: '#1F3BE0' }}>{children}</span>
