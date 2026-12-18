'use client'

// AppShell (Mineral) — the ONE chrome for every workspace under /app (Personal, Team, RWA). Same sidebar, same top
// bar, same wallet control; only the sidebar menu changes with the workspace. Before this, Personal used a
// top-bar layout (MwNav) and Team a sidebar (TeamTerminalShell), so switching felt like leaving the app —
// and Personal showed no section links at all until a wallet connected. The menu is now always there.

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MintwareMark } from '@/components/ui2/MintwareMark'
import { MintwareLogo } from '@/components/ui2/MintwareLogo'
import { StatusPill } from '@/components/earn/StatusPill'
import { ScopeSwitcher } from '@/components/web2/ScopeSwitcher'
import { useMintwarePrivy } from '@/components/web2/providers'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { shortAddr } from '@/lib/web2/api'
import { V1DisclaimerGate } from '@/components/web2/v1/V1DisclaimerGate'

export type ShellNavItem = { href: string; label: string; hint?: string; exact?: boolean }
export type ShellNavGroup = { title?: string; items: ShellNavItem[] }

/** Every /app route renders inside AppShell except the invite-accept page (a standalone handoff). */
export function isAppShellPath(pathname: string | null | undefined): boolean {
  if (!pathname?.startsWith('/app')) return false
  return !/^\/app\/org\/[^/]+\/accept/.test(pathname)
}

function WalletControl() {
  const router = useRouter()
  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])
  const { address, isConnected, disconnect } = useMintwareIdentity()
  const privy = useMintwarePrivy()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  if (!mounted) return <div className="h-9 w-[132px]" />
  if (!isConnected || !address) {
    return (
      <button
        onClick={() => privy.login({ loginMethods: ['wallet', 'email'], walletChainType: 'ethereum-only' })}
        className="ew-btn !min-h-[42px] !px-4"
      >
        Connect
      </button>
    )
  }
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="mw-btn-quiet !min-h-[40px] !px-2.5 !gap-2 text-[13px] !font-medium"
      >
        <span className="w-6 h-6 rounded-full shrink-0" style={{ background: 'var(--mw-sheen)', boxShadow: 'inset 0 1px 0 rgba(255,255,255,.6)' }} aria-hidden />
        <span className="font-geist-mono whitespace-nowrap max-[420px]:text-[12px]">{shortAddr(address)}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="text-ink-soft"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div role="menu" className="mw-raise-lg absolute right-0 top-[calc(100%+8px)] z-[250] w-[230px] rounded-[16px] p-1.5 text-[14px]">
          <button role="menuitem" onClick={() => { navigator.clipboard?.writeText(address); setOpen(false) }} className="w-full text-left px-3.5 py-2.5 rounded-[10px] border-0 bg-transparent hover:bg-ground-cool cursor-pointer">Copy address</button>
          {privy.authenticated && privy.hasEmbeddedWallet && (
            <button role="menuitem" onClick={() => { setOpen(false); privy.linkWallet({ walletChainType: 'ethereum-only' }) }} className="w-full text-left px-3.5 py-2.5 rounded-[10px] border-0 bg-transparent hover:bg-ground-cool cursor-pointer">Link an external wallet</button>
          )}
          <button role="menuitem" onClick={() => { setOpen(false); disconnect(); router.push('/') }} className="w-full text-left px-3.5 py-2.5 rounded-[10px] border-0 bg-transparent text-[#A43C17] hover:bg-ground-cool cursor-pointer">Disconnect</button>
        </div>
      )}
    </div>
  )
}

