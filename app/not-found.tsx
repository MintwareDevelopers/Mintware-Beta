import Link from 'next/link'
import { MintwareLogo } from '@/components/ui2/MintwareLogo'

export const metadata = { title: 'Page not found · Mintware' }

export default function NotFound() {
  return (
    <main className="min-h-[78vh] px-[clamp(20px,6vw,88px)] py-8" style={{ background: 'var(--mw-ground)', color: 'var(--mw-ink)' }}>
      <Link href="/" aria-label="Mintware home" className="inline-flex" style={{ color: 'inherit' }}><MintwareLogo /></Link>
      <div className="max-w-[600px] mt-[8vh]">
        <svg viewBox="0 0 400 96" width="100%" height="110" aria-hidden="true"><path d="M0 60C50 60 80 56 120 48S165 46 180 50M224 40C260 28 310 34 400 12" stroke="#2746FF" strokeWidth="5" strokeLinecap="round" fill="none" /><circle cx="202" cy="72" r="5" fill="#FF8F6B" /></svg>
        <h1 className="text-[clamp(36px,5vw,56px)] leading-[1.02] mt-5">This link goes nowhere</h1>
        <p className="mt-3 text-[18px]" style={{ color: 'var(--mw-ink-3)' }}>The page may have moved, or the address has a mistake in it. Nothing is wrong with your tokens.</p>
        <div className="flex gap-2.5 flex-wrap mt-6"><Link href="/app/markets" className="ew-btn">See the market</Link><Link href="/app/portfolio" className="ew-btn-2">My portfolio</Link><Link href="/" className="ew-btn-2">Homepage</Link></div>
      </div>
    </main>
  )
}
