import { currentExecution } from '../supervisor/budget'
import { errorClass } from '../supervisor/errors'
import { decisionHash, decisionRecord } from './keeper'
import type { Address, PrivateKeyAccount, PublicClient } from 'viem'
import { assertLocalForkRpc } from '../chains'
import type { StoredFinding } from '../monitor/checks'
import { readSnapshot, rpcClient, type OpsSnapshot } from './state'
import { policyFor, type Policy } from './policy'
import { decide, idleShare } from './decide'
import { executeDecision, operatorAccount, type Outcome } from './execute'
import { OpsStore, digest } from './store'
import { diagnosis } from './diagnosis'
export type CycleOptions = {
  chainId: number
  engine: Address
  fork?: string
  prepareForReview?: boolean
  executeLocal?: boolean
  operator?: PrivateKeyAccount
  store?: OpsStore
  findings?: StoredFinding[]
  withdrawalsPending?: boolean
}
/** Injection is for recorded evals; local sending still constructs and checks its own transport. */
export async function cycle(
  options: CycleOptions,
  deps?: {
    snapshot: OpsSnapshot
    policy: Policy | null
    client: PublicClient
    operator?: PrivateKeyAccount
  },
) {
  const store = options.store ?? new OpsStore()
  const key = `${options.chainId}:${options.engine.toLowerCase()}`
  if (options.executeLocal) assertLocalForkRpc(options.fork ?? '')
  if (options.executeLocal && !deps && options.findings === undefined)
    throw Error('monitor_context_required_for_execution')
  const release = await store.lock(key)
  try {
    let operator = deps?.operator ?? options.operator
    if (options.executeLocal && !deps) {
      const client = rpcClient(assertLocalForkRpc(options.fork!))
      if (
        (await client.getChainId()) !== 31337 ||
        !String(await client.request({ method: 'web3_clientVersion' }))
          .toLowerCase()
          .includes('anvil')
      )
        throw Error('local_anvil_required')
      operator ??= operatorAccount()
      // Test-local gas only. No ERC-20 funding, approvals, owner impersonation or keys in agent path.
      await client.request({
        method: 'anvil_setBalance' as never,
        params: [operator.address, '0xde0b6b3a7640000'] as never,
      })
    }
    const snapshot =
      deps?.snapshot ??
      (await readSnapshot(options.chainId, options.engine, {
        fork: options.fork,
        findings: options.findings,
        withdrawalsPending: options.withdrawalsPending,
      }))
    if (
      snapshot.chainId !== options.chainId ||
      snapshot.engine.toLowerCase() !== options.engine.toLowerCase()
    )
      throw Error('snapshot_scope_mismatch')
    const policy = deps ? deps.policy : policyFor(options.chainId, options.engine)
    const snapshotHash = digest(snapshot)
    const decisions = decide(snapshot, policy)
    const invalidated = await store.invalidate(
      options.chainId,
      options.engine,
      snapshotHash,
      Date.now(),
    )
    const outcomes: Outcome[] = []
    const taskIds: string[] = []
    const client =
      deps?.client ??
      rpcClient(options.fork ?? (await import('../chains')).agenticChains[options.chainId].rpcUrl)
    const identity = `${key}:${snapshot.block}:${snapshot.blockHash}`
    const duplicate = !!(options.executeLocal || options.prepareForReview) && !(await store.claim(identity))
    if (!duplicate)
      for (const decision of decisions) {
        const outcome =
          decision.mode === 'none' || !policy
            ? { decision, status: 'reported' as const }
            : await executeDecision(snapshot, policy, decision, {
                client,
                executeLocal: !!options.executeLocal,
                prepareForReview: !!options.prepareForReview,
                rpc: options.fork,
                operator,
                beforeSend: async (raw, hash) => {
                  await store.append({ kind: 'send_intent', snapshotHash, decision, decisionHash: decisionHash(snapshot, policy, decision), decisionRecord: decisionRecord(snapshot, policy, decision), raw, hash })
                },
              })
        outcomes.push(outcome)
        if (outcome.prepared) taskIds.push(await store.prepare(outcome.prepared, snapshotHash))
        // Never execute a second action based on balances changed by a first transaction.
        if (outcome.status === 'sent' || outcome.status === 'escalated') break
      }
    let after: string | null = null
    let afterError: string | undefined
    if (outcomes.some((o) => o.status === 'sent'))
      try {
        after = idleShare(
          await readSnapshot(options.chainId, options.engine, {
            fork: options.fork,
            findings: options.findings,
          }),
        )
      } catch (e) {
        afterError = currentExecution() ? errorClass(e) : String(e)
      }
    else after = idleShare(snapshot)
    const escalations = [
      ...decisions.filter((d) => d.routing === 'escalate').map((d) => d.reason),
      ...outcomes.filter((o) => o.status === 'escalated').map((o) => o.error!),
    ]
    const entry = {
      kind: 'cycle',
      engine: key,
      snapshotHash,
      snapshot,
      policyVersion: policy?.version ?? null,
      policyHash: digest(policy),
      decisions,
      decisionRecords: policy ? decisions.map(d => ({record: decisionRecord(snapshot, policy, d), hash: decisionHash(snapshot, policy, d)})) : [],
      outcomes,
      taskIds,
      invalidated,
      duplicate,
      executeLocal: !!options.executeLocal,
      prepareForReview: !!options.prepareForReview,
      measures: {
        auto: decisions.filter((d) => d.mode === 'execute').length,
        prepare: decisions.filter((d) => d.mode === 'prepare').length,
        escalate: escalations.length,
        actionsTaken: outcomes.filter((o) => o.status === 'sent').length,
        idleShareBeforeBps: idleShare(snapshot),
        idleShareAfterBps: after,
      },
      afterError,
      diagnosis: await diagnosis(escalations),
    }
    await store.append(entry)
    return entry
  } catch (error) {
    await store.invalidate(options.chainId, options.engine, 'read_unavailable', Date.now())
    await store.append({
      kind: 'cycle_error',
      engine: key,
      error: currentExecution() ? errorClass(error) : String(error),
      measures: {
        auto: 0,
        prepare: 0,
        escalate: 1,
        actionsTaken: 0,
        idleShareBeforeBps: null,
        idleShareAfterBps: null,
      },
    })
    throw error
  } finally {
    await release()
  }
}
