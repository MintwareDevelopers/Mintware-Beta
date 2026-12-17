'use client'
// The Mintware OS frame: a quiet left menu, the page on the light ground. Light only, like the rest of the app.
import Link from 'next/link'
import { usePathname } from 'next/navigation'

const NAV: [string, string, string][] = [
  ['Today', '/app/os', 'M3 10h3l2-5 4 10 2-5h3'],
  ['Markets', '/app/os/markets', 'M3 15l5-5 3 3 6-7'],
  ['Agents', '/app/os/agents', 'M10 3a3 3 0 110 6 3 3 0 010-6zM4 17c0-3.3 2.7-5 6-5s6 1.7 6 5'],
  ['Records', '/app/os/records', 'M5 3h10v14H5zM8 7h4M8 10h4M8 13h2'],
]
const Logo = () => <svg width="26" height="26" viewBox="0 0 27 27" aria-hidden="true"><rect width="27" height="27" rx="8" fill="#3350E8" /><path d="M7 19v-9l6.5 6 6.5-6v9" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinejoin="round" strokeLinecap="round" /></svg>

export function OsShell({ children, preview, needs }: { children: React.ReactNode; preview: boolean; needs: number | null }) {
  const path = usePathname()
  return (
    <div className="min-h-screen min-[900px]:grid min-[900px]:grid-cols-[232px_minmax(0,1fr)]" style={{ background: 'var(--mw-ground)', color: 'var(--mw-ink)' }}>
      <aside className="bg-white min-[900px]:sticky min-[900px]:top-0 min-[900px]:h-screen flex min-[900px]:flex-col gap-1 px-3 py-3 min-[900px]:py-5 max-[899px]:overflow-x-auto" style={{ borderRight: '1px solid #E3E9F8' }}>
        <Link href="/app/os" className="flex items-center gap-2 px-2.5 min-[900px]:pb-6 font-display text-[19px] font-semibold no-underline shrink-0" style={{ color: 'var(--mw-ink)' }}><Logo />Mintware <span style={{ color: '#2746FF' }}>OS</span></Link>
        <nav aria-label="Mintware OS" className="flex min-[900px]:flex-col gap-1">
          {NAV.map(([t, href, d]) => {
            const on = href === '/app/os' ? path === href : path?.startsWith(href)
            return (
              <Link key={href} href={href} aria-current={on ? 'page' : undefined} className="flex items-center gap-2.5 px-2.5 min-h-[42px] rounded-[10px] text-[15px] font-medium no-underline shrink-0" style={on ? { background: '#F1F4FD', color: 'var(--mw-ink)', fontWeight: 600 } : { color: '#566089' }}>
                <svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
                {t}
                {t === 'Today' && needs ? <span className="ml-auto text-[12.5px] font-semibold rounded-full min-w-[22px] h-[22px] px-1.5 grid place-items-center" style={{ background: '#FF8F6B', color: '#3D1202' }} aria-label={`${needs} need you`}>{needs}</span> : null}
              </Link>
            )
          })}
        </nav>
        <div className="mt-auto max-[899px]:hidden grid gap-2 px-2.5 text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>
          {preview && <p className="rounded-[12px] p-3 leading-[1.45]" style={{ background: '#FFE6DC', color: '#A43C17' }}>Preview on this computer. It reads the real journal; every action is switched off.</p>}
          <Link href="/app/agentic/console?area=roster" className="underline" style={{ color: 'inherit' }}>Detailed console</Link>
          <Link href="/" className="underline" style={{ color: 'inherit' }}>Back to mintware.finance</Link>
        </div>
      </aside>
      <main className="px-[clamp(16px,3vw,40px)] py-[clamp(18px,3vw,34px)] min-w-0 max-w-[1320px]">
        {preview && <p className="min-[900px]:hidden rounded-[12px] p-3 mb-4 text-[14px]" style={{ background: '#FFE6DC', color: '#A43C17' }}>Preview on this computer. Actions are switched off.</p>}
        {children}
      </main>
    </div>
  )
}
