import type { ReactNode } from 'react'

// Page header for a V1 platform lane, in the homepage style: a pale tag, a one-colour Funnel headline, a lede, and an
// optional "Example" tag for screens that show illustrative data rather than live chain state.
export function LaneHeader({ eyebrow, title, accent, lede, simulated, actions }: {
  eyebrow: string; title: string; accent: string; lede: ReactNode; simulated?: boolean; actions?: ReactNode
}) {
  return (
    <div className="flex items-end justify-between gap-6 flex-wrap">
      <div>
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-semibold rounded-[7px] px-2.5 py-1" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>{eyebrow}</span>
          {simulated && <span className="text-[13px] font-semibold rounded-[7px] px-2.5 py-1" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Example</span>}
        </div>
        <h1 className="text-[clamp(40px,5vw,64px)] leading-[1] mt-4 max-w-[18ch] text-balance">{title} {accent}</h1>
        <p className="text-[18px] leading-[1.5] mt-4 max-w-[38em]" style={{ color: 'var(--mw-ink-2)' }}>{lede}</p>
      </div>
      {actions && <div className="flex gap-2.5 flex-wrap">{actions}</div>}
    </div>
  )
}

/** A raised white panel — the default V1 surface (Mineral). */
export const PLAIN = { background: '#FFFFFF', boxShadow: 'var(--mw-raise)' }

/** A pressed-in well — inputs and stats that sit inside a raised card. */
export const INSET = { background: '#F6F8FF', boxShadow: 'var(--mw-inset)' }

export function Label({ children }: { children: ReactNode }) {
  return <h2 className="text-[clamp(24px,2.4vw,30px)] leading-[1.1]">{children}</h2>
}
