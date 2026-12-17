'use client'

// First-visit disclaimer gate for the V1 app (Meteora-style "Welcome" modal). Honest testnet framing —
// unaudited, not a deposit / not a guaranteed return, subject to IL. Shows once per session; "Do not
// show again" persists in localStorage. All storage access is wrapped (private windows / blocked storage
// must still render the app), and it never blocks reading behind it beyond the overlay.

import { useEffect, useState } from 'react'
import Link from 'next/link'

/** Also set by /app/start, whose last step says the same things. */
export const ACK_LOCAL = 'mw_v1_disclaimer_ack'
const LS_KEY = ACK_LOCAL
const SS_KEY = 'mw_v1_disclaimer_session'

export function V1DisclaimerGate() {
  const [open, setOpen] = useState(false)
  const [dontShow, setDontShow] = useState(false)

  useEffect(() => {
    let acked = false
    try {
      acked = localStorage.getItem(LS_KEY) === '1' || sessionStorage.getItem(SS_KEY) === '1'
    } catch {
      acked = false
    }
    if (!acked) setOpen(true)
  }, [])

  function enter() {
    try {
      sessionStorage.setItem(SS_KEY, '1')
      if (dontShow) localStorage.setItem(LS_KEY, '1')
    } catch {
      /* storage blocked — dismiss for this render regardless */
    }
    setOpen(false)
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[400] grid place-items-center p-4" role="dialog" aria-modal="true" aria-label="Before you look around">
      <div className="absolute inset-0" style={{ background: 'rgba(11,20,64,.35)', backdropFilter: 'blur(4px)' }} />
      <div className="relative w-full max-w-[460px] rounded-[24px] bg-white p-7" style={{ boxShadow: '0 50px 100px -40px rgba(11,20,64,.8)' }}>
        <h2 className="text-[28px] leading-[1.1]">This is a test version</h2>
        <p className="text-[15.5px] leading-[1.6] mt-3" style={{ color: 'var(--mw-ink-2)' }}>
          Earning runs on test networks with test money that has <b className="font-semibold">no real value</b>. The contracts haven’t had an outside security audit.
          The swap page is different: it trades <b className="font-semibold">real tokens with real money</b>.
        </p>
        <p className="text-[15.5px] leading-[1.6] mt-3" style={{ color: 'var(--mw-ink-2)' }}>What you put in a market isn’t a bank deposit or a savings product, and nothing is guaranteed. Its value moves with prices and can fall.</p>
        <label className="flex items-center gap-3 mt-5 min-h-[44px] cursor-pointer select-none text-[15px]">
          <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} className="w-5 h-5 cursor-pointer accent-[#2746FF]" />Don’t show this again
        </label>
        <button onClick={enter} autoFocus className="ew-btn w-full mt-3">I understand</button>
        <p className="text-[13.5px] mt-3" style={{ color: 'var(--mw-ink-3)' }}>By continuing you accept the <Link href="/terms" className="underline" style={{ color: 'inherit' }}>terms</Link>.</p>
      </div>
    </div>
  )
}
