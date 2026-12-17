'use client'
import { useEffect } from 'react'

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error) }, [error])
  return (
    <main className="min-h-[70vh] px-[clamp(20px,6vw,88px)] py-[10vh]" style={{ background: 'var(--mw-ground)', color: 'var(--mw-ink)' }}>
      <div role="alert" className="max-w-[600px]">
        <h1 className="text-[clamp(34px,4.6vw,52px)] leading-[1.04]">This page stopped working</h1>
        <p className="mt-3 text-[18px]" style={{ color: 'var(--mw-ink-3)' }}>That’s our fault, not yours. Opening it doesn’t move any money. If you’d just sent something, it carries on without this page. Your portfolio will show it.</p>
        <div className="flex gap-2.5 flex-wrap mt-6"><button onClick={reset} className="ew-btn">Try again</button><a href="/app/portfolio" className="ew-btn-2">My portfolio</a></div>
        {error.digest && <p className="mt-6 text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>If you tell us about it, mention {error.digest}.</p>}
      </div>
    </main>
  )
}
