import { keccak256, toBytes, zeroAddress } from 'viem'
import { bufferTargetAtomic } from '@/lib/cards/bufferSizing'
import { refillPlan, checkRefillRate } from '@/lib/cards/bufferPolicy'
import { computeSweepAtomic } from '@/lib/cards/sweep'
import { computeDemandStats, blendToward } from '@/lib/cards/bufferTuning'
import { digest } from '../ops/store'
import { PolicySchema, type Policy } from './policy'
import { SnapshotSchema, assetShares, redeemAssets, type Snapshot } from './state'
export type Decision = {
  action: 'none' | 'refill' | 'sweep' | 'retune'
  routing: 'auto' | 'ask' | 'escalate'
  reason: string
  target: string
  amount: string
  shares: string
  id: `0x${string}`
  resetAt: number
  question?: string
  sizing?: { mean: string; stdev: string; tunedThrough: number }
}
/** A single record-only tuning pass precedes any money movement on a later snapshot. */
export function decide(input: unknown, config: unknown): Decision {
  const parsed = SnapshotSchema.safeParse(input)
  const policy = PolicySchema.safeParse(config)
  const id = keccak256(toBytes(digest({ input, config })))
  const result = (
    reason: string,
    routing: Decision['routing'] = 'escalate',
    target = '0',
  ): Decision => ({
    action: 'none',
    routing,
    reason,
    target,
    amount: '0',
    shares: '0',
    id,
    resetAt: parsed.success ? parsed.data.resetAt : 0,
  })
  if (!parsed.success) return result('invalid_snapshot')
  const snapshot = parsed.data
  if (snapshot.chainId !== 84532) return result('testnet_required')
  if (!policy.success) return result('invalid_policy')
  const validatedPolicy = policy.data
  if (
    BigInt(validatedPolicy.dailyAmountCap) > BigInt(snapshot.userCap) ||
    BigInt(validatedPolicy.dailyAmountCap) > BigInt(snapshot.globalCap)
  )
    return result('policy_exceeds_contract_caps')
  if (snapshot.gatewayPaused || snapshot.vaultPaused) return result('paused')
  if (snapshot.buffer === zeroAddress) return result('destination_unset')
  if (snapshot.proposed !== zeroAddress || BigInt(snapshot.eta) !== 0n)
    return result('destination_pending')
  if (
    snapshot.buffer !== snapshot.context.expectedDestination ||
    snapshot.destination !== snapshot.buffer ||
    snapshot.buffer !== snapshot.context.member
  )
    return result('destination_mismatch')
  if (!snapshot.relayerAuthorized) return result('relayer_missing')
  const delta = BigInt(snapshot.balance) - BigInt(snapshot.context.dbBalance)
  if ((delta < 0n ? -delta : delta) > BigInt(validatedPolicy.balanceTolerance))
    return result('balance_mismatch')
  if (
    BigInt(snapshot.liquid) !== BigInt(snapshot.vaultCash) + BigInt(snapshot.adapterLiquid) ||
    BigInt(snapshot.earnAssets) !== redeemAssets(BigInt(snapshot.shares), snapshot) ||
    snapshot.context.tunedThrough > snapshot.timestamp ||
    snapshot.context.settled.some((x) => x.at > snapshot.timestamp)
  )
    return result('inconsistent_snapshot')
  const remaining = (cap: string, used: string) =>
    BigInt(cap) > BigInt(used) ? BigInt(cap) - BigInt(used) : 0n
  if (
    BigInt(snapshot.userRemaining) !== remaining(snapshot.userCap, snapshot.userUsed) ||
    BigInt(snapshot.globalRemaining) !== remaining(snapshot.globalCap, snapshot.globalUsed) ||
    snapshot.resetAt !== (Math.floor(snapshot.timestamp / 86400) + 1) * 86400
  )
    return result('inconsistent_caps')
  if (!BigInt(snapshot.userRemaining) || !BigInt(snapshot.globalRemaining))
    return result('cap_exhausted')
  const sizing = {
    meanDemandLeadTimeAtomic: BigInt(snapshot.context.sizing.mean),
    demandStdevAtomic: BigInt(snapshot.context.sizing.stdev),
    sigmaPeriodSecs: snapshot.context.sizing.sigmaPeriodSecs,
    leadTimeSecs: snapshot.context.sizing.leadTimeSecs,
    serviceLevelBps: validatedPolicy.serviceLevelBps,
  }
  const stats = computeDemandStats({
    swipes: snapshot.context.settled.map((x) => ({ amountAtomic: BigInt(x.amount), atSecs: x.at })),
    nowSecs: snapshot.timestamp,
    observationWindowSecs: validatedPolicy.windowSecs,
    ...sizing,
  })
  const short = stats.sampleCount < validatedPolicy.minSamples
  const target = short ? BigInt(validatedPolicy.defaultTarget) : bufferTargetAtomic(sizing)
  const recent = snapshot.context.settled
    .filter((x) => x.at > snapshot.timestamp - sizing.leadTimeSecs)
    .reduce((sum, x) => sum + BigInt(x.amount), 0n)
  const p99 = bufferTargetAtomic({ ...sizing, serviceLevelBps: 9900 })
  if (
    recent >
    ((short ? BigInt(validatedPolicy.defaultTarget) : p99) * BigInt(validatedPolicy.anomalyBps)) /
      10000n
  )
    return result('spend_anomaly')
  if (short)
    return {
      ...result('short_history', 'ask', String(target)),
      question:
        'Org admin: is the default card buffer suitable for this member’s expected spending?',
    }
  if (
    snapshot.context.settled.filter(
      (x) =>
        x.at > snapshot.context.tunedThrough &&
        x.at >= snapshot.timestamp - validatedPolicy.windowSecs,
    ).length >= validatedPolicy.retuneSettles
  ) {
    const mean = blendToward(
      sizing.meanDemandLeadTimeAtomic,
      stats.meanLeadtimeAtomic,
      validatedPolicy.alphaBps,
    )
    const stdev = blendToward(
      sizing.demandStdevAtomic,
      stats.demandStdevAtomic,
      validatedPolicy.alphaBps,
    )
    return {
      ...result(
        'new_settled_spend',
        'auto',
        String(
          bufferTargetAtomic({
            ...sizing,
            meanDemandLeadTimeAtomic: mean,
            demandStdevAtomic: stdev,
          }),
        ),
      ),
      action: 'retune',
      sizing: { mean: String(mean), stdev: String(stdev), tunedThrough: snapshot.timestamp },
    }
  }
  const balance = BigInt(snapshot.balance)
  const min = BigInt(validatedPolicy.minMovement)
  if (balance * 10000n < target * BigInt(validatedPolicy.lowBps)) {
    if (snapshot.refillsToday >= validatedPolicy.maxRefillsPerDay)
      return result('refill_count_exhausted')
    const plan = refillPlan({
      bufferBalanceAtomic: balance,
      targetAtomic: target,
      minRefillAtomic: min,
    })
    if (!plan.shouldRefill) return result('below_minimum', 'auto', String(target))
    const rate = checkRefillRate(
      {
        windowStartSecs: snapshot.resetAt - 86400,
        refilledInWindowAtomic: BigInt(snapshot.userUsed),
      },
      plan.refillAmountAtomic,
      { capAtomic: BigInt(validatedPolicy.dailyAmountCap), windowSecs: 86400 },
      snapshot.timestamp,
    )
    // Conservative policy: no partial refills, including contract share-conversion rounding.
    if (
      !rate.allowed ||
      rate.breakerTripped ||
      plan.refillAmountAtomic > BigInt(snapshot.userRemaining) ||
      plan.refillAmountAtomic > BigInt(snapshot.globalRemaining)
    )
      return result('refill_exceeds_cap')
    const shares = assetShares(plan.refillAmountAtomic, snapshot)
    const assets = redeemAssets(shares, snapshot)
    if (!shares || assets < min || shares > BigInt(snapshot.shares))
      return result('insufficient_shares')
    if (BigInt(snapshot.liquid) < assets + BigInt(validatedPolicy.liquidityFloor))
      return result('earn_illiquid')
    return {
      ...result('below_low_watermark', 'auto', String(target)),
      action: 'refill',
      amount: String(assets),
      shares: String(shares),
    }
  }
  if (balance * 10000n > target * BigInt(validatedPolicy.highBps)) {
    const assets = computeSweepAtomic({
      availableAtomic: balance,
      targetAtomic: target,
      minSweepAtomic: min,
    })
    if (assets > 0n)
      return {
        ...result('above_high_watermark', 'auto', String(target)),
        action: 'sweep',
        amount: String(assets),
        shares: String(assetShares(assets, snapshot)),
      }
  }
  return result('within_band', 'auto', String(target))
}
export function authorize(snapshot: Snapshot, validatedPolicy: Policy, d: Decision) {
  if (JSON.stringify(decide(snapshot, validatedPolicy)) !== JSON.stringify(d))
    throw Error('decision_not_authorized')
}
