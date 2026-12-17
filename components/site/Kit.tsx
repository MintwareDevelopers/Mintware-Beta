// Building blocks for the public pages, in the homepage's look: Funnel Display headings, Geist text, the light ground,
// white cards, flat pale-blue panels and one vivid band. Server components; anything interactive lives elsewhere.
import Link from 'next/link'
import type { ReactNode } from 'react'
import { V2Nav, type V2NavActive } from '@/components/ui2/V2Nav'

export const wrap = 'mx-auto max-w-[1240px] px-[clamp(16px,3vw,32px)]'
export const h2 = 'text-[clamp(36px,4.9vw,64px)] leading-[1.02]'
export const ink2 = { color: 'var(--mw-ink-2)' }
export const ink3 = { color: 'var(--mw-ink-3)' }
export const PALE = '#E9EEFD'

export function SitePage({ active, children }: { active?: V2NavActive; children: ReactNode }) {
  return <main className="min-h-screen overflow-x-clip pb-[clamp(80px,9vw,140px)]" style={{ background: 'var(--mw-ground)', color: 'var(--mw-ink)' }}><V2Nav active={active} />{children}</main>
}

/** Page hero: a tag, a big headline, one short line, actions, and an optional picture on the right. */
export function SiteHero({ tag, title, lede, actions, aside }: { tag?: string; title: ReactNode; lede: ReactNode; actions?: ReactNode; aside?: ReactNode }) {
  return (
    <section className={`${wrap} pt-[clamp(40px,6vw,84px)] grid gap-10 items-center ${aside ? 'min-[980px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]' : ''}`}>
      <div>
        {tag && <span className="inline-block text-[13px] font-semibold rounded-[7px] px-2.5 py-1" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>{tag}</span>}
        <h1 className="text-[clamp(44px,5.6vw,80px)] leading-[.98] mt-5 text-balance">{title}</h1>
        <p className="mt-6 text-[clamp(18px,1.7vw,21px)] leading-[1.5] max-w-[34em]" style={ink2}>{lede}</p>
        {actions && <div className="flex gap-3 flex-wrap mt-8">{actions}</div>}
      </div>
      {aside}
    </section>
  )
}

export function Section({ id, title, lede, children, className = '' }: { id?: string; title?: ReactNode; lede?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <section id={id} className={`${wrap} pt-[clamp(80px,9vw,140px)] scroll-mt-20 ${className}`}>
      {title && <h2 className={h2}>{title}</h2>}
      {lede && <p className="mt-4 text-[19px] leading-[1.5] max-w-[56ch]" style={ink2}>{lede}</p>}
      {children}
    </section>
  )
}

export const Pill = ({ children, now }: { children: ReactNode; now?: boolean }) => <span className="self-start text-[13px] font-semibold rounded-[7px] px-2.5 py-1" style={now ? { background: '#2746FF', color: '#fff' } : { background: '#fff', color: 'var(--mw-ink-3)' }}>{children}</span>

/** Numbered steps in white cards. */
export function Steps({ items }: { items: [string, string][] }) {
  return (
    <ol className={`grid gap-4 mt-9 list-none p-0 m-0 min-[700px]:grid-cols-2 ${items.length === 4 ? 'min-[1100px]:grid-cols-4' : 'min-[1000px]:grid-cols-3'}`}>
      {items.map(([t, d], i) => (
        <li key={t} className="ew-card p-6"><span className="w-10 h-10 rounded-full grid place-items-center font-semibold" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>{i + 1}</span><h3 className="text-[22px] font-medium mt-4">{t}</h3><p className="mt-1.5 text-[16px] leading-[1.55]" style={ink2}>{d}</p></li>
      ))}
    </ol>
  )
}

/** Short cards on the pale panel colour, each with an optional tag. */
export function Points({ items }: { items: [string, string, string?, boolean?][] }) {
  return (
    <div className={`grid gap-4 mt-9 ${items.length === 2 ? "min-[860px]:grid-cols-2" : "min-[860px]:grid-cols-3"}`}>
      {items.map(([t, d, tag, now]) => (
        <div key={t} className="rounded-[22px] p-7 flex flex-col gap-2.5" style={{ background: PALE }}>
          {tag && <Pill now={now}>{tag}</Pill>}
          <h3 className="text-[clamp(22px,2.1vw,26px)] leading-[1.15] font-medium mt-1">{t}</h3>
          <p className="text-[16px] leading-[1.55]" style={ink2}>{d}</p>
        </div>
      ))}
    </div>
  )
}

/** The closing vivid band: a headline, a line, and what to do next. */
export function Band({ title, lede, children, aside }: { title: ReactNode; lede?: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <section className={`${wrap} pt-[clamp(80px,9vw,140px)]`}>
      <div className="ew-vivid p-[clamp(28px,5vw,64px)] grid gap-8 items-center min-[900px]:grid-cols-[1.3fr_1fr]" style={{ background: 'radial-gradient(60% 90% at 100% 110%,#FFB59B88,transparent 70%),var(--mw-vivid)' }}>
        <div><h2 className="text-[clamp(34px,4.4vw,56px)] leading-[1.02]">{title}</h2>{lede && <p className="mt-4 text-[19px] leading-[1.5] max-w-[40ch] text-[#E6EDFF]">{lede}</p>}{children && <div className="mt-6">{children}</div>}</div>
        {aside && <div className="grid justify-items-center gap-2">{aside}</div>}
      </div>
    </section>
  )
}

export const Btn = ({ href, children, light }: { href: string; children: ReactNode; light?: boolean }) =>
  <Link href={href} className={light ? 'ew-btn !bg-white !text-[#1F3BE0] !min-h-[54px] !px-7 !text-[17px] !shadow-none' : 'ew-btn !min-h-[54px] !px-7 !text-[17px]'}>{children}</Link>
export const Btn2 = ({ href, children }: { href: string; children: ReactNode }) => <Link href={href} className="ew-btn-2 !min-h-[54px] !px-6 !text-[17px]">{children}</Link>
