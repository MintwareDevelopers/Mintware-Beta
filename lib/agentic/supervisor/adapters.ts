import { errorClass } from './errors'
import { bandRemedy } from '../ops/band-remedy'
import { SnapshotSchema } from '../ops/state'
import { readRedemption, type RedemptionWatch } from '../redemption/read'
import { redemptionConditions } from '../monitor/redemption'
import { VenuesSchema, venueProblems } from '../ops/venues'
import { FeePolicySchema } from '../ops/fee-policy'
import { ReserveSchema } from '../ops/reserve-policy'
import { z } from 'zod'
import { ContextSchema } from '../cardops/state'
import { erc20Abi, formatUnits, type Address } from 'viem'
import { cycle as ops } from '../ops/cycle'
import { cycle as appraisal } from '../appraisal/cycle'
import { cycle as cardops } from '../cardops/cycle'
import { readMonitor } from '../monitor/read'
import { notices } from '../monitor/checks'
import { rpcClient } from '../ops/state'
import { OpsStore } from '../ops/store'
import { agenticChains, assertLocalForkRpc } from '../chains'
import { fixture } from '@/evals/agentic/cardops/fixtures'
import type { Entry, Skill, Audience } from './registry'
import type { Condition } from './inbox'
export type Result = {
  conditions: Condition[]
  decisions: number
  automatic: number
  idleShareBps?: string | null
  complete: boolean
  reserveReadFailed?: boolean
  reserveFailures?: number
  actionsTaken?: number
  evidence: unknown
}
export const LocalCardSchema = z
  .object({
    gateway: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    vault: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    context: ContextSchema,
  })
  .strict()
