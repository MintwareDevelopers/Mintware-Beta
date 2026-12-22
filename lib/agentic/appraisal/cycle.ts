import { signedAppraisalData } from './signature'
import { priceWad } from './report'
import { currentExecution } from '../supervisor/budget'
import { errorClass } from '../supervisor/errors'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { type Address, type PublicClient } from 'viem'
import { OpsStore, digest, json } from '../ops/store'
import type { Prepared } from '../ops/execute'
import { rpcClient } from '../ops/state'
import { check, checkKey, type Snapshot } from '../monitor/checks'
import { recordMonitor } from '../monitor/repository'
import { assertLocalForkRpc } from '../chains'
import { readSnapshot, type AppraisalSnapshot } from './state'
import { policy, PolicySchema, type Policy, appraiserRegistration, disclosure, HOOK } from './policy'
import { intakeTrusted, ReportSchema, type AppraisalReport } from './report'
import { decide, type Decision } from './decide'
export function monitorRun(appraisalSnapshot: AppraisalSnapshot) {
  const snapshot: Snapshot = {
    kind: 'appraisal',
    chainId: appraisalSnapshot.chainId,
    blockNumber: appraisalSnapshot.block,
    observedAt: appraisalSnapshot.timestamp,
    subject: {
      type: 'market',
      id: appraisalSnapshot.engine.toLowerCase(),
      market: appraisalSnapshot.engine.toLowerCase(),
    },
    values: {
      appraisedAt: appraisalSnapshot.observedAt,
      maxAge: appraisalSnapshot.config[4],
      grace: appraisalSnapshot.config[8],
      exitDeadline:
        appraisalSnapshot.observedAt + appraisalSnapshot.config[4] + appraisalSnapshot.config[8],
      warnWindowSecs: policy.warnWindowSecs,
    },
  }
  return {
    chainId: appraisalSnapshot.chainId,
    blockNumber: appraisalSnapshot.block,
    observedAt: appraisalSnapshot.timestamp,
    snapshots: [snapshot],
    checked: [checkKey(snapshot)],
    findings: check(snapshot),
    errors: [],
  }
}
/** Preparation only: no wallet, signing, send API, model, or issuer message transport. */
export async function cycle(
  options: {
    chainId: number
    engine: Address
    fork?: string
    reportFile?: string
    signedAppraisal?: unknown
    store?: OpsStore
  },
  deps?: {
    policy?: Policy
    snapshot: AppraisalSnapshot
    client: PublicClient
    report?: { input: unknown; file: Uint8Array }
  },
) {
  if (options.fork) assertLocalForkRpc(options.fork)
  const store = options.store ?? new OpsStore()
  const key = `${options.chainId}:${options.engine.toLowerCase()}`
  const release = await store.lock(`appraisal:${key}`)
  try {
    const appraisalSnapshot =
      deps?.snapshot ??
      (await readSnapshot(options.chainId, options.engine, { fork: options.fork }))
    if (
      appraisalSnapshot.chainId !== options.chainId ||
      appraisalSnapshot.engine.toLowerCase() !== options.engine.toLowerCase()
    )
      throw Error('snapshot_scope_mismatch')
    const trustedPolicy = PolicySchema.parse(deps?.policy ?? policy)
    const snapshotHash = digest({ appraisalSnapshot, policy: trustedPolicy })
    let signedAppraisal = options.signedAppraisal
    let report: AppraisalReport | undefined
    let intakeError: string | undefined
    try {
      if (deps?.report)
        report = intakeTrusted(deps.report.input, deps.report.file, trustedPolicy, appraisalSnapshot.timestamp)
      else if (options.reportFile) {
        const input = JSON.parse(await readFile(options.reportFile, 'utf8'))
        signedAppraisal ??= input.onchain
        const { onchain: _onchain, ...reportInput } = input
        const parsed = ReportSchema.parse(reportInput)
        const root = dirname(resolve(options.reportFile))
        const path = resolve(root, parsed.documentRef)
        if (!path.startsWith(`${root}/`)) throw Error('report_document_must_be_local_sibling')
        report = intakeTrusted(parsed, await readFile(path), trustedPolicy, appraisalSnapshot.timestamp)
      }
    } catch (e) {
      intakeError = currentExecution() ? errorClass(e) : String(e)
    }
    let decision: Decision = intakeError
      ? {
          routing: trustedPolicy.appraisers.length ? 'escalate' : 'ask',
          mode: 'none',
          reason: trustedPolicy.appraisers.length ? 'invalid_report' : 'no trusted appraiser configured',
          question: appraiserRegistration,
          recipient: 'owner_signer',
          severity: 'warn',
          exitDeadline:
            appraisalSnapshot.observedAt +
            appraisalSnapshot.config[4] +
            appraisalSnapshot.config[8],
        }
      : decide(appraisalSnapshot, trustedPolicy, report)
    if (!trustedPolicy.appraisers.length && !intakeError) {
      decision = { ...decision,
        ...(decision.routing === 'auto' ? { routing: 'ask' as const, reason: 'no trusted appraiser configured' } : {}),
        question: `No trusted appraiser configured. ${appraiserRegistration}`,
        recipient: 'owner_signer',
      }
    }
    const invalidated = await store.invalidate(
      appraisalSnapshot.chainId,
      appraisalSnapshot.hook,
      snapshotHash,
      Date.now(),
    )
    const client =
      deps?.client ??
      rpcClient(
        84532, { fork: options.fork },
      )
    let prepared: Prepared | undefined
    let error: string | undefined
    let taskId: string | undefined
    let duplicate = false
    if (decision.mode === 'prepare' && report) {
      try {
        const identity = digest({
          key,
          reportHash: report.sha256,
          observation: report.valuationDate,
          tick: decision.steps![0].tick,
        })
        const data = signedAppraisalData(signedAppraisal, {
          hook: appraisalSnapshot.hook, chainId: appraisalSnapshot.chainId, tick: decision.steps![0].tick,
          observation: report.valuationDate, reportHash: report.sha256, now: appraisalSnapshot.timestamp,
          priceWad: priceWad(decision.steps![0].tick, appraisalSnapshot.assetDecimals,
            appraisalSnapshot.quoteDecimals, appraisalSnapshot.quoteIsCurrency0),
        })
        // A report cannot mint another task after cancellation/expiry or a subsequent block.
        duplicate =
          (await store.entries()).some(
            (e) => e.kind === 'appraisal_prepared' && e.identity === identity,
          ) ||
          (await store.tasks()).some(
            (t) =>
              t.transaction.chainId === appraisalSnapshot.chainId &&
              t.transaction.to.toLowerCase() === appraisalSnapshot.hook.toLowerCase() &&
              t.transaction.data === data,
          )
        if (!duplicate) {
          if (
            (await client.getBlock({ blockNumber: BigInt(appraisalSnapshot.block) })).hash !==
            appraisalSnapshot.blockHash
          )
            throw Error('snapshot_reorg')
          if (Date.now() >= appraisalSnapshot.timestamp * 1000 + 900000 && !options.fork)
            throw Error('snapshot_expired')
          await client.call({
            account: trustedPolicy.expectedKeeper as `0x${string}`,
            to: appraisalSnapshot.hook,
            data,
            value: 0n,
            blockNumber: BigInt(appraisalSnapshot.block),
          })
          prepared = {
            chainId: appraisalSnapshot.chainId,
            to: appraisalSnapshot.hook,
            from: trustedPolicy.expectedKeeper as `0x${string}`,
            data,
            value: 0,
            simulation: { ok: true, block: appraisalSnapshot.block },
            reason: `${disclosure} ${decision.reason}; engine ${appraisalSnapshot.engine}; report ${report.sha256}; only next step; later steps need newer signed observations`,
            snapshotBlock: appraisalSnapshot.block,
            expiresAt: new Date(Date.now() + 900000).toISOString(),
          }
          taskId = await store.prepare(prepared, snapshotHash)
          await store.append({
            kind: 'appraisal_prepared',
            identity,
            taskId,
            engine: key,
            reportHash: report.sha256,
          })
        }
      } catch (e) {
        error = currentExecution() ? errorClass(e) : String(e)
        decision = { ...decision, mode: 'none', routing: 'escalate', reason: 'simulation_failed' }
      }
    }
    const monitor = monitorRun(appraisalSnapshot)
    // Existing local monitor storage; never create a new remote schema or silently contact it.
    if (process.env.AGENTIC_MONITOR_TENANT_ID && !deps)
      await recordMonitor(process.env.AGENTIC_MONITOR_TENANT_ID, monitor)
    const entry = {
      kind: 'cycle',
      skill: 'appraisal',
      engine: key,
      disclosure,
      snapshot: appraisalSnapshot,
      snapshotHash,
      policyHash: digest(trustedPolicy),
      report: report ? JSON.parse(json(report)) : null,
      decisions: [decision],
      outcomes: [
        {
          status: duplicate
            ? 'duplicate'
            : prepared
            ? 'prepared'
            : error
            ? 'escalated'
            : 'reported',
          prepared,
          error: intakeError ?? error,
        },
      ],
      taskIds: taskId ? [taskId] : [],
      invalidated,
      duplicate,
      monitor,
      measures: {
        auto: decision.routing === 'auto' ? 1 : 0,
        prepare: prepared ? 1 : 0,
        escalate: decision.routing === 'escalate' ? 1 : 0,
        actionsTaken: 0,
        modelCostUsd: 0,
      },
    }
    await store.append(entry)
    return entry
  } catch (error) {
    await store.invalidate(options.chainId, HOOK, 'read_unavailable', Date.now())
    await store.append({
      kind: 'cycle_error',
      skill: 'appraisal',
      engine: key,
      error: currentExecution() ? errorClass(error) : String(error),
      disclosure,
    })
    throw error
  } finally {
    await release()
  }
}
