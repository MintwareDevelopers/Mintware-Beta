import { PolicySchema, appraiserRegistration, ENGINE, HOOK, type Policy } from './policy'
import { valueToTick, type AppraisalReport } from './report'
import type { AppraisalSnapshot } from './state'
export type Step = { tick: number; earliestAt: number; requiresNewerReport: boolean }
export type Decision = {
  routing: 'auto' | 'ask' | 'escalate'
  mode: 'prepare' | 'none'
  reason: string
  severity: 'info' | 'warn' | 'critical'
  exitDeadline: number
  targetTick?: number
  steps?: Step[]
  question?: string
  recipient?: 'issuer' | 'owner_signer'
}
export function decide(
  snapshot: AppraisalSnapshot,
  input: Policy | null,
  report?: AppraisalReport,
): Decision {
  const exitDeadline = snapshot.observedAt + snapshot.config[4] + snapshot.config[8]
  const result = (
    reason: string,
    routing: Decision['routing'] = 'escalate',
    severity: Decision['severity'] = 'warn',
  ): Decision => ({ mode: 'none', routing, reason, severity, exitDeadline })
  if (snapshot.chainId !== 84532) return result('testnet_required')
  const parsed = PolicySchema.safeParse(input)
  if (!parsed.success) return result('policy_invalid')
  const validatedPolicy = parsed.data
  if (
    snapshot.engine.toLowerCase() !== ENGINE.toLowerCase() ||
    snapshot.hook.toLowerCase() !== HOOK.toLowerCase()
  )
    return result('binding_changed')
  if (snapshot.keeper.toLowerCase() !== validatedPolicy.expectedKeeper.toLowerCase())
    return result('keeper_mismatch')
  if (
    snapshot.pendingConfigEta ||
    snapshot.pendingKeeperEta ||
    !/^0x0{40}$/i.test(snapshot.pendingKeeper)
  )
    return result('pending_timelock')
  if (!snapshot.hasAppraisal) return result('initial_appraisal_requires_owner')
  if (
    snapshot.config.length !== 9 ||
    snapshot.config.some((n) => !Number.isSafeInteger(n) || n < 0) ||
    !snapshot.config[2] ||
    !snapshot.config[3] ||
    !snapshot.config[7] ||
    snapshot.movements.some(
      (m) =>
        !Number.isSafeInteger(m.at) ||
        m.at > snapshot.timestamp ||
        !Number.isSafeInteger(m.move) ||
        m.move < 0,
    )
  )
    return result('invalid_snapshot')
  if (report) {
    if (
      typeof report.valuePerUnit !== 'bigint' ||
      report.valuePerUnit <= 0n ||
      report.currency !== validatedPolicy.currency ||
      report.assetId !== validatedPolicy.assetId ||
      !report.signature ||
      !/^0x[0-9a-f]{64}$/.test(report.sha256) ||
      /^0x0{64}$/.test(report.sha256) ||
      !Number.isSafeInteger(report.valuationDate) ||
      report.valuationDate <= snapshot.observedAt ||
      report.valuationDate > snapshot.timestamp
    )
      return result('invalid_report')
    if (report.valuationDate + snapshot.config[4] < snapshot.timestamp)
      return result('report_already_stale')
    let target: number
    try {
      target = valueToTick(
        report.valuePerUnit,
        snapshot.assetDecimals,
        snapshot.quoteDecimals,
        snapshot.quoteIsCurrency0,
      )
    } catch {
      return result('invalid_report_value')
    }
    const steps: Step[] = []
    const history = [...snapshot.movements]
    let tick = snapshot.appraisalTick
    let time = Math.max(snapshot.timestamp, snapshot.appraisedAt + snapshot.config[3])
    // A zero-move update still refreshes the observation and is cadence constrained.
    do {
      let used = history.filter((m) => m.at > time - 86400).reduce((n, m) => n + m.move, 0)
      if (used >= snapshot.config[7] && tick !== target) {
        time = Math.min(
          ...history.filter((m) => m.at > time - 86400 && m.move > 0).map((m) => m.at + 86400),
        )
        continue
      }
      const move = Math.min(Math.abs(target - tick), snapshot.config[2], snapshot.config[7] - used)
      tick += Math.sign(target - tick) * move
      steps.push({ tick, earliestAt: time, requiresNewerReport: steps.length > 0 })
      history.push({ at: time, move })
      time += snapshot.config[3]
      if (
        time - snapshot.timestamp > validatedPolicy.maxPathSecs + snapshot.config[3] ||
        steps.length > 1000
      )
        return result('path_exceeds_policy_limit')
    } while (tick !== target)
    if (steps.at(-1)!.earliestAt - snapshot.timestamp > validatedPolicy.maxPathSecs)
      return result('path_exceeds_policy_limit')
    return {
      ...result(
        steps[0].earliestAt > snapshot.timestamp
          ? 'wait_until_scheduled'
          : steps.length > 1
          ? 'stepped_path'
          : 'report_within_caps',
        'ask',
        'info',
      ),
      mode: steps[0].earliestAt <= snapshot.timestamp ? 'prepare' : 'none',
      targetTick: target,
      steps,
    }
  }
  if (!snapshot.oracleReady)
    return result(
      'critical_grace_expired: owner must register the appraiser public key before using a fresh signed valuation; exit valuation unavailable',
      'escalate',
      'critical',
    )
  if (!snapshot.fresh)
    return result(
      'appraisal_stale: trading halted; exits open until exitDeadline; owner must register the appraiser public key before using a fresh signed valuation',
      'escalate',
      'warn',
    )
  if (
    snapshot.observedAt + snapshot.config[4] - snapshot.timestamp <=
    validatedPolicy.warnWindowSecs
  )
    return {
      ...result('valuation_requested', 'ask'),
      question: `Send the valuation dated after ${new Date(
        snapshot.observedAt * 1000,
      ).toISOString()}. ${appraiserRegistration}`,
      recipient: 'issuer',
    }
  return result(
    !snapshot.inSpec ? 'spot_outside_spec_band_trading_restricted' : 'nothing_due',
    'auto',
    'info',
  )
}