export type RunOptions = {
  runtime?: 'serverless'
  deadline?: number
  refresh?: boolean
  credit?: import('../credit/state').Watch[]
  redemptionWatches?: RedemptionWatch[]
  wrappers?: import('../monitor/wrapper').WrapperWatch[]
  fork?: string
  executeLocal?: boolean
  root: string
  localCard?: z.infer<typeof LocalCardSchema>
  /** The shared supervisor journal; the keeper records sends here so every runner sees them. */
  journal?: import('../ops/journal').SupervisorStore
  /** Test seam: the keeper's signer. Production uses the dedicated Privy keeper wallet only. */
  keeperSigner?: () => Promise<import('@/lib/platform/keeper').KeeperSigner>
}
export type Runner = (entry: Entry, skill: Skill, options: RunOptions) => Promise<Result>
export function condition(
  entry: Entry,
  key: string,
  audience: Audience,
  type: Condition['type'],
  title: string,
  evidence: string[],
): Condition {
  return { key, audience, recipient: entry.owners[audience], type, title, evidence }
}
export function normalize(entry: Entry, skill: Skill, raw: Record<string, unknown>): Result {
  const decisions = (raw.decisions ?? []) as {
    routing: string
    reason: string
    question?: string
    recipient?: string
    severity?: string
    evidence?: {depthShortfallQuote?: string; quoteDecimals?: number}
  }[]
  const outcomes = (raw.outcomes ?? []) as { status: string; error?: string }[]
  const bandSnapshot = skill === 'ops' ? SnapshotSchema.safeParse(raw.snapshot) : null
  const remedy = bandSnapshot?.success && decisions.some(d => d.reason === 'pool_mark_deviation') ? bandRemedy(bandSnapshot.data) : null
  const conditions: Condition[] = []
  // Operator remedies carry instructions, never executable calldata.
  const manual = raw.bandRemedy ?? (raw.diagnosis as {bandRemedy?: unknown} | undefined)?.bandRemedy
  if (manual && typeof manual === 'object') conditions.push({
    ...condition(entry, 'band-remedy', 'operations', 'notice', 'Manual step: review the pool band remedy', ['/app/agentic/ops']),
    transaction: { ...manual, executable: false },
  })
  const evidence = [
    `/app/agentic/ops`,
    `docs/agentic/${
      skill === 'appraisal' ? 'appraisal-ops' : skill === 'cardops' ? 'card-ops' : 'ops-first-cycle'
    }.md`,
  ]
  if (skill === 'ops') for (const rawVenue of (raw.snapshot as {venueAdapters?: unknown[]} | undefined)?.venueAdapters ?? []) {
    const venue = VenuesSchema.safeParse(rawVenue)
    if (venue.success) for (const reason of venueProblems(venue.data))
      conditions.push(condition(entry, reason, 'operations', 'escalation', reason.replaceAll('_', ' '), [...evidence, `adapter:${venue.data.address}`]))
  }
  const feePolicy = FeePolicySchema.safeParse((raw.snapshot as { feePolicy?: unknown } | undefined)?.feePolicy)
  const reserveRaw = (raw.snapshot as { reserve?: unknown } | undefined)?.reserve
  const reserve = ReserveSchema.safeParse(reserveRaw)
  const reserveStatus = (raw.snapshot as {reserveStatus?: string} | undefined)?.reserveStatus
  if (skill === 'ops' && reserveStatus === 'none')
    conditions.push(condition(entry, 'reserve-state', 'operations', 'notice', 'No reserve configured for this engine. No action is needed.', evidence))
  else if (skill === 'ops' && reserve.success) {
    const r = reserve.data
    conditions.push(condition(entry, 'reserve-state', 'operations', 'notice',
      `Reserve headroom: ${formatUnits(BigInt(r.headroom), r.quoteDecimals)} quote tokens (${r.quoteAsset}) at current NAV. Mintware capital: ${formatUnits(BigInt(r.value), r.quoteDecimals)}; absolute cap: ${formatUnits(BigInt(r.absoluteCap), r.quoteDecimals)}; ratio cap: ${r.ratioBps / 100}% of other holders' shares. No allocation action is authorized.`,
      [...evidence, `policy:${r.policy}`, `reserve:${r.address}`]))
  } else if (skill === 'ops' && reserveRaw === null)
    conditions.push(condition(entry, 'reserve-state', 'operations', 'notice',
      'Reserve read failed; headroom is unknown. Retry next cadence. No allocation action is authorized.', evidence))
  if (skill === 'ops' && feePolicy.success)
    for (const pending of feePolicy.data.pending)
      for (const audience of ['operations', 'owner_signer'] as const)
        conditions.push(condition(entry, `fee-policy:${pending.param}`, audience, 'notice',
          `Pending trading-fee ${pending.param === 0 ? 'rate' : 'recipient'} change to ${pending.value}; eligible for confirmation at ${new Date(Number(pending.eta) * 1000).toISOString()} (Unix ${pending.eta}). Current terms remain in effect until confirmed.`,
          [...evidence, `policy:${feePolicy.data.address}`]))
  for (const decision of decisions) {
    if (decision.routing === 'auto') continue
    if (skill === 'ops' && conditions.some(c => c.key === decision.reason)) continue
    const role = skill === 'appraisal' ? (decision.recipient === 'owner_signer' ? 'owner_signer' : 'issuer') : skill === 'cardops' ? 'org_admin' : 'operations'
    const type = decision.routing === 'ask' ? 'ask' : 'escalation'
    const titles: Record<string, string> = {
      pool_mark_deviation:
        'Pool price differs too far from the approved mark; deployment is stopped.',
      rebalance_swap_exceeds_slippage:
        'Pool depth cannot support the proposed deployment within the slippage limit.',
    }
    const snapshot = raw.snapshot as {spotQuote?:string;markQuote?:string;bandBps?:number;quoteIndex?:number;balances?:{decimals:number}[];observedAt?:number;config?:number[]} | undefined
    const marketTitle = decision.reason === 'pool_mark_deviation' && snapshot?.spotQuote && snapshot.markQuote && snapshot.balances && snapshot.quoteIndex !== undefined
      ? `Pool price ${formatUnits(BigInt(snapshot.spotQuote),snapshot.balances[snapshot.quoteIndex].decimals)} quote tokens differs from approved mark ${formatUnits(BigInt(snapshot.markQuote),snapshot.balances[snapshot.quoteIndex].decimals)} by more than the ${Number(snapshot.bandBps)/100}% bound; deployment is stopped.`
      : skill === 'appraisal' && decision.reason.startsWith('critical_grace_expired') && snapshot?.observedAt !== undefined && snapshot.config
      ? `Appraisal grace expired at ${new Date((snapshot.observedAt+snapshot.config[4]+snapshot.config[8])*1000).toISOString()}; owner must register the appraiser public key before a fresh signed valuation can be used to prepare a keeper update. Exit valuation is unavailable.` : undefined
    const depthTitle = decision.reason === 'rebalance_swap_exceeds_slippage' && decision.evidence?.depthShortfallQuote !== undefined ? `Pool depth falls short by ${formatUnits(BigInt(decision.evidence.depthShortfallQuote), decision.evidence.quoteDecimals ?? 6)} quote tokens within the slippage bound; no deployment meets the minimum action size.` : undefined
    const title =
      marketTitle ?? depthTitle ??
      decision.question ??
      titles[decision.reason] ??
      (type === 'ask'
        ? `Do you approve the next action for ${decision.reason.replaceAll('_', ' ')}?`
        : `${decision.reason.replaceAll('_', ' ')}`)
    conditions.push(remedy && decision.reason === 'pool_mark_deviation'
      ? {...condition(entry, 'pool_mark_deviation', role, 'prepared', remedy.title, [...evidence, 'docs/agentic/base-band-remedy.md']),
          operatorStep: remedy, expiresAt: remedy.expiresAt}
      : condition(entry, decision.reason.split(':')[0], role, type, title, evidence))
    if (skill === 'appraisal' && decision.severity === 'critical' && role !== 'owner_signer')
      conditions.push(
        condition(
          entry,
          decision.reason.split(':')[0],
          'owner_signer',
          'escalation',
          title,
          evidence,
        ),
      )
  }
  for (const outcome of outcomes)
    if (outcome.error)
      conditions.push(
        condition(
          entry,
          'execution-failed',
          'engineer',
          'escalation',
          `Action stopped: ${outcome.error.split('\n')[0]}`,
          evidence,
        ),
      )
  return {
    conditions,
    reserveReadFailed: skill === 'ops' && reserveRaw === null && reserveStatus !== 'none',
    actionsTaken: outcomes.filter((outcome) => outcome.status === 'sent').length,
    decisions: decisions.length,
    automatic: decisions.filter((decision) => decision.routing === 'auto').length,
    idleShareBps: (raw.measures as { idleShareAfterBps?: string | null } | undefined)
      ?.idleShareAfterBps,
    complete:
      // The depth refusal comes after every safety gate has passed, so the check itself is complete.
      // Counting it as incomplete kept already-resolved alerts open forever.
      !decisions.some((decision) => decision.routing === 'escalate' && decision.reason !== 'rebalance_swap_exceeds_slippage') &&
      !outcomes.some((outcome) => outcome.error) &&
      !(raw.snapshot as { errors?: unknown[] } | undefined)?.errors?.length,
    evidence: raw,
  }
}
export const runSkill: Runner = async (entry, skill, options) => {
  // Ambient tenant configuration can write via the appraisal cycle. Refuse it instead of contacting a DB.
  if (process.env.AGENTIC_MONITOR_TENANT_ID)
    throw Error('supervisor_requires_local_file_mode_unset_monitor_tenant')
  const store = new OpsStore(`${options.root}/skills/${entry.id}/${skill}`, { scratch: options.runtime === 'serverless' })
  const engine = entry.address as Address
  const fork =
    options.fork && entry.chainId === 84532 ? assertLocalForkRpc(options.fork) : undefined
  if (entry.id === 'wrapped-market') {
    if (fork || options.executeLocal) throw Error('wrapped_market_watch_read_only')
    const { runWrappedMarketDaily } = await import('../wrapped-market')
    const evidence = await runWrappedMarketDaily(rpcClient(process.env.BASE_SEPOLIA_RPC_URL ?? agenticChains[84532].rpcUrl), {journey:false})
    const conditions = evidence.reports.flatMap(report => report.alerts.map(alert => condition(entry,
      `${skill}:${alert}`, alert.includes('apprais') ? 'issuer' : 'operations', 'escalation',
      `${report.label}: ${alert}`, [`block:${report.block}`, `engine:${report.engine}`])))
    // Owned-pool actions remain owner-reviewed; the hookless swap planner is inapplicable.
    return {conditions,decisions:conditions.length,automatic:0,actionsTaken:0,complete:evidence.status === 'observed',evidence}
  }
  if (skill === 'deadlines') {
    // Read-only: the product's own dates, read from its contract and checked against its recorded code.
    if (options.executeLocal) throw Error('deadlines_read_only')
    if (entry.kind !== 'opening') throw Error('deadlines_kind_unsupported')
    const { openingClock } = await import('@/lib/platform/opening-clock')
    const { openingDeadlines } = await import('@/lib/platform/deadlines')
    const client = rpcClient(fork ?? entry.chainId)
    const clock = await openingClock(client, engine, !!fork)
    const findings = openingDeadlines(clock, clock.now)
    const conditions = findings.map(d =>
      condition(entry, d.key, d.audience, d.type, d.title, [`${agenticChains[entry.chainId].explorerUrl}/block/${clock.block}`]))
    // The keeper sends anyone-callable fixes only when explicitly switched on, never on a fork run through here.
    const { keeperSendEnabled, privyKeeperSigner } = await import('@/lib/platform/keeper-signer')
    const keeper: Record<string, unknown>[] = []
    if (!fork && options.journal && (keeperSendEnabled() || options.keeperSigner)) {
      const { runKeeperCall, verifyKeeperSends } = await import('@/lib/platform/keeper')
      await verifyKeeperSends(options.journal, chainId => rpcClient(chainId))
      for (const f of findings.filter(f => f.action)) {
        let signer
        try { signer = await (options.keeperSigner ?? privyKeeperSigner)() } catch { keeper.push({fn: f.action, status: 'skipped', reason: 'signer_unavailable'}); continue }
        const outcome = await runKeeperCall({entry: entry.id, kind: entry.kind, chainId: entry.chainId, to: engine, fn: f.action!, reason: f.key},
          {client: rpcClient(entry.chainId), signer, store: options.journal})
        keeper.push({fn: f.action, ...outcome})
      }
    }
    const sent = keeper.filter(k => k.status === 'sent' || k.status === 'confirmed').length
    return {conditions, decisions: 1 + findings.filter(f => f.action).length, automatic: sent || (conditions.length ? 0 : 1), actionsTaken: sent, complete: true, evidence: {...clock, keeper}}
  }
  if (skill === 'servicing') {
    const { getMarketReport, servicingResult } = await import('../servicing/service')
    return servicingResult(entry, await getMarketReport(entry.id, {fork,root:options.root,redemptionWatches:options.redemptionWatches}))
  }
  if (skill === 'credit') {
    const { cycle } = await import('../credit/cycle')
    const { creditResult } = await import('../credit/supervisor')
    const watches = (options.credit ?? []).filter(w => w.chainId === entry.chainId)
    if (!watches.length) throw Error('credit_watch_required')
    const client = rpcClient(84532, { fork })
    const results = []
    for (const watch of watches) results.push(creditResult(entry, await cycle({client,watch,local:!!fork,store})))
    return {conditions:results.flatMap(r => r.conditions), decisions:results.length, automatic:results.reduce((n,r) => n+r.automatic,0), complete:results.every(r => r.complete), evidence:results, actionsTaken:0}
  }
  if (skill === 'monitor') {
    let client
    if (fork) {
      client = rpcClient(fork)
      if (
        (await client.getChainId()) !== 31337 ||
        !String(await client.request({ method: 'web3_clientVersion' }))
          .toLowerCase()
          .includes('anvil')
      )
        throw Error('local_anvil_required')
      client = { ...client, getChainId: async () => entry.chainId }
    }
    const raw = await readMonitor(
      entry.chainId,
      { assets: [], plans: [], findings: [], previous: {} },
      {wrappers: options.wrappers},
      client,
    )
    const conditions = raw.findings.flatMap((f) => [
      condition(
        entry,
        f.kind === 'pool_band' && f.reason === 'out_of_band' ? 'pool_mark_deviation' : f.dedupeKey,
        'operations',
        f.severity === 'info' ? 'notice' : 'escalation',
        f.values.wrapper ? `Critical wrapper risk: ${(f.values.changes as string[]).join(', ')}. Issuer controls may block all exits.` : notices[f.kind],
        [`${agenticChains[entry.chainId].explorerUrl}/block/${raw.blockNumber}`],
      ),
      ...(f.values.wrapper ? [condition(entry, f.dedupeKey, 'issuer', 'escalation',
        `Critical wrapper risk: ${(f.values.changes as string[]).join(', ')}. Review custody permissions and forced redemption.`,
        [`${agenticChains[entry.chainId].explorerUrl}/block/${raw.blockNumber}`])] : []),
    ])
    const redemptionClient = rpcClient(entry.chainId, { fork })
    for (const watch of options.redemptionWatches ?? []) {
      if (watch.market.toLowerCase() !== entry.address.toLowerCase()) continue
      if (await redemptionClient.getChainId() !== (fork ? 31337 : entry.chainId)) throw Error('redemption_chain_mismatch')
      conditions.push(...redemptionConditions(entry,[await readRedemption(redemptionClient,watch,BigInt(watch.deploymentBlock),BigInt(raw.blockNumber))]))
    }
    for (const error of raw.errors)
      conditions.push(
        condition(
          entry,
          `read:${error.check}`,
          'engineer',
          'escalation',
          `Monitoring read failed: ${error.reason}`,
          ['/app/agentic/inbox'],
        ),
      )
    return {
      conditions,
      decisions: raw.checked.length,
      automatic: Math.max(0, raw.checked.length - raw.findings.length),
      complete: raw.errors.length === 0,
      evidence: raw,
    }
  }
  let raw: Record<string, unknown>
  if (skill === 'ops')
    raw = await ops({
      chainId: entry.chainId,
      engine,
      fork,
      executeLocal: !!fork && options.executeLocal,
      prepareForReview: !options.refresh,
      store,
      findings: fork ? [] : undefined,
    })
  else if (skill === 'appraisal')
    raw = await appraisal({ chainId: entry.chainId, engine, fork, store })
  else {
    const snapshot = fixture()
    if (options.localCard) {
      if (!fork) throw Error('local_card_requires_fork')
      const card = LocalCardSchema.parse(options.localCard)
      raw = await cardops({
        chainId: entry.chainId,
        gateway: card.gateway as Address,
        vault: card.vault as Address,
        context: card.context,
        fork,
        executeLocal: options.executeLocal,
        store,
      })
    } else
      raw = await cardops(
        {
          chainId: entry.chainId,
          gateway: engine,
          vault: entry.vault as Address,
          context: snapshot.context,
          store,
        },
        { snapshot },
      )
  }
  const result = normalize(entry, skill, raw)
  for (const task of await store.tasks())
    if (task.task.state === 'awaiting_approval')
      result.conditions.push({
        ...condition(
          entry,
          `task:${task.id}`,
          'owner_signer',
          'prepared',
          task.transaction.reason,
          ['/app/agentic/inbox'],
        ),
        transaction: task.transaction,
        expiresAt: Date.parse(task.transaction.expiresAt),
      })
  if (entry.kind === 'card_fixture' && !options.localCard)
    result.conditions.push(
      condition(
        entry,
        'fixture-only',
        'org_admin',
        'notice',
        'Card program uses recorded fixture balances; no public gateway is deployed.',
        ['docs/agentic/card-ops.md'],
      ),
    )
  if (entry.id === 'base-engine' && skill === 'ops' && entry.newMarket?.status !== 'launched') {
    // A necessary funding floor from the new-market runbook, not an estimate of current seed cost.
    // Exact WETH and gas requirements still require the existing dry-run preflight.
    try {
      const client = rpcClient(
        84532, { fork },
      )
      if ((await client.getChainId()) !== (fork ? 31337 : 84532))
        throw Error('funding_rpc_chain_mismatch')
      const block = await client.getBlock()
      const trust = agenticChains[84532].marketTrust!
      const [usdc, eth] = await Promise.all([
        client.readContract({
          address: trust.quoteAsset,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [trust.owner],
          blockNumber: block.number,
        }),
        client.getBalance({ address: trust.owner, blockNumber: block.number }),
      ])
      raw.funding = {
        block: String(block.number),
        usdc: String(usdc),
        eth: String(eth),
        usdcFloor: '20000000',
        gasFloor: '22220000000000000',
      }
      if (usdc < 20000000n || eth < 22220000000000000n)
        result.conditions.push(
          condition(
            entry,
            'new-market-funding',
            'owner_signer',
            'ask',
            `Fund the new market owner from testnet faucets, then rerun the dry-run preflight. USDC balance ${formatUnits(usdc,6)} (floor 20); ETH ${formatUnits(eth,18)} (gas floor 0.022220); exact WETH requirement remains in preflight.`,
            [
              'docs/agentic/new-pool-runbook.md',
              `${agenticChains[84532].explorerUrl}/block/${block.number}`,
            ],
          ),
        )
    } catch (error) {
      result.complete = false
      result.conditions.push(
        condition(
          entry,
          'funding-read',
          'engineer',
          'escalation',
          `Funding prerequisite could not be checked: ${options.runtime === 'serverless' ? errorClass(error) : String(error).split('\n')[0]}`,
          ['docs/agentic/new-pool-runbook.md'],
        ),
      )
    }
  }
  return result
}
