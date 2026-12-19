// Calendar deadlines, read from a product's own on-chain dates. Pure: given what the contract says and the time,
// say which dates matter and who has to act. The supervisor turns these into inbox items; nothing here signs.

/** The parts of an opening this needs, as read from its contract. */
export type OpeningClock = {
  phase: 'created' | 'committed' | 'pairing' | 'opened' | 'missed'
  closesAt: number
  unlocksAt: number
  /** Pairing reached the cap, so it may close early. */
  full: boolean
  teamSettled: boolean
}

export type DeadlineFinding = {
  key: string
  audience: 'operations' | 'issuer'
  type: 'notice' | 'escalation'
  /** Code-owned wording only; the OS and alerts recognise these exact titles. */
  title: (typeof OPENING_TITLES)[keyof typeof OPENING_TITLES]
  at: number
  /** The anyone-callable action that resolves it, when there is one. */
  action?: 'close' | 'abandon'
}

export const REFUND_GRACE_SECS = 14 * 86_400
const SOON_SECS = 7 * 86_400

export const OPENING_TITLES = {
  closingSoon: 'Opening pairing closes within 7 days',
  closeDue: 'Opening pairing is over — anyone can close it now',
  refundDue: 'Opening was never closed — anyone can switch it to refunds',
  teamUnlocked: 'Opening team lock has ended — the team can claim its shares',
  teamRefund: 'Opening did not open — the team can take its tokens back',
} as const

/** Times are unix seconds. */
export function openingDeadlines(c: OpeningClock, now: number): DeadlineFinding[] {
  const out: DeadlineFinding[] = []
  if (c.phase === 'pairing' || c.phase === 'committed') {
    const due = now >= c.closesAt || (c.phase === 'pairing' && c.full)
    if (now >= c.closesAt + REFUND_GRACE_SECS)
      out.push({ key: 'opening-refund-due', audience: 'operations', type: 'escalation', title: OPENING_TITLES.refundDue, at: c.closesAt + REFUND_GRACE_SECS, action: 'abandon' })
    else if (due)
      out.push({ key: 'opening-close-due', audience: 'operations', type: 'escalation', title: OPENING_TITLES.closeDue, at: Math.min(now, c.closesAt), action: 'close' })
    else if (c.closesAt - now <= SOON_SECS)
      out.push({ key: 'opening-closing-soon', audience: 'operations', type: 'notice', title: OPENING_TITLES.closingSoon, at: c.closesAt })
  }
  if (c.phase === 'opened' && !c.teamSettled && c.unlocksAt > 0 && now >= c.unlocksAt)
    out.push({ key: 'opening-team-unlocked', audience: 'issuer', type: 'notice', title: OPENING_TITLES.teamUnlocked, at: c.unlocksAt })
  if (c.phase === 'missed' && !c.teamSettled)
    out.push({ key: 'opening-team-refund', audience: 'issuer', type: 'notice', title: OPENING_TITLES.teamRefund, at: c.closesAt })
  return out
}
