// "What happens next" for someone holding a position, in plain words. Worked out from the same rules and dates the
// agents use (the product's state on chain), so a holder and an operator never get two different stories.
// Pure: safe on server and client.
import type { OpeningView } from '@/lib/openings/openings'
import type { OpeningLive } from '@/lib/openings/read'

export type NextStep = {
  /** One short line. */
  headline: string
  /** What it means for this person, with their numbers. */
  detail: string
  /** Something only they can do now, if anything. */
  action?: 'claim' | 'refund' | 'close'
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`

/** Null when this wallet has nothing in the opening (or has already taken its refund). */
export function openingNext(v: OpeningView, account: OpeningLive['account']): NextStep | null {
  if (!account) return null
  const paid = Number(account.paid) / 1e6
  const shares = Number(account.shares) / 1e18
  if (paid <= 0 && shares <= 0) return null
  const willOpen = v.matched >= v.minFill

  if (v.phase === 'open' && !v.due) return {
    headline: `Pairing is open until ${v.closesOn}`,
    detail: willOpen
      ? `You’ve paired ${money(paid)}. It has passed its ${money(v.minFill)} minimum, so it opens at the close and you get your share of the market.`
      : `You’ve paired ${money(paid)}. If it reaches ${money(v.minFill)} by then (it’s at ${money(v.matched)}), it opens and you get your share of the market. If not, you get your USDC back.`,
  }
  if (v.due) return {
    headline: 'Pairing has ended',
    detail: willOpen
      ? `It reached its minimum. One step opens the market, and anyone can take it, you included. Then you can claim your share of the market for your ${money(paid)}.`
      : `It didn’t reach its ${money(v.minFill)} minimum. One step closes it, and anyone can take it, you included. Then you can take your ${money(paid)} back.`,
    action: 'close',
  }
  if (v.phase === 'opened' && !account.settled && paid > 0) return {
    headline: 'It opened. Your share is ready',
    detail: `Claim your market shares for the ${money(paid)} you paired. From then on they earn trading fees, and you can leave whenever you want.`,
    action: 'claim',
  }
  if (v.phase === 'missed' && !account.settled && paid > 0) return {
    headline: 'It didn’t open. Your USDC is ready',
    detail: `Take your ${money(paid)} back. Nothing else is needed.`,
    action: 'refund',
  }
  if (shares > 0) return {
    headline: 'You hold shares in this market',
    detail: `${shares.toLocaleString('en-US', { maximumFractionDigits: 4 })} shares, earning trading fees. They’re yours and you can leave any time; taking them out from the app isn’t built yet, so for now it’s done from your wallet.`,
  }
  return null
}