export function AppShell({
  groups,
  footer,
  padded = false,
  children,
}: {
  groups: ShellNavGroup[]
  /** Small status card pinned to the bottom of the sidebar. */
  footer?: ReactNode
  /** Wrap content in the standard max-width container (pages that bring their own layout pass false). */
  padded?: boolean
  children: ReactNode
}) {
  const pathname = usePathname() ?? ''
  const all = groups.flatMap((g) => g.items)
  // Longest matching prefix wins, so /app/rwa/wcp7 lights "Willow Creek" and not "Overview".
  const activeHref = all
    .filter((n) => (n.exact ? pathname === n.href : pathname === n.href || pathname.startsWith(n.href + '/')))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href
  const current = all.find((n) => n.href === activeHref)

  // On phones the menu is one horizontal strip; keep the current page in view instead of off the right edge.
  const strip = useRef<HTMLElement>(null)
  useEffect(() => {
    const nav = strip.current
    const el = nav?.querySelector<HTMLElement>('[data-on]')
    if (!nav || !el) return
    nav.scrollLeft = el.offsetLeft - (nav.clientWidth - el.offsetWidth) / 2
  }, [activeHref])

  const link = (n: ShellNavItem, mobile: boolean) => {
    const on = n.href === activeHref
    return (
      <Link
        key={n.href}
        href={n.href}
        data-on={on ? '' : undefined}
        aria-current={on ? 'page' : undefined}
        className={
          mobile
            ? `shrink-0 inline-flex items-center rounded-[10px] px-3 min-h-[36px] text-[13.5px] font-medium whitespace-nowrap no-underline transition-colors ${on ? 'text-ink' : 'text-ink-mid'}`
            : `flex items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[14px] font-medium no-underline transition-colors ${on ? 'text-ink' : 'text-ink-mid hover:text-ink'}`
        }
        style={on ? { background: '#fff', boxShadow: 'var(--mw-raise-sm)' } : undefined}
      >
        <span className={mobile ? '' : 'truncate'}>{n.label}</span>
        {mobile && n.hint && <span className="ml-1.5 text-[10.5px] font-semibold rounded-full px-1.5 py-0.5" style={{ background: '#E6ECFF', color: '#1F3BE0' }}>{n.hint}</span>}
        {!mobile && n.hint && <span className="text-[10.5px] font-semibold shrink-0 rounded-full px-2 py-0.5" style={{ background: '#E6ECFF', color: '#1F3BE0' }}>{n.hint}</span>}
      </Link>
    )
  }

  return (
    <div className="min-h-screen flex text-ink font-geist antialiased overflow-x-clip" style={{ background: 'var(--mw-ground)' }}>
      {/* Mineral sidebar: workspace switcher on top, each nav group sits in an inset well with the current page as a raised pill. */}
      <aside className="hidden md:flex flex-col w-[256px] shrink-0 sticky top-0 h-screen" style={{ background: 'var(--mw-ground)', borderRight: '1px solid var(--mw-line)' }}>
        <div className="px-3 pt-3 pb-3 flex items-center gap-1.5">
          <ScopeSwitcher />
        </div>
        <nav className="flex-1 overflow-y-auto px-3 pb-3 flex flex-col gap-4">
          {groups.map((g, i) => (
            <div key={g.title ?? i}>
              {g.title && <div className="mb-1.5 px-2 text-[13px] font-semibold text-ink-soft">{g.title}</div>}
              <div className="flex flex-col gap-0.5 rounded-[14px] p-1" style={{ background: 'var(--mw-well)', boxShadow: 'var(--mw-inset)' }}>{g.items.map((n) => link(n, false))}</div>
            </div>
          ))}
        </nav>
        <div className="px-3 py-3" style={{ borderTop: '1px solid var(--mw-line)' }}>
          {footer}
          <Link href="/" className="mt-2 flex items-center gap-2 px-2 py-1.5 text-[12.5px] text-ink-soft no-underline hover:text-ink">
            <MintwareMark size={16} /> mintware.finance
          </Link>
        </div>
      </aside>

      <main className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-[200]" style={{ background: 'rgba(246, 248, 255,0.82)', backdropFilter: 'saturate(1.4) blur(14px)', WebkitBackdropFilter: 'saturate(1.4) blur(14px)', borderBottom: '1px solid var(--mw-line)' }}>
          <div className="flex items-center gap-3 px-6 max-md:px-4 h-[64px]">
            <div className="md:hidden flex items-center gap-1.5 min-w-0 flex-1"><ScopeSwitcher compact /></div>
            <div className="max-md:hidden min-w-0 flex-1 text-[15px] font-semibold tracking-[-0.01em] truncate">{current?.label ?? ''}</div>
            <button
              onClick={() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))}
              title="Command palette (⌘K)"
              className="mw-btn-quiet !min-h-[40px] !px-3 font-geist-mono text-[12.5px] max-md:hidden"
            >
              ⌘K
            </button>
            <WalletControl />
          </div>
          <nav ref={strip} aria-label="Sections" className="md:hidden relative mx-3 mb-2.5 flex gap-1 p-1 rounded-[12px] overflow-x-auto after:content-[''] after:shrink-0 after:w-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ background: 'var(--mw-well)', boxShadow: 'var(--mw-inset)', maskImage: 'linear-gradient(to right,#000 calc(100% - 28px),transparent)', WebkitMaskImage: 'linear-gradient(to right,#000 calc(100% - 28px),transparent)' }}>{all.map((n) => link(n, true))}</nav>
        </header>
        <div className="flex-1 min-w-0">
          {padded ? <div className="max-w-[1120px] mx-auto px-6 py-8 max-[800px]:px-4 max-[800px]:py-6">{children}</div> : children}
        </div>
      </main>
    </div>
  )
}

