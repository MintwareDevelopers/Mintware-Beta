'use client'
// The one public header: a floating bar whose menus say what each link does, search, and one way in. Collapses to
// a single menu button on narrow screens.
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { MintwareLogo } from '@/components/ui2/MintwareLogo'

export type V2NavActive = 'markets' | 'rwas' | 'issuers' | 'cards' | 'agents' | 'docs'
type Item = [href: string, title: string, what: string, icon: string]
const MENUS: { key: string; label: string; items: Item[] }[] = [
  { key: 'products', label: 'Products', items: [
    ['/app/markets', 'Earn', 'Put tokens to work and share trading fees', 'M4 14l4-5 4 3 5-7'],
    ['/app/swap', 'Swap', 'Change one token for another, with real money', 'M4 7h11l-3-3M16 13H5l3 3'],
    ['/app/portfolio', 'Portfolio', 'What’s working and what’s sitting still', 'M3 6h14v10H3zM3 9h14'],
    ['/app/rwas', 'Real-world assets', 'Property and other assets with a market', 'M4 17V8l6-4 6 4v9zM8 17v-5h4v5'],
  ] },
  { key: 'issuers', label: 'For issuers', items: [
    ['/issuers', 'Bring an asset', 'Give your token somewhere to trade', 'M10 4v12M4 10h12'],
    ['/app/rwas#wrapping', 'How RWA markets work', 'Wrapping, opening sales and the rules', 'M5 3h7l3 3v11H5zM8 9h4M8 12h4'],
  ] },
]
const PLAIN: [string, string][] = [['/#how', 'How it works'], ['/#safety', 'Safety'], ['/docs', 'Docs']]
export const openSearch = () => document.dispatchEvent(new Event('mw:search'))
const Glass = () => <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="M13.500 13.500L17 17" /></svg>

const Links = ({ items, close }: { items: Item[]; close: () => void }) => <>{items.map(([href, t, d, i]) => (
  <Link key={href} href={href} onClick={close} className="flex gap-3.5 items-center p-3 rounded-[15px] no-underline hover:bg-[#F1F4FD]" style={{ color: 'var(--mw-ink)' }}>
    <span className="w-11 h-11 rounded-[14px] grid place-items-center shrink-0" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={i} /></svg></span>
    <span><b className="font-semibold">{t}</b><small className="block text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>{d}</small></span>
  </Link>))}</>

export function V2Nav({ wide = false }: { active?: V2NavActive; wide?: boolean } = {}) {
  const path = usePathname() ?? ''
  const [open, setOpen] = useState<string | null>(null)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => { setOpen(null) }, [path])
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null) }
    const out = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null) }
    document.addEventListener('keydown', key); document.addEventListener('pointerdown', out)
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', out) }
  }, [open])
  const close = () => setOpen(null), menu = MENUS.find((m) => m.key === open)
  const item = 'min-h-[42px] px-3.5 rounded-[12px] inline-flex items-center gap-1.5 text-[15px] font-medium bg-transparent border-0 cursor-pointer no-underline hover:bg-[#F1F4FD]'
  return (
    <header ref={ref} className={`sticky top-2.5 z-50 mx-auto mt-3 w-[calc(100%-24px)] ${wide ? "max-w-[1640px]" : "max-w-[1240px]"}`}>
      <nav aria-label="Mintware" className="flex items-center gap-1 min-h-[62px] pl-4 pr-2.5 rounded-[18px]" style={{ background: 'rgba(255,255,255,.86)', backdropFilter: 'blur(18px) saturate(1.4)', WebkitBackdropFilter: 'blur(18px) saturate(1.4)', boxShadow: '0 14px 40px -22px rgba(26,47,176,.55),0 0 0 1px #E3E9F8', color: 'var(--mw-ink)' }}>
        <Link href="/" aria-label="Mintware home" className="mr-4 inline-flex min-h-[44px] items-center" style={{ color: 'inherit' }}><MintwareLogo /></Link>
        <div className="max-[1023px]:hidden flex items-center gap-0.5">
          {MENUS.map((m) => <button key={m.key} onClick={() => setOpen(open === m.key ? null : m.key)} aria-expanded={open === m.key} className={item}>{m.label}<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M2.500 4.500L6 8l3.500-3.500" /></svg></button>)}
          {PLAIN.map(([h, t]) => <Link key={h} href={h} className={item} style={{ color: 'inherit' }}>{t}</Link>)}
        </div>
        <span className="flex-1" />
        <button onClick={openSearch} className="flex items-center gap-2 min-h-[42px] px-3 rounded-[12px] border-0 cursor-pointer text-[15px]" style={{ background: '#EEF2FF', color: '#4A5580' }} aria-label="Search"><Glass /><span className="max-[1023px]:hidden">Search</span></button>
        <Link href="/app/start" className="ew-btn !min-h-[42px] !px-4 ml-1.5 whitespace-nowrap">Get started</Link>
        <button onClick={() => setOpen(open === 'all' ? null : 'all')} aria-expanded={open === 'all'} aria-label={open === 'all' ? 'Close menu' : 'Menu'} className="min-[1024px]:hidden w-11 h-11 grid place-items-center rounded-[12px] border-0 bg-transparent cursor-pointer" style={{ color: 'inherit' }}><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">{open === 'all' ? <path d="M5 5l10 10M15 5L5 15" /> : <path d="M3 7h14M3 13h14" />}</svg></button>
      </nav>
      {open && (
        <div className="ew-in absolute inset-x-0 top-[calc(100%+8px)] bg-white rounded-[22px] p-3.5 max-h-[calc(100dvh-110px)] overflow-auto" style={{ boxShadow: '0 40px 80px -30px rgba(26,47,176,.65),0 0 0 1px #E3E9F8' }}>
          {menu ? <div className="grid grid-cols-2 gap-1"><Links items={menu.items} close={close} /></div> : <>{MENUS.map((m) => <div key={m.key}><b className="block px-3 pt-2 pb-1 text-[14px] font-semibold" style={{ color: 'var(--mw-ink-3)' }}>{m.label}</b><div className="grid min-[640px]:grid-cols-2 gap-1"><Links items={m.items} close={close} /></div></div>)}<div className="flex flex-wrap gap-1 mt-2 pt-2" style={{ borderTop: '1px solid #E0E6F6' }}>{PLAIN.map(([h, t]) => <Link key={h} href={h} onClick={close} className={item} style={{ color: 'var(--mw-ink)' }}>{t}</Link>)}</div></>}
        </div>
      )}
    </header>
  )
}
