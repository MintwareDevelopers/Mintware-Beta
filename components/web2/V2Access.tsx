'use client'

// V2 access screen — what every /app workspace layout (V2AppGate) renders until the visitor enters the V2 password
// (POST /api/v2/unlock sets an http-only cookie; lib/v2/gate.ts#hasV2Unlock). Two variants:
// the general V2 preview, and the RWA partner framing. Light-only. Nothing behind the gate is rendered before unlock.

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { MintwareLogo } from '@/components/ui2/MintwareLogo'

const COPY = {
  app: {
    chip: 'Mintware Team', tag: 'Private preview',
    h1: 'Your team’s treasury, one code away.',
    lede: 'Run an organisation’s money in one place: roles, vendor payments, payroll records, card funding and treasury controls. Team is in private preview while it runs on testnet. Markets and your portfolio stay open to everyone.',
    bullets: ['Create an organisation and invite your team', 'Live figures read from testnet contracts', 'Illustrative screens are labelled as such'],
    sub: 'Use your Mintware preview code.',
    cta: 'Open Team',
  },
  rwa: {
    chip: 'Mintware RWA', tag: 'Partner preview',
    h1: 'A market for every property token.',
    lede: 'Licensed issuers keep the licence and the compliance. Mintware gives each asset a market that stays near its appraisal.',
    bullets: ['Issuer rules checked on every trade', 'Prices kept near the appraised value', 'Every step on-chain, with transactions you can open'],
    sub: 'Use your partner preview code.',
    cta: 'Open RWA markets',
  },
} as const

export function V2Access({ variant = 'app' }: { variant?: keyof typeof COPY }) {
  const c = COPY[variant]
  const router = useRouter()
  const [pw, setPw] = useState('')
  const [state, setState] = useState<{ busy: boolean; err?: string }>({ busy: false })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pw) return
    setState({ busy: true })
    const res = await fetch('/api/v2/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })
      .catch(() => null)
    if (res?.ok) {
      router.refresh() // the layout re-renders server-side with the unlock cookie — same URL, now open
      return
    }
    const j = res ? await res.json().catch(() => ({})) : {}
    setState({ busy: false, err: j.error === 'wrong_password' ? 'That access code isn’t right.' : j.error === 'gate_not_configured' ? 'The preview isn’t configured on this deploy.' : 'Something went wrong — try again.' })
  }

  return (
    <main className="min-h-screen text-ink" style={{ background: 'var(--mw-ground)' }}>
      <header className="mx-auto flex max-w-[1120px] items-center justify-between px-6 pt-6 max-sm:px-4">
        <a href="/" aria-label="Mintware home" className="inline-flex min-h-[44px] items-center text-ink no-underline"><MintwareLogo /></a>
        <a href="/app/markets" className="ew-btn-2 !min-h-[42px]">See the markets</a>
      </header>
      <div className="mx-auto grid max-w-[1120px] grid-cols-[1.1fr_1fr] items-center gap-12 px-6 py-20 max-[860px]:grid-cols-1 max-sm:px-4 max-sm:py-12">
        <div>
          <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>{c.chip} · {c.tag}</span>
          <h1 className="mt-5 max-w-[14ch] text-[clamp(44px,5.6vw,76px)] leading-[.98] text-balance">
            {c.h1}
          </h1>
          <p className="mt-6 max-w-[34em] text-[clamp(17px,1.6vw,20px)] leading-[1.5]" style={{ color: 'var(--mw-ink-2)' }}>
            {c.lede}
          </p>
          <ul className="mt-7 grid gap-3 text-[16px]" style={{ color: 'var(--mw-ink-2)' }}>
            {c.bullets.map((t) => (
              <li key={t} className="flex items-center gap-2.5"><span className="h-2 w-2 rounded-full" style={{ background: '#2746FF' }} />{t}</li>
            ))}
          </ul>
        </div>

        <form onSubmit={submit} className="rounded-[28px] bg-white p-8 max-sm:p-6" style={{ boxShadow: '0 40px 80px -36px rgba(26,47,176,.55),0 0 0 1px #E3E9F8' }}>
          <h2 className="text-[28px] leading-[1.1]">Enter your access code</h2>
          <p className="mt-2 text-[15px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{c.sub}</p>
          <label htmlFor="rwa-code" className="sr-only">Access code</label>
          <input
            id="rwa-code"
            type="password"
            autoComplete="current-password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            placeholder="Access code"
            className="mt-5 w-full min-h-[52px] rounded-[14px] px-4 text-[16px] outline-none focus-visible:outline-2 focus-visible:outline-[#2746FF]" style={{ background: 'var(--mw-well)', boxShadow: 'var(--mw-inset)' }}
          />
          {state.err && <p className="mt-2 text-[13px] text-[#B4532A]">{state.err}</p>}
          <button type="submit" disabled={state.busy || !pw} className="ew-btn mt-5 w-full !min-h-[52px] disabled:opacity-60">
            {state.busy ? 'Opening…' : c.cta}
          </button>
          <p className="mt-5 text-[13px] leading-[1.55] text-ink-soft">
            {variant === 'rwa'
              ? 'Testnet demonstration: fictional property, valueless test tokens, simulated lending yield, unaudited contracts. Nothing here is an offer of securities.'
              : 'Testnet preview: valueless test tokens, unaudited contracts, illustrative screens marked as such. Nothing here is an offer.'}
          </p>
        </form>
      </div>
    </main>
  )
}
