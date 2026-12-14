import type { Address } from 'viem'
import { OpsStore, digest } from '../ops/store'
import { assertLocalForkRpc } from '../chains'
import { policy, type Policy } from './policy'
import { readSnapshot, type Context, type Snapshot } from './state'
import { decide } from './decide'
import { execute, type Outcome } from './execute'
export const cardStore = () => new OpsStore('tmp/agentic-cardops')
export async function cycle(
  options: {
    chainId: number
    gateway: Address
    vault: Address
    context: Context
    fork?: string
    executeLocal?: boolean
    store?: OpsStore
  },
  deps?: { snapshot: Snapshot; policy?: Policy },
) {
  if (options.fork) assertLocalForkRpc(options.fork)
  if (options.executeLocal) assertLocalForkRpc(options.fork ?? '')
  const store = options.store ?? cardStore()
  const scope = `${
    options.chainId
  }:${options.gateway.toLowerCase()}:${options.context.member.toLowerCase()}`
  // Global cap is shared: serialize every member of this gateway.
  const release = await store.lock(`cardops:${options.chainId}:${options.gateway.toLowerCase()}`)
  try {
    const context = structuredClone(options.context)
    const records = await store.entries()
    const ownedIds = new Set(
      records
        .filter((e) => e.kind === 'cardops_decision' && e.scope === scope)
        .map((e) => (e.decision as { id: string }).id),
    )
    const completedIds = new Set(
      records
        .filter(
          (e) =>
            e.kind === 'cycle' &&
            e.engine === scope &&
            (e.outcomes as Outcome[]).some((o) => o.status === 'sent' || o.status === 'duplicate'),
        )
        .map((e) => (e.decisions as { id: string }[])[0].id),
    )
    if (
      records.some(
        (e) =>
          e.kind === 'cardops_send_intent' &&
          ownedIds.has(String(e.id)) &&
          !completedIds.has(String(e.id)),
      )
    )
      throw Error('unresolved_send_requires_reconciliation')
    const prior = records.filter((e) => e.kind === 'cardops_tuned' && e.scope === scope).at(-1) as
      | { sizing?: { mean: string; stdev: string; tunedThrough: number } }
      | undefined
    if (prior?.sizing && prior.sizing.tunedThrough > context.tunedThrough) {
      context.sizing.mean = prior.sizing.mean
      context.sizing.stdev = prior.sizing.stdev
      context.tunedThrough = prior.sizing.tunedThrough
    }
    const s =
      deps?.snapshot ??
      (await readSnapshot(options.chainId, options.gateway, options.vault, context, options.fork))
    const p = deps?.policy ?? policy
    if (
      s.chainId !== options.chainId ||
      s.gateway.toLowerCase() !== options.gateway.toLowerCase() ||
      s.vault.toLowerCase() !== options.vault.toLowerCase() ||
      s.context.member.toLowerCase() !== context.member.toLowerCase()
    )
      throw Error('snapshot_scope_mismatch')
    const decision = decide(s, p)
    await store.append({
      kind: 'cardops_decision',
      scope,
      snapshot: s,
      snapshotHash: digest(s),
      policy: p,
      decision,
    })
    let outcome: Outcome = { status: 'reported', hashes: [] }
    if (decision.action === 'retune') {
      const key = `tune:${scope}:${digest({
        settled: s.context.settled,
        sizing: s.context.sizing,
        tunedThrough: s.context.tunedThrough,
      })}`
      if (await store.claim(key))
        await store.append({
          kind: 'cardops_tuned',
          scope,
          sizing: decision.sizing,
          id: decision.id,
        })
      else outcome.status = 'duplicate'
    } else if (decision.action !== 'none' && options.fork)
      outcome = await execute(s, p, decision, {
        rpc: options.fork,
        executeLocal: !!options.executeLocal,
        store,
      })
    let after: Snapshot | undefined
    let afterError: string | undefined
    if (outcome.status === 'sent')
      try {
        after = await readSnapshot(
          options.chainId,
          options.gateway,
          options.vault,
          context,
          options.fork,
        )
      } catch (e) {
        afterError = String(e)
      }
    const entry = {
      kind: 'cycle',
      skill: 'cardops',
      engine: scope,
      snapshot: s,
      policyVersion: p.version,
      decisions: [decision],
      outcomes: [outcome],
      after,
      afterError,
      caps: {
        userUsed: s.userUsed,
        userRemaining: s.userRemaining,
        globalUsed: s.globalUsed,
        globalRemaining: s.globalRemaining,
        refillsToday: s.refillsToday,
        resetAt: s.resetAt,
      },
      escalations: [
        ...(decision.routing === 'escalate' ? [decision.reason] : []),
        ...(outcome.error ? [outcome.error] : []),
        ...(afterError ? [afterError] : []),
      ],
      measures: { actionsTaken: outcome.status === 'sent' ? 1 : 0, modelCostUsd: 0 },
    }
    await store.append(entry)
    return entry
  } catch (e) {
    await store.append({ kind: 'cycle_error', skill: 'cardops', engine: scope, error: String(e) })
    throw e
  } finally {
    await release()
  }
}