/** Standard content container for app pages that don't bring their own layout. */
export function AppContainer({ children }: { children: ReactNode }) {
  return <div className="max-w-[1240px] mx-auto px-6 max-[640px]:px-4 py-10 max-[640px]:py-6">{children}</div>
}

const EARN_NAV: [string, string, string][] = [
  ['/app/markets', 'Market', 'M4 14l4-5 4 3 5-7'], ['/app/rwas', 'Real assets', 'M4 17V8l6-4 6 4v9zM8 17v-5h4v5'], ['/app/portfolio', 'Portfolio', 'M3 6h14v10H3zM3 9h14'],
  ['/app/swap', 'Swap', 'M4 7h11l-3-3M16 13H5l3 3'], ['/app/activity', 'Activity', 'M4 5h12M4 10h12M4 15h8'],
]
/** Personal workspace: a top bar on desktop, the same five places as a bottom bar on phones. Open to everyone;
 *  Team keeps the sidebar shell above and stays V2-gated. */
export function PersonalShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? ''
  const on = (h: string) => path === h || path.startsWith(h + '/')
  return (
    <div className="min-h-screen flex flex-col font-geist antialiased overflow-x-clip" style={{ background: 'var(--mw-ground)', color: 'var(--mw-ink)' }}>
      {/* Same floating glass bar as the public site, so stepping from the homepage into the app keeps one frame. */}
      <header className="sticky top-2.5 z-[200] mx-auto mt-3 w-[calc(100%-24px)] max-w-[1240px]">
        <div className="min-h-[62px] flex items-center gap-1.5 pl-4 pr-2.5 rounded-[18px]" style={{ background: 'rgba(255,255,255,.86)', backdropFilter: 'blur(18px) saturate(1.4)', WebkitBackdropFilter: 'blur(18px) saturate(1.4)', boxShadow: '0 14px 40px -22px rgba(26,47,176,.55),0 0 0 1px #E3E9F8' }}>
          <Link href="/" aria-label="Mintware home" className="mr-4 inline-flex min-h-[44px] items-center" style={{ color: 'inherit' }}><MintwareLogo /></Link>
          <nav aria-label="Main" className="max-md:hidden flex gap-1">{EARN_NAV.map(([h, t]) => <Link key={h} href={h} aria-current={on(h) ? 'page' : undefined} className="min-h-[42px] px-3.5 rounded-[12px] inline-flex items-center text-[15px] no-underline hover:bg-[#F1F4FD]" style={{ color: 'inherit', fontWeight: on(h) ? 600 : 500, background: on(h) ? '#F1F4FD' : undefined }}>{t}</Link>)}</nav>
          <span className="flex-1" />
          <button onClick={() => document.dispatchEvent(new Event('mw:search'))} aria-label="Search" className="flex items-center gap-2 min-h-[42px] px-3 rounded-[12px] border-0 cursor-pointer text-[15px]" style={{ background: '#EEF2FF', color: '#4A5580' }}><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="M13.500 13.500L17 17" /></svg><span className="max-md:hidden">Search</span></button>
          <WalletControl />
        </div>
      </header>
      <main className="flex-1 min-w-0 max-md:pb-[96px]"><V1DisclaimerGate />{children}</main>
      <footer className="max-w-[1240px] w-full mx-auto px-6 max-sm:px-4 py-7 max-md:hidden flex gap-x-7 gap-y-2 flex-wrap text-[14.5px]" style={{ borderTop: '1px solid #E0E6F6', color: 'var(--mw-ink-3)' }}><span>Earning uses test money. Swapping uses real money.</span>{[['/docs', 'Docs'], ['/risk-disclosures', 'Risks'], ['/terms', 'Terms'], ['/privacy', 'Privacy']].map(([h, t]) => <Link key={h} href={h} style={{ color: 'inherit' }}>{t}</Link>)}</footer>
      <nav aria-label="Main" className="md:hidden fixed inset-x-2.5 bottom-2.5 z-[210] grid grid-cols-5 p-1.5 rounded-[20px] bg-white" style={{ boxShadow: '0 20px 50px -18px rgba(26,47,176,.6),0 0 0 1px #E3E9F8', marginBottom: 'env(safe-area-inset-bottom)' }}>{EARN_NAV.map(([h, t, d]) => <Link key={h} href={h} aria-current={on(h) ? 'page' : undefined} className="grid justify-items-center content-center gap-0.5 min-h-[56px] rounded-[15px] text-[12.5px] font-medium no-underline whitespace-nowrap" style={on(h) ? { background: 'var(--mw-pale)', color: '#1F3BE0' } : { color: 'var(--mw-ink-2)' }}><svg width="22" height="22" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>{t}</Link>)}</nav>
      <StatusPill />
    </div>
  )
}
