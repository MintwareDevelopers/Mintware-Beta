// The platform's product kinds, each described once. Agents, the OS and pages read these descriptions instead of
// hard-coding a product. Adding a product kind means adding one description here (and its admission rule in the
// agent registry); nothing else needs to know about it.
//
// Every kind is described with the same shapes: what it is, its states, the checks agents run on it, and the
// actions on it with who is allowed to take each one. Pure data: safe to import from server and client code.

/** Who may take an action on chain.
 *  - anyone: the contract lets any address call it (an agent may run it within limits).
 *  - our_seat: only a Mintware-held role may call it (an agent prepares it; an operator approves; Privy signs).
 *  - their_role: someone else holds the role, such as an issuer, a team or a holder (an agent reminds them). */
export type Authority = 'anyone' | 'our_seat' | 'their_role'

export type KindAction = {
  /** The contract function. */
  fn: string
  /** What it does, in plain words. */
  does: string
  who: Authority
  /** For our_seat and their_role: which role holds it. */
  role?: string
  /** The keeper agent may send this itself. Only for `anyone` actions that take no arguments. */
  keeper?: true
}

export type ProductKind = {
  kind: string
  noun: string
  plain: string
  states: readonly string[]
  /** Agent checks that may run on this kind. The registry refuses any other. */
  skills: readonly string[]
  actions: readonly KindAction[]
}

export const PRODUCT_KINDS = {
  engine: {
    kind: 'engine',
    noun: 'Market',
    plain: 'A shared market engine: people add and take out at any time, and trading fees go back to everyone in it.',
    states: ['live', 'paused'],
    skills: ['ops', 'monitor', 'credit', 'servicing'],
    actions: [
      { fn: 'harvest', does: 'Collects trading fees into the market', who: 'anyone' },
      { fn: 'recenter', does: 'Moves the position back around the current price', who: 'anyone' },
      { fn: 'claimFees', does: 'Sends the protocol’s fee share out', who: 'anyone' },
      { fn: 'deployLiquidity', does: 'Puts idle money into the pool', who: 'our_seat', role: 'owner or keeper' },
      { fn: 'allocateIdle', does: 'Moves idle money to its lending venue', who: 'our_seat', role: 'owner' },
    ],
  },
  rwa: {
    kind: 'rwa',
    noun: 'Property market',
    plain: 'A market for an approved real-world asset, priced from a dated appraisal, open only to approved wallets.',
    states: ['live', 'appraisal due', 'paused'],
    skills: ['appraisal', 'servicing'],
    actions: [
      { fn: 'postAppraisal', does: 'Posts a new signed appraisal', who: 'our_seat', role: 'appraisal keeper' },
      { fn: 'fulfillRedeem', does: 'Pays out a holder’s redemption request', who: 'their_role', role: 'issuer' },
    ],
  },
  opening: {
    kind: 'opening',
    noun: 'Opening',
    plain: 'A team puts up its token at a named price and the community pairs USDC up to a cap. It opens if it reaches its minimum by the closing date; otherwise everyone gets their money back.',
    states: ['created', 'committed', 'pairing', 'opened', 'missed'],
    skills: ['deadlines'],
    actions: [
      { fn: 'pair', does: 'Pairs USDC alongside the team’s token', who: 'their_role', role: 'backer' },
      { fn: 'close', does: 'Ends pairing: opens the market, or switches to refunds if the minimum wasn’t reached', who: 'anyone', keeper: true },
      { fn: 'abandon', does: 'Switches to refunds if nobody has opened it 14 days after closing', who: 'anyone', keeper: true },
      { fn: 'claim', does: 'Collects a backer’s market shares, or their refund', who: 'their_role', role: 'backer' },
      { fn: 'claimTeam', does: 'Collects the team’s shares once the lock ends, or its refund', who: 'their_role', role: 'team' },
    ],
  },
  card_fixture: {
    kind: 'card_fixture',
    noun: 'Card program (test)',
    plain: 'Test balances for the card program. No real card or gateway is deployed.',
    states: ['fixture'],
    skills: ['cardops'],
    actions: [
      { fn: 'refillBuffer', does: 'Refills a member’s card balance from their Earn shares', who: 'our_seat', role: 'relayer' },
    ],
  },
} as const satisfies Record<string, ProductKind>

export type KindId = keyof typeof PRODUCT_KINDS
export const KIND_IDS = Object.keys(PRODUCT_KINDS) as [KindId, ...KindId[]]
export const productKind = (kind: KindId): ProductKind => PRODUCT_KINDS[kind]

/** An action the keeper may send for this kind, or null. Anything not anyone-callable is never keeper work. */
export function keeperAction(kind: KindId, fn: string): KindAction | null {
  const a = (PRODUCT_KINDS[kind].actions as readonly KindAction[]).find((x) => x.fn === fn)
  return a && a.keeper && a.who === 'anyone' ? a : null
}
