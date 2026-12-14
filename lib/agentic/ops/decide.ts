import { venueDecisions } from './venues'
import { keeperPolicyViolation, keeperViolation } from './keeper'
import { agenticChains } from '../chains'
import { marketAdmissions } from '../admissions'
import { PolicySchema, type Policy } from './policy'
import { SnapshotSchema, type OpsSnapshot } from './state'
import { Q96, sqrt, sqrtAtTick, liquidity, amounts, quoteValue, min, max } from './math'
export type Decision = {
  action: 'rebalance_venues' | 'harvest' | 'recenter' | 'recallIdle' | 'allocateIdle' | 'deployLiquidity' | 'none'
  mode: 'execute' | 'prepare' | 'none'
  routing: 'auto' | 'ask' | 'escalate'
  reason: string
  params: (string | boolean)[]
  evidence: Record<string, unknown>
}
export const refuse = (reason: string): Decision => ({
  action: 'none',
  mode: 'none',
  routing: 'escalate',
  reason,
  params: [],
  evidence: {},
})
export function value(snapshot: OpsSnapshot, i: number, raw: bigint) {
  return snapshot.marks
    ? quoteValue(
        raw,
        snapshot.balances[i].decimals,
        snapshot.balances[snapshot.quoteIndex].decimals,
        BigInt(snapshot.marks[i]),
      )
    : 0n
}
export function idleShare(snapshot: OpsSnapshot) {
  if (!snapshot.nav || !BigInt(snapshot.nav) || !snapshot.marks) return null
  return String(
    (snapshot.balances.reduce(
      (sum, b, i) => sum + value(snapshot, i, BigInt(b.engine) + BigInt(b.idle)),
      0n,
    ) *
      10000n) /
      BigInt(snapshot.nav),
  )
}
/** No model, I/O, clock, randomness, or floating-point monetary calculations. */
export function decide(input: OpsSnapshot, policy: Policy | null, depthBudget?: bigint): Decision[] {
  const parsed = SnapshotSchema.safeParse(input)
  const parsedPolicy = PolicySchema.safeParse(policy)
  if (!parsed.success) return [refuse('invalid_snapshot')]
  const snapshot = parsed.data
  const chain = agenticChains[snapshot.chainId]
  const trust = chain?.marketTrust
  const deny = (reason: string): Decision => ({
    ...refuse(reason),
    evidence: {
      block: snapshot.block,
      blockHash: snapshot.blockHash,
      codeHash: snapshot.codeHash,
      owner: snapshot.owner,
      admitted: snapshot.admitted,
      activated: snapshot.activated,
      paused: snapshot.paused,
      sequencerHealthy: snapshot.sequencerHealthy,
      errors: snapshot.errors,
      spotQuote: snapshot.spotQuote,
      markQuote: snapshot.markQuote,
      bandBps: snapshot.bandBps,
      criticalAlerts: snapshot.criticalAlerts,
    },
  })
  if (chain?.kind !== 'testnet') return [deny('testnet_required')]
  if (!parsedPolicy.success) return [deny('policy_missing_or_invalid')]
  policy = parsedPolicy.data
  if (keeperPolicyViolation(snapshot, policy)) return [deny('keeper_policy_looser_than_chain')]
  if (
    !marketAdmissions[snapshot.chainId]?.some(
      (a) => a.kind === 'hookless' && a.engine.toLowerCase() === snapshot.engine.toLowerCase(),
    ) ||
    !snapshot.admitted
  )
    return [deny('engine_not_admitted')]
  if (!trust?.codeHashes.includes(snapshot.codeHash)) return [deny('code_hash_changed')]
  if (snapshot.owner.toLowerCase() !== trust.owner.toLowerCase()) return [deny('owner_changed')]
  if (snapshot.paused || !snapshot.activated)
    return [deny(snapshot.paused ? 'engine_paused' : 'engine_inactive')]
  if (!snapshot.sequencerHealthy) return [deny('sequencer_unavailable')]
  if (
    !snapshot.marks ||
    snapshot.marks.some((m) => BigInt(m) <= 0n) ||
    snapshot.errors.length ||
    snapshot.nav === null
  )
    return [deny(snapshot.errors[0] ?? 'mark_or_nav_unavailable')]
  const spot = BigInt(snapshot.spotQuote)
  const mark = BigInt(snapshot.markQuote)
  if (
    !mark ||
    !spot ||
    (spot > mark ? spot - mark : mark - spot) > (mark * BigInt(snapshot.bandBps)) / 10000n
  )
    return [deny('pool_mark_deviation')]
  if (snapshot.criticalAlerts.length)
    return [deny(`monitor_critical:${snapshot.criticalAlerts.join(',')}`)]
  const venueActions = venueDecisions(snapshot.venueAdapters ?? [], policy)
  if (venueActions.length) return venueActions.slice(0, policy.maxActionsPerCycle)
  const result: Decision[] = []
  const evidence = {
    block: snapshot.block,
    blockHash: snapshot.blockHash,
    policyVersion: policy.version,
    idleShareBps: idleShare(snapshot),
  }
  const add = (
    action: Decision['action'],
    mode: Decision['mode'],
    reason: string,
    params: (string | boolean)[] = [],
    routing: Decision['routing'] = 'auto',
  ) => result.push({ action, mode, routing, reason, params, evidence })
  const tolerance = BigInt(10000 - policy.liquidityToleranceBps)
  const atEdge =
    snapshot.tick <= snapshot.tickLower + snapshot.edgeTicks ||
    snapshot.tick >= snapshot.tickUpper - snapshot.edgeTicks
  if (atEdge && BigInt(snapshot.liquidity) > 0n) {
    if (BigInt(snapshot.timestamp) < BigInt(snapshot.lastRecenterAt) + BigInt(snapshot.cooldown))
      add('none', 'none', 'recenter_cooldown_pending')
    else {
      const lower =
        Math.floor(snapshot.tick / snapshot.tickSpacing) * snapshot.tickSpacing -
        Math.floor((snapshot.tickUpper - snapshot.tickLower) / 2 / snapshot.tickSpacing) *
          snapshot.tickSpacing
      if (
        lower < -887272 ||
        lower + snapshot.tickUpper - snapshot.tickLower > 887272 ||
        Math.abs(lower - snapshot.tickLower) > snapshot.maxRecenterTickMove
      )
        return [deny('recenter_move_exceeds_bound')]
      const price = BigInt(snapshot.sqrtPriceX96)
      const old = amounts(
        price,
        sqrtAtTick(snapshot.tickLower),
        sqrtAtTick(snapshot.tickUpper),
        BigInt(snapshot.liquidity),
      )
      const available = old // Lifecycle module reuses only the withdrawn position principal.
      if (lower === snapshot.tickLower) return [deny('recenter_range_unchanged')]
      const recenterLiquidity =
        (liquidity(
          price,
          sqrtAtTick(lower),
          sqrtAtTick(lower + snapshot.tickUpper - snapshot.tickLower),
          available[0],
          available[1],
        ) *
          tolerance) /
        10000n
      // Fully one-sided positions may not be recenterable without a swap. Request the
      // contract's minimum positive liquidity; simulation must refuse an impossible move.
      add('recenter', 'execute', 'range_edge_and_cooldown_passed', [
        String(max(1n, recenterLiquidity)),
      ])
      // Range-changing actions require a fresh snapshot before preparing a deployment.
      return result
    }
  }
  if (!snapshot.fees)
    add('none', 'none', 'What are the harvestable token amounts at this snapshot block?', [], 'ask')
  else if (
    snapshot.fees.reduce((v, f, i) => v + value(snapshot, i, BigInt(f)), 0n) >=
      BigInt(policy.harvestThresholdQuote) &&
    snapshot.fees.some((f) => BigInt(f) > 0n)
  )
    add('harvest', 'execute', 'fees_above_threshold')
  const nav = BigInt(snapshot.nav)
  const target = (nav * BigInt(policy.targetIdleBps)) / 10000n
  const raw = snapshot.balances.map((b) => BigInt(b.engine))
  const adapter = snapshot.balances.map((b) => BigInt(b.idle))
  const cash = raw.reduce((v, a, i) => v + value(snapshot, i, a), 0n)
  const idle = adapter.reduce((v, a, i) => v + value(snapshot, i, a), cash)
  if (snapshot.withdrawalsPending && cash < target && idle > cash) {
    const need = min(target - cash, idle - cash)
    add(
      'recallIdle',
      'execute',
      'exit_cash_below_target',
      adapter.map((a) => String((a * need) / (idle - cash))),
    )
  } else if (
    !snapshot.withdrawalsPending &&
    idle > target &&
    idle - target >= BigInt(policy.minimumDeployQuote) &&
    (!atEdge || BigInt(snapshot.liquidity) === 0n)
  ) {
    const budget = depthBudget === undefined ? idle - target : min(idle - target, depthBudget)
    if (depthBudget !== undefined && (budget < BigInt(policy.minimumDeployQuote) || cash > budget)) return [deny('rebalance_swap_exceeds_slippage')]
    const depthFailure = (): Decision[] => {
      if (depthBudget !== undefined) return [deny('rebalance_swap_exceeds_slippage')]
      let low = max(cash, BigInt(policy!.minimumDeployQuote)), high = budget - 1n
      let best: Decision[] | undefined, fitting = 0n
      // Exact quote-atomic binary search, bounded even for uint256 inputs. The same
      // candidate path below supplies quotes and keeper checks at every probe.
      for (let n = 0; low <= high && n < 256; n++) {
        const mid = (low + high) / 2n
        const candidate = decide(input, policy, mid)
        if (candidate.some(d => d.action === 'deployLiquidity' && d.mode !== 'none')) {
          best = candidate; fitting = mid; low = mid + 1n
        } else if (candidate.some(d => ['deploy_below_minimum','deploy_swap_too_small','deploy_liquidity_too_small'].includes(d.reason))) low = mid + 1n
        else high = mid - 1n
      }
      const detail = {proposedQuote:String(budget), fittingQuote:String(fitting), depthShortfallQuote:String(budget-fitting), quoteDecimals:snapshot.balances[snapshot.quoteIndex].decimals}
      return best ? best.map(d => ({...d,evidence:{...d.evidence,...detail}})) : [{...deny('rebalance_swap_exceeds_slippage'),evidence:{...evidence,...detail}}]
    }
    if (cash > budget)
      add('allocateIdle', 'prepare', 'retain_exit_reserve_in_adapters', raw.map(String))
    else {
      const recall = adapter.map((a) => (a * (budget - cash)) / (idle - cash || 1n))
      let [x, y] = raw.map((v, i) => v + recall[i])
      if (value(snapshot, 0, x) + value(snapshot, 1, y) < BigInt(policy.minimumDeployQuote))
        return [deny('deploy_below_minimum')]
      const price = BigInt(snapshot.sqrtPriceX96)
      const a = sqrtAtTick(snapshot.tickLower)
      const b = sqrtAtTick(snapshot.tickUpper)
      const [r0, r1] = amounts(price, a, b, 1n << 128n)
      const q192 = Q96 * Q96
      const rate = price * price
      const zeroForOne = x * r1 > y * r0
      const fee = BigInt(1000000 - snapshot.fee)
      const excess = zeroForOne ? x * r1 - y * r0 : y * r0 - x * r1
      const amountIn = zeroForOne
        ? (excess * q192 * 1000000n) / (r1 * q192 * 1000000n + r0 * rate * fee)
        : (excess * rate * 1000000n) / (r0 * rate * 1000000n + r1 * q192 * fee)
      const expected = zeroForOne
        ? (amountIn * rate * fee) / q192 / 1000000n
        : (amountIn * q192 * fee) / rate / 1000000n
      // A spot-rate quote ignores price impact. Reject swaps that exhaust the current
      // depth inside the slippage band; exact pinned simulation remains authoritative
      // across initialized ticks (liquidity can change at each crossing).
      if (amountIn && snapshot.poolLiquidity !== undefined) {
        const depth = BigInt(snapshot.poolLiquidity)
        const net = (amountIn * fee) / 1000000n
        if (!depth || !net) return depthFailure()
        const next = zeroForOne
          ? (depth * Q96 * price + depth * Q96 + net * price - 1n) / (depth * Q96 + net * price)
          : price + (net * Q96) / depth
        const output = zeroForOne
          ? (depth * (price - next)) / Q96
          : (depth * Q96 * (next - price)) / next / price
        const bound = sqrt(
          (rate *
            BigInt(zeroForOne ? 10000 - policy.swapSlippageBps : 10000 + policy.swapSlippageBps)) /
            10000n,
        )
        if (
          (zeroForOne ? next < bound : next > bound) ||
          output < (expected * BigInt(10000 - policy.swapSlippageBps)) / 10000n
        ) {
          return depthFailure()
        }
      }
      const minOut = (expected * BigInt(10000 - policy.swapSlippageBps)) / 10000n
      const limit = amountIn
        ? sqrt(
            (rate *
              BigInt(
                zeroForOne ? 10000 - policy.swapSlippageBps : 10000 + policy.swapSlippageBps,
              )) /
              10000n,
          )
        : 0n
      if (amountIn && (!minOut || limit <= sqrtAtTick(-887272) || limit >= sqrtAtTick(887272)))
        add('none', 'none', 'deploy_swap_too_small')
      else {
        if (zeroForOne) {
          x -= amountIn
          y += minOut
        } else {
          y -= amountIn
          x += minOut
        }
        const estimate = min(liquidity(price, a, b, x, y), liquidity(limit || price, a, b, x, y))
        const minLiquidity = (estimate * tolerance) / 10000n
        if (!minLiquidity) add('none', 'none', 'deploy_liquidity_too_small')
        else
          add(
            'deployLiquidity',
            'prepare',
            BigInt(snapshot.lastRecenterAt) > 0n
              ? 'post_recenter_idle_excess'
              : 'idle_above_exit_target',
            [
              ...recall.map(String),
              zeroForOne,
              String(amountIn),
              String(amountIn ? minOut : 0n),
              String(limit),
              String(minLiquidity),
            ],
          )
      }
    }
  }
  let actions = 0
  return (
    result.length
      ? result
      : [
          {
            action: 'none',
            mode: 'none',
            routing: 'auto',
            reason: 'nothing_due',
            params: [],
            evidence,
          } as Decision,
        ]
  ).map((d) => { const reason = keeperViolation(snapshot, policy!, d); return reason ? deny(reason) : d })
    .filter((d) => d.mode === 'none' || ++actions <= policy!.maxActionsPerCycle)
}
