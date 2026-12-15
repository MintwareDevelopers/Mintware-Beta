import { createPublicClient, http, keccak256, type Hex, type Address, type PublicClient } from 'viem'
import { agenticChains } from '../chains'
import { digest } from '../ops/store'
import type { SupervisorStore } from '../ops/journal'
import { project } from '../supervisor/inbox'
import { registry } from '../supervisor/registry'
import { PreparationSchema, assertReview, decodedAction, actionSummary, type ReviewAction, type SimulationRequest } from './action-model'
import type { z } from 'zod'

export function reviewActions(events: Record<string, unknown>[], now = Date.now()): ReviewAction[] {
  return project(events, 0).filter(item => item.type === 'prepared' ||
    (item.transaction as {executable?: boolean} | undefined)?.executable === false).map(item => {
    const parsed = PreparationSchema.safeParse(item.transaction)
    let manual = !parsed.success
    if (parsed.success) { try { decodedAction(parsed.data) } catch { manual = true } }
    const id = digest({ itemId: item.id, transaction: item.transaction })
    const submitted = events.filter(e => e.kind === 'human_action' && e.id === id && e.action === 'signature').at(-1)
    const p = parsed.success ? parsed.data : undefined
    const known = registry.find(e => e.chainId === p?.chainId && [e.address, e.hook].some(a => a?.toLowerCase() === p?.to.toLowerCase()))
    return { id, itemId: item.id, entry: item.scope, title: p && !manual ? actionSummary(p) : item.title, evidence: item.evidence,
      label: known ? `${known.id}${known.hook?.toLowerCase() === p?.to.toLowerCase() ? ' appraisal hook' : ' engine'}` : 'Unlabelled contract — verify address',
      manual, ...(manual ? {manualDetails: item.transaction} : {}), transaction: p, txHash: submitted?.txHash as string | undefined, failure: submitted?.failure as string | undefined,
      state: submitted ? (submitted.status as ReviewAction['state']) : !['open', 'acknowledged'].includes(item.state) ? 'unavailable'
        : p && Date.parse(p.expiresAt) <= now ? 'expired' : 'pending',
    }
  })
}
export const readActions = async (store: SupervisorStore, now = Date.now()) => reviewActions(await store.entries({ latestRuns: 100 }), now)
export function actionClient(chainId: number): PublicClient {
  const chain = agenticChains[chainId]
  if (!chain) throw Error('unsupported_chain')
  // Fixed public read endpoint; never accept a caller-controlled RPC or ambient private provider.
  return createPublicClient({ transport: http(chain.rpcUrl, { timeout: 3000, retryCount: 0, fetchOptions: { redirect: 'error' } }) }) as PublicClient
}
export async function simulateAction(store: SupervisorStore, id: string, input: z.infer<typeof SimulationRequest>, clientFor = actionClient, now = Date.now) {
  const action = (await readActions(store, now())).find(a => a.id === id)
  if (!action) throw Error('preparation_changed_or_missing')
  const p = assertReview(action, input, now()), client = clientFor(p.chainId)
  if (await client.getChainId() !== p.chainId) throw Error('rpc_chain_mismatch')
  const block = await client.getBlock()
  if (Number(block.timestamp) * 1000 >= Date.parse(p.expiresAt)) throw Error('preparation_expired')
  try {
    await client.call({ account: p.from as Address, to: p.to as Address, data: p.data as Hex, value: BigInt(p.value), blockNumber: block.number })
  } catch { return { ok: false as const, block: String(block.number), error: 'simulation_failed' } }
  // A reconciliation during RPC I/O may supersede the preparation.
  const latest = (await readActions(store, now())).find(a => a.id === id)
  if (!latest) throw Error('preparation_changed_or_missing')
  assertReview(latest, input, now())
  return { ok: true as const, block: String(block.number), blockHash: block.hash }
}
export async function recordSubmission(store: SupervisorStore, id: string, txHash: Hex, actor: string, wallets: string[], now = Date.now()) {
  const release = await store.lock('inbox-projection')
  try {
    const action = (await readActions(store, now)).find(a => a.id === id)
    if (!action?.transaction || action.manual || !wallets.some(w => w.toLowerCase() === action.transaction!.from.toLowerCase())) throw Error('account_mismatch')
    if (action.txHash) {
      if (action.txHash.toLowerCase() !== txHash.toLowerCase()) throw Error('submission_conflict')
      return
    }
    // Wallet confirmation can arrive after expiry. Record it for verification, never re-authorize it.
    await store.append({ kind: 'human_action', id, entry: action.entry, action: 'signature', at: now,
      actor, evidence: action.evidence, txHash, status: 'submitted', transaction: action.transaction, itemId: action.itemId })
  } finally { await release() }
}
export async function verifySubmissions(store: SupervisorStore, clientFor = actionClient, now = Date.now()) {
  const deadline = Date.now() + 20000
  const release = await store.lock('inbox-projection')
  const results: { id: string; status: string }[] = []
  try {
    const latest = new Map<string, Record<string, unknown>>()
    for (const e of await store.entries({ latestRuns: 100 })) if (e.kind === 'human_action' && e.action === 'signature') latest.set(String(e.id), e)
    for (const e of [...latest.values()].filter(e => e.status === 'submitted').slice(0, 20)) {
      if (Date.now() >= deadline) break
      try {
        const p = PreparationSchema.parse(e.transaction), client = clientFor(p.chainId), hash = e.txHash as Hex
        if (await client.getChainId() !== p.chainId) continue
        const [receipt, tx] = await Promise.all([client.getTransactionReceipt({ hash }), client.getTransaction({ hash })])
        if (receipt.blockHash !== (await client.getBlock({ blockNumber: receipt.blockNumber })).hash) continue
        const matches = tx.hash.toLowerCase() === hash.toLowerCase() && receipt.transactionHash.toLowerCase() === hash.toLowerCase() &&
          tx.blockHash === receipt.blockHash && tx.to?.toLowerCase() === p.to.toLowerCase() &&
          receipt.to?.toLowerCase() === p.to.toLowerCase() && tx.from.toLowerCase() === p.from.toLowerCase() &&
          tx.chainId === p.chainId && tx.value === BigInt(p.value) && keccak256(tx.input) === keccak256(p.data as Hex)
        const status = matches && receipt.status === 'success' ? 'done' : 'failed'
        await store.append({ ...e, status, verifiedAt: now, block: String(receipt.blockNumber),
          ...(status === 'failed' ? { failure: matches ? 'transaction_reverted' : 'transaction_mismatch' } : {}) })
        results.push({ id: String(e.id), status })
      } catch { /* Not mined / temporarily unavailable: retain submitted for the next pass. */ }
    }
  } finally { await release() }
  return results
}
