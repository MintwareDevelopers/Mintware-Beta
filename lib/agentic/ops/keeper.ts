import { keccak256, toHex, type Hex } from 'viem'
import { digest } from './store'
import type { OpsSnapshot } from './state'
import type { Decision } from './decide'
import type { Policy } from './policy'

export const decisionRecord = (s: OpsSnapshot, p: Policy, d: Decision) => ({
  snapshotHash: digest(s), policyHash: digest(p), decision: d,
})
export const decisionHash = (s: OpsSnapshot, p: Policy, d: Decision): Hex =>
  `0x${digest(decisionRecord(s, p, d))}`
export const reasonCode = (d: Decision) => keccak256(toHex(d.reason))
export const activeKeeper = (s: OpsSnapshot) =>
  !!s.keeper && !/^0x0{40}$/i.test(s.keeper.address)
const ceil = (a: bigint, b: bigint) => (a + b - 1n) / b
export function keeperPolicyViolation(s: OpsSnapshot, p: Policy) {
  if (!activeKeeper(s)) return false
  const k = s.keeper!
  return p.swapSlippageBps > k.slippageBps || p.targetIdleBps < k.reserveBps ||
    (p.keeperMaxActionQuote !== undefined && BigInt(p.keeperMaxActionQuote) > BigInt(k.actionQuote)) ||
    (p.keeperMaxPeriodQuote !== undefined && BigInt(p.keeperMaxPeriodQuote) > BigInt(k.periodQuote)) ||
    (p.keeperMinInterval !== undefined && p.keeperMinInterval < Math.max(60, k.interval))
}
/** Conservative preflight mirrors the on-chain envelope. Pinned and latest eth_call remain mandatory:
 * snapshot adapter NAV can exceed immediately recallable assets, so simulation checks the final reserve. */
export function keeperViolation(s: OpsSnapshot, p: Policy, d: Decision): string | null {
  if (!activeKeeper(s) || !['allocateIdle', 'deployLiquidity'].includes(d.action)) return null
  const k = s.keeper!
  if (keeperPolicyViolation(s,p)) return 'keeper_policy_looser_than_chain'
  const [a,b,side,input,minOut] = d.params
  const raw = [BigInt(String(a)), BigInt(String(b))]
  const amountIn = d.action === 'deployLiquidity' ? BigInt(String(input)) : 0n
  if (d.action === 'deployLiquidity') {
    for (let i=0;i<2;i++) raw[i] += BigInt(s.balances[i].engine)
    raw[side ? 0 : 1] += amountIn
  }
  const scale = (i: number) => 10n ** BigInt(18+s.balances[i].decimals-s.balances[s.quoteIndex].decimals)
  const value = (i: number, n: bigint) => ceil(n*BigInt(s.marks![i]),scale(i))
  const envelope = value(0,raw[0])+value(1,raw[1])
  if (envelope > BigInt(p.keeperMaxActionQuote ?? k.actionQuote)) return 'keeper_action_limit'
  if (envelope+BigInt(k.rollingQuote) > BigInt(p.keeperMaxPeriodQuote ?? k.periodQuote)) return 'keeper_period_limit'
  if (BigInt(k.last) && BigInt(s.timestamp) < BigInt(k.last)+BigInt(p.keeperMinInterval ?? Math.max(60,k.interval)))
    return 'keeper_cooldown'
  if (amountIn) {
    const i=side?0:1, o=1-i
    const output=ceil(value(i,amountIn)*scale(o),BigInt(s.marks![o]))
    if (BigInt(String(minOut)) < ceil(output*BigInt(10000-k.slippageBps),10000n)) return 'keeper_slippage'
  }
  // The entire LP envelope may be spent. This bound intentionally errs toward escalation.
  if (d.action === 'deployLiquidity') {
    const idle=s.balances.reduce((sum,b,i)=>sum+(BigInt(b.engine)+BigInt(b.idle))*BigInt(s.marks![i])/scale(i),0n)
    const required=ceil(BigInt(s.nav!)*BigInt(k.reserveBps),10000n)
    if (idle < envelope+required) return 'keeper_reserve'
  }
  return null
}
