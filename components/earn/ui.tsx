'use client'
// Shared pieces of the earning side: where your money is, problems, progress, empty pages, token icons.
import Link from 'next/link'
import type { ReactNode } from 'react'
import type { Problem } from '@/lib/earn/problem'
import { tokenName } from '@/lib/earn/labels'

const ICONS: Record<string, { bg: string; art: ReactNode }> = {
  Ether: { bg: '#627EEA', art: <><path d="M18 7l7 11.5-7 4-7-4z" fill="#fff" /><path d="M11 20.2l7 4 7-4L18 30z" fill="#fff" opacity=".7" /></> },
  Bitcoin: { bg: '#F7931A', art: <path d="M14.2 10.500v15M17 8.500v2m0 15v2m3.200-19v2m0 15v2M12 10.500h7.600a3.600 3.600 0 0 1 0 7.200h-5.400m5.800 0a3.900 3.900 0 0 1 0 7.800H12" fill="none" stroke="#fff" strokeWidth="2.300" strokeLinecap="round" strokeLinejoin="round" /> },
  USDC: { bg: '#2775CA', art: <text x="18" y="24.5" textAnchor="middle" fontSize="19" fontWeight="700" fill="#fff">$</text> },
  USDG: { bg: '#0F6B5C', art: <text x="18" y="24.5" textAnchor="middle" fontSize="19" fontWeight="700" fill="#fff">$</text> },
}
export function TokenDot({ symbol, size = 36 }: { symbol: string; size?: number }) {
  const i = ICONS[tokenName(symbol)]
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" aria-hidden="true" className="shrink-0 rounded-full">
      <circle cx="18" cy="18" r="18" fill={i?.bg ?? '#FF8F6B'} />
      {i?.art ?? <text x="18" y="24" textAnchor="middle" fontSize="16" fontWeight="700" fill="#3D1202">{symbol.slice(0, 1).toUpperCase()}</text>}
    </svg>
  )
}

export const Spinner = ({ size = 18 }: { size?: number }) => <span className="ew-spin" style={{ width: size, height: size }} aria-hidden="true" />
export const Tick = ({ size = 13 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 6.5 5 9l4.500-6" /></svg>

/** The first thing every progress or problem message says. `moving` = it is on its way. */
export function YourMoney({ children, note, moving, label = 'Your money' }: { children: ReactNode; note?: string; moving?: boolean; label?: string }) {
  return (
    <div className="ew-money" data-moving={moving || undefined}>
      <span className="ew-money-dot" aria-hidden="true" />
      <span><small>{label}</small><b>{children}</b>{note && <small>{note}</small>}</span>
    </div>
  )
}

export function ProblemBox({ p, children }: { p: Problem; children?: ReactNode }) {
  const calm = p.kind === 'declined' || p.kind === 'late'
  return (
    <div role="alert" className="ew-stack">
      <span className="w-[46px] h-[46px] rounded-[15px] grid place-items-center" style={calm ? { background: 'var(--mw-pale)', color: '#1F3BE0' } : { background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>
        <svg width="26" height="26" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M10 5v6M10 14.500v.1" /></svg>
      </span>
      <h2 className="text-[24px] leading-[1.15]">{p.title}</h2>
      <YourMoney note={p.note} moving={p.kind === 'late'}>{p.money}</YourMoney>
      <p className="text-[15px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{p.body}</p>
      {children}
    </div>
  )
}

export function Steps({ items, at }: { items: [string, string?][]; at: number }) {
  return (
    <ol className="list-none p-0 m-0">
      {items.map(([t, s], i) => (
        <li key={t} className="flex gap-3 items-center py-2" style={{ color: i === at ? 'var(--mw-ink)' : 'var(--mw-ink-3)', fontWeight: i === at ? 600 : 400 }}>
          <span className="w-[26px] h-[26px] rounded-full grid place-items-center shrink-0 text-[13px] font-semibold" style={i < at ? { background: 'var(--mw-pale)', color: 'var(--mw-btn)' } : i === at ? undefined : { boxShadow: 'inset 0 0 0 1.5px #C3CDEA' }}>{i < at ? <Tick /> : i === at ? <Spinner /> : i + 1}</span>
          <span>{t}{i === at && s && <small className="block font-normal text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>{s}</small>}</span>
        </li>
      ))}
    </ol>
  )
}

export function Lines({ rows }: { rows: [string, ReactNode, boolean?][] }) {
  return <dl className="m-0">{rows.map(([k, v, total]) => <div key={k} className="flex justify-between gap-4 py-2 text-[15px]" style={total ? { borderTop: '1px solid #E0E6F6', marginTop: 6, paddingTop: 14 } : undefined}><dt style={{ color: 'var(--mw-ink-3)' }}>{k}</dt><dd className="m-0 text-right font-semibold">{v}</dd></div>)}</dl>
}

/** An empty page shows the shape of what will be there, says what it is for, and offers one way on. */
export function EmptyPage({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <div className="ew-card p-7 mt-5 max-w-[640px] grid gap-4">
      <div aria-hidden="true">{[1, 0.6, 0.3].map((o, i) => <div key={o} className="flex items-center gap-3 py-[7px]" style={{ opacity: o }}><i className="w-[34px] h-[34px] rounded-full bg-[#E6EBF9]" /><i className="h-3 rounded-md bg-[#E6EBF9]" style={{ width: `${[46, 34, 40][i]}%` }} /><i className="h-3 rounded-md bg-[#E6EBF9] ml-auto w-[12%]" /></div>)}</div>
      <div><h2 className="text-[22px]">{title}</h2><p className="mt-1 text-[16px]" style={{ color: 'var(--mw-ink-3)' }}>{body}</p></div>
      {children && <div className="flex gap-2.5 flex-wrap">{children}</div>}
    </div>
  )
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div role="status" aria-label="Loading" className="ew-card px-6 py-3 mt-5">{Array.from({ length: rows }, (_, i) => <div key={i} className="flex items-center gap-3.5 py-4"><span className="ew-shim w-9 h-9 !rounded-full shrink-0" /><span className="ew-shim h-4" style={{ width: `${[38, 28, 34][i % 3]}%` }} /><span className="ew-shim h-4 w-[14%] ml-auto" /></div>)}</div>
}

/** The still line that starts moving: flat while nothing is earning, rising once something is. */
export function StillLine({ moving, light }: { moving?: boolean; light?: boolean }) {
  return (
    <svg viewBox="0 0 400 96" preserveAspectRatio="none" className="block w-full h-[96px]" aria-hidden="true">
      <path d="M0 70H400" stroke={light ? '#fff' : '#D5DEF6'} strokeOpacity={light ? 0.75 : 1} strokeWidth="2.5" strokeDasharray="2 8" strokeLinecap="round" fill="none" vectorEffect="non-scaling-stroke" />
      {moving && <path className="ew-grow" pathLength={1} d="M0 70C60 70 80 66 120 60S190 62 230 44 310 40 400 12" stroke={light ? '#fff' : '#2746FF'} strokeWidth="3.5" strokeLinecap="round" fill="none" />}
    </svg>
  )
}

export const TestTag = () => <span className="text-[12.5px] font-semibold rounded-[7px] px-2 py-0.5 whitespace-nowrap" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>Test money</span>
export const Back = ({ href, children }: { href: string; children: ReactNode }) => <Link href={href} className="text-[14px] underline underline-offset-2" style={{ color: 'var(--mw-btn)' }}>{children}</Link>
