import { createPublicClient, http, keccak256, recoverTransactionAddress, TransactionNotFoundError, type Hex, type Address, type PublicClient } from 'viem'
import { agenticChains } from '../chains'
import { digest } from '../ops/store'
import type { SupervisorStore } from '../ops/journal'
import { project } from '../supervisor/inbox'
import { registry } from '../supervisor/registry'
import { PreparationSchema, assertReview, decodedAction, actionSummary, type ReviewAction, type SimulationRequest } from './action-model'
import { privyConsoleSigner, privyWalletFor } from './privy-signing'
import { preparationPolicyViolation } from './policy-check'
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
const MAX_GAS = 3_000_000n
/** Operator-approved Privy signing. The signed hash is journaled under the store lock BEFORE broadcast, so an
 * action is sent at most once: a concurrent or repeated approval finds it submitted (or conflicts) and stops.
 * AGENTIC-03: the journal-stored preparation is re-validated against the committed ops policy and the live pool
 * price before any signer is requested; a journal writer alone cannot choose the signed arguments. */
export async function approveAction(store: SupervisorStore, id: string, actor: string, clientFor = actionClient, signerFor = privyConsoleSigner, walletFor = privyWalletFor, now = Date.now, policyCheck = preparationPolicyViolation) {
  const action = (await readActions(store, now())).find(a => a.id === id)
  if (!action) throw Error('preparation_changed_or_missing')
  const wallet = walletFor(action), p = action.transaction
  if (!wallet || !p) throw Error('privy_signing_not_allowed')
  const input = { account: p.from, chainId: p.chainId, to: p.to, data: p.data, value: p.value }
  const violation = await policyCheck(p, clientFor(p.chainId))
  if (violation) throw Error(`preparation_outside_policy:${violation}`)
  const signer = await signerFor(wallet)
  const simulated = await simulateAction(store, id, input, clientFor, now)
  if (!simulated.ok) throw Error('simulation_failed')
  const client = clientFor(p.chainId)
  const account = p.from as Address, to = p.to as Address, data = p.data as Hex
  const [estimate, fees, nonce] = await Promise.all([
    client.estimateGas({ account, to, data }), client.estimateFeesPerGas(), client.getTransactionCount({ address: account, blockTag: 'pending' })])
  const gas = estimate * 12n / 10n
  if (gas > MAX_GAS) throw Error('gas_above_limit')
  const raw = await signer.signTransaction({ type: 'eip1559', chainId: p.chainId, to, data, value: 0n, gas, nonce, ...fees })
  if ((await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` })).toLowerCase() !== wallet) throw Error('signer_mismatch')
  const txHash = keccak256(raw)
  const latest = (await readActions(store, now())).find(a => a.id === id)
  if (!latest) throw Error('preparation_changed_or_missing')
  assertReview(latest, input, now())
  await recordSubmission(store, id, txHash, actor, [wallet], now())
  try { await client.sendRawTransaction({ serializedTransaction: raw }) } catch (error) {
    // Ambiguous: the node may have accepted it. Keep it submitted; the hash is verified on chain either way.
    console.warn(`[console] broadcast of ${txHash} not confirmed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown'}`)
    return { txHash, status: 'submitted' as const }
  }
  try { await client.waitForTransactionReceipt({ hash: txHash, timeout: 20_000, pollingInterval: 1_000 }) } catch { return { txHash, status: 'submitted' as const } }
  const result = (await verifySubmissions(store, clientFor, now())).find(r => r.id === id)
  return { txHash, status: (result?.status ?? 'submitted') as 'submitted' | 'done' | 'failed' }
}
const VERIFY_BATCH = 20
/** A hash with no transaction at the node after this long, while the sender has nothing pending, is treated as
 * dropped or replaced: terminal `failed` / `transaction_unconfirmed`, so the item can expire and be re-prepared. */
export const UNCONFIRMED_AFTER_MS = 6 * 3600_000
const notFound = (error: unknown) => error instanceof TransactionNotFoundError || (error as Error | undefined)?.name === 'TransactionNotFoundError'
export async function verifySubmissions(store: SupervisorStore, clientFor = actionClient, now = Date.now()) {
  const deadline = Date.now() + 20000
  const release = await store.lock('inbox-projection')
  const results: { id: string; status: string }[] = []
  try {
    const latest = new Map<string, Record<string, unknown>>()
    for (const e of await store.entries({ latestRuns: 100 })) if (e.kind === 'human_action' && e.action === 'signature') latest.set(String(e.id), e)
    // Least recently checked first: an unconfirmed hash is re-stamped after each miss, so it cannot hold the window.
    const lastChecked = (e: Record<string, unknown>) => Number(e.checkedAt ?? e.at ?? 0)
    const queue = [...latest.values()].filter(e => e.status === 'submitted').sort((a, b) => lastChecked(a) - lastChecked(b))
    for (const e of queue.slice(0, VERIFY_BATCH)) {
      if (Date.now() >= deadline) break
      try {
        const p = PreparationSchema.parse(e.transaction), client = clientFor(p.chainId), hash = e.txHash as Hex
        if (await client.getChainId() !== p.chainId) throw Error('rpc_chain_mismatch')
        const [receiptResult, txResult] = await Promise.allSettled([client.getTransactionReceipt({ hash }), client.getTransaction({ hash })])
        if (txResult.status === 'rejected') {
          if (notFound(txResult.reason) && now - Number(e.at) >= UNCONFIRMED_AFTER_MS) {
            const from = p.from as Address
            const [mined, pending] = await Promise.all([client.getTransactionCount({ address: from, blockTag: 'latest' }),
              client.getTransactionCount({ address: from, blockTag: 'pending' })])
            if (mined === pending) {
              await store.append({ ...e, status: 'failed', verifiedAt: now, failure: 'transaction_unconfirmed' })
              results.push({ id: String(e.id), status: 'failed' })
              continue
            }
          }
          throw txResult.reason
        }
        if (receiptResult.status === 'rejected') throw receiptResult.reason
        const receipt = receiptResult.value, tx = txResult.value
        if (receipt.blockHash !== (await client.getBlock({ blockNumber: receipt.blockNumber })).hash) throw Error('non_canonical_receipt')
        const matches = tx.hash.toLowerCase() === hash.toLowerCase() && receipt.transactionHash.toLowerCase() === hash.toLowerCase() &&
          tx.blockHash === receipt.blockHash && tx.to?.toLowerCase() === p.to.toLowerCase() &&
          receipt.to?.toLowerCase() === p.to.toLowerCase() && tx.from.toLowerCase() === p.from.toLowerCase() &&
          tx.chainId === p.chainId && tx.value === BigInt(p.value) && keccak256(tx.input) === keccak256(p.data as Hex)
        const status = matches && receipt.status === 'success' ? 'done' : 'failed'
        await store.append({ ...e, status, verifiedAt: now, block: String(receipt.blockNumber),
          ...(status === 'failed' ? { failure: matches ? 'transaction_reverted' : 'transaction_mismatch' } : {}) })
        results.push({ id: String(e.id), status })
      } catch {
        // Not mined / temporarily unavailable: retain submitted, stamp the check so others get the next pass.
        try { await store.append({ ...e, checkedAt: now }) } catch { /* Retried next pass in the old order. */ }
      }
    }
  } finally { await release() }
  return results
}
