import type { PublicClient } from 'viem'
import { readSnapshot, type Watch, type Snapshot } from './state'
import { decide, health, prepare } from './decide'
import { OpsStore, digest } from '../ops/store'
export async function cycle(options:{client:PublicClient;watch:Watch;local?:boolean;store:OpsStore}, fixture?:Snapshot) {
  const scope = `${options.watch.chainId}:${options.watch.market}:${options.watch.wallet}`
  const release = await options.store.lock(scope)
  try {
    const snapshot = fixture ?? await readSnapshot(options.client,options.watch,options.local)
    if (snapshot.watch.market.toLowerCase() !== options.watch.market.toLowerCase() || snapshot.watch.wallet.toLowerCase() !== options.watch.wallet.toLowerCase() || snapshot.watch.chainId !== options.watch.chainId) throw Error('snapshot_scope_mismatch')
    const decision = decide(snapshot)
    const prepared = decision.routing === 'warn' ? (['repay','add_collateral'] as const).map(k => prepare(snapshot,k)) : []
    const result = {kind:'credit_cycle',scope,snapshotHash:digest(snapshot),snapshot,decision,health:health(snapshot),prepared,modelCostUsd:0,actionsTaken:0}
    await options.store.append(result)
    return result
  } finally { await release() }
}
