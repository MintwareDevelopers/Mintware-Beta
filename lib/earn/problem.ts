// Turns a wallet, network or contract error into the three things a person needs: where their money is, what
// happened, and what to do. `sent` = a transaction was mined and failed, so the network kept its fee.
import { parseAbi } from 'viem'

export const ENGINE_ERRORS = parseAbi([
  'error PoolMarkDeviationExceeded()', 'error StaleMark()', 'error ExitMarkUnavailable()', 'error EnforcedPause()',
  'error PrincipalCapExceeded()', 'error ReserveCapExceeded()', 'error PositionCapExceeded()', 'error ZeroShares()',
  'error InitialContributionTooSmall()', 'error ExitMinimumNotMet()', 'error InsufficientLiquidity()',
  'error AdapterNavUnavailable(address adapter)', 'error NotActivated()', 'error ZeroAmount()',
])

/** The transaction was included in a block and reverted: nothing moved except the network fee. */
export class RevertedError extends Error { constructor() { super('reverted'); this.name = 'RevertedError' } }

export type ProblemKind = 'declined' | 'late' | 'reverted' | 'gas' | 'price' | 'paused' | 'full' | 'small' | 'offline' | 'wallet' | 'lender' | 'wait' | 'unknown'
export type Problem = { kind: ProblemKind; title: string; money: string; note: string; body: string }

function chain(e: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  let cur = e as Record<string, unknown> | undefined
  while (cur && typeof cur === 'object' && out.length < 12) { out.push(cur); cur = cur.cause as Record<string, unknown> | undefined }
  return out
}
const STILL = 'Still with you'
const NOT_SENT = 'Nothing was sent'

export function problemKind(e: unknown): ProblemKind {
  const links = chain(e)
  const has = (f: (x: Record<string, unknown>) => boolean) => links.some(f)
  const text = links.map((x) => `${String(x.name ?? '')} ${String(x.shortMessage ?? '')} ${String(x.message ?? '')} ${String((x.data as { errorName?: string } | undefined)?.errorName ?? '')}`).join(' ')
  if (has((x) => x.name === 'RevertedError')) return 'reverted'
  if (has((x) => x.name === 'WaitForTransactionReceiptTimeoutError')) return 'late'
  if (has((x) => x.code === 4001 || x.code === 'ACTION_REJECTED' || x.name === 'UserRejectedRequestError') || /user (rejected|denied)|rejected the request/i.test(text)) return 'declined'
  if (/insufficient funds|exceeds the balance of the account/i.test(text)) return 'gas'
  if (/PoolMarkDeviationExceeded|StaleMark|ExitMarkUnavailable|ExitMinimumNotMet/.test(text)) return 'price'
  if (/AdapterNavUnavailable/.test(text)) return 'lender'
  if (/Mint timelock exceeded/i.test(text)) return 'wait'
  if (/EnforcedPause/.test(text)) return 'paused'
  if (/CapExceeded/.test(text)) return 'full'
  if (/ZeroShares|InitialContributionTooSmall|ZeroAmount|too small/.test(text)) return 'small'
  if (/No connected wallet/i.test(text)) return 'wallet'
  if (/Failed to fetch|HTTP request failed|NetworkError|timed? ?out/i.test(text)) return 'offline'
  return 'unknown'
}

export function describeProblem(e: unknown): Problem {
  const kind = problemKind(e)
  switch (kind) {
    case 'declined': return { kind, title: 'You said no', money: STILL, note: NOT_SENT, body: 'That’s fine. If it was a mistake, you can try again.' }
    case 'reverted': return { kind, title: 'It didn’t go through', money: STILL, note: 'The network kept its small fee', body: 'The numbers changed while it was being sent, so it was stopped. The network charges its fee even when that happens.' }
    case 'late': return { kind, title: 'Taking longer than usual', money: 'On its way', note: 'It will either go through or stay with you', body: 'The network is slow. Please don’t send it again. You can close this page and check later.' }
    case 'gas': return { kind, title: 'You need a little network money', money: STILL, note: NOT_SENT, body: 'Every move costs a small network fee, paid in test ETH. It’s free to get.' }
    case 'price': return { kind, title: 'Prices don’t agree right now', money: STILL, note: NOT_SENT, body: 'The market’s price is too far from the outside price, so it won’t go ahead. Try again in a few minutes.' }
    case 'paused': return { kind, title: 'Paused while we check', money: STILL, note: NOT_SENT, body: 'No new money can go in for now. People who are already earning can still take theirs out.' }
    case 'full': return { kind, title: 'This market is full', money: STILL, note: NOT_SENT, body: 'It has a limit on how much it can hold. Try a smaller amount.' }
    case 'small': return { kind, title: 'That’s too small', money: STILL, note: NOT_SENT, body: 'Try a larger amount.' }
    case 'offline': return { kind, title: 'We can’t reach the network', money: STILL, note: NOT_SENT, body: 'Check your connection and try again.' }
    case 'wallet': return { kind, title: 'Your wallet isn’t connected', money: STILL, note: NOT_SENT, body: 'Connect it again, then try once more.' }
    case 'lender': return { kind, title: 'The lender isn’t answering', money: 'Where it was', note: NOT_SENT, body: 'This market lends money through another service, and we can’t read it right now. Nobody can put in or take out until it answers. Try again later.' }
    case 'wait': return { kind, title: 'You’ve just had some', money: STILL, note: NOT_SENT, body: 'Free test dollars have a wait between uses, up to an hour. Try again later.' }
    default: return { kind, title: 'That didn’t work', money: STILL, note: NOT_SENT, body: 'We couldn’t prepare this. Please try again in a moment.' }
  }
}
