// An issuer's to-do list, in plain words. Worked out from the same on-chain state and rules the agents use
// (lib/platform/deadlines.ts), so the issuer, the holders and the operators always see the same story.
// Pure: safe on server and client. Today it covers the one live issuer product, a market opening's team.
import type { OpeningView } from '@/lib/openings/openings'
import type { OpeningLive } from '@/lib/openings/read'

export type IssuerTodo = {
  /** One short line. */
  title: string
  /** What it means for the team, with its numbers. */
  detail: string
  /** Something the team can do now, if anything. */
  action?: 'commit' | 'close' | 'claim_team' | 'take_out'
  /** Waiting on a date rather than on the team. */
  waiting?: boolean
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`
const whole = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 })
const day = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** Null when this wallet isn't the opening's team. `held` is the team's market shares already in its wallet. */
export function openingTeamTodo(v: OpeningView, l: Pick<OpeningLive, 'team' | 'unlocksAt'> & Partial<Pick<OpeningLive, 'phase'>>, wallet: string | undefined, held: bigint, now: number): IssuerTodo | null {
  if (!wallet || wallet.toLowerCase() !== l.team.address.toLowerCase()) return null
  if (l.phase === 'created') return {
    title: 'Put up your tokens to start the opening',
    detail: `Your ${whole(v.teamTokens)} tokens go into the opening at your price. Pairing can’t start until you do, and it closes on ${v.closesOn} either way. If it doesn’t reach ${money(v.minFill)}, you get them all back.`,
    action: 'commit',
  }
  if (l.phase === 'committed') return {
    title: 'Your tokens are in',
    detail: 'Mintware is connecting the market. Pairing opens as soon as that’s done; nothing else is needed from you.',
    waiting: true,
  }
  if (!l.team.committed) return null
  const willOpen = v.matched >= v.minFill

  if (v.phase === 'open' && !v.due) return {
    title: `Pairing is open until ${v.closesOn}`,
    detail: willOpen
      ? `${money(v.matched)} paired so far, past its ${money(v.minFill)} minimum. It opens at the close, and your share then stays locked for ${v.lockDays} days.`
      : `${money(v.matched)} paired so far. It needs ${money(v.minFill)} by then to open. If it doesn’t get there, you take your ${whole(v.teamTokens)} tokens back.`,
    waiting: true,
  }
  if (v.due) return {
    title: 'Pairing has ended',
    detail: willOpen
      ? 'It reached its minimum. One step opens the market, and anyone can take it, you included.'
      : `It didn’t reach its ${money(v.minFill)} minimum. One step closes it, and anyone can take it, you included. Then you take your tokens back.`,
    action: 'close',
  }
  if (v.phase === 'missed' && !l.team.settled) return {
    title: 'It didn’t open. Your tokens are ready',
    detail: `Take your ${whole(v.teamTokens)} tokens back. Everyone who paired gets their USDC back the same way.`,
    action: 'claim_team',
  }
  if (v.phase === 'opened' && !l.team.settled) {
    const shares = Number(BigInt(l.team.shares)) / 1e18
    return now < l.unlocksAt
      ? { title: `Your share unlocks on ${day(l.unlocksAt)}`, detail: `${whole(shares)} market shares are held for the team until then. They earn trading fees in the meantime, and nobody can release them early.`, waiting: true }
      : { title: 'Your lock has ended. Your share is ready', detail: `Claim your ${whole(shares)} market shares. From then on you can take some or all out whenever you want.`, action: 'claim_team' }
  }
  if (held > 0n) return {
    title: 'You hold shares in this market',
    detail: `${whole(Number(held) / 1e18)} shares, earning trading fees. Take some or all out whenever you want, in USDC and the token.`,
    action: 'take_out',
  }
  return null
}
