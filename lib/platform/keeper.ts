// The keeper: sends upkeep that the contract lets anyone call, so it never depends on someone remembering.
//
// Bounds, all enforced here rather than trusted from callers:
// - only actions a product description marks `keeper` (anyone-callable, no arguments), so calldata is fixed;
// - only to instances the agent registry admitted, on a testnet;
// - one send per instance and action at a time: a submitted or confirmed call is never repeated;
// - a daily cap on sends across the platform, a gas cap and a cost cap per send;
// - simulated first at the latest block; a failing simulation sends nothing;
// - the signed hash is recorded in the journal BEFORE broadcast, then verified on chain.
// The signer holds no role anywhere, so the most a mistake can cost is test gas.
import { encodeFunctionData, keccak256, parseAbi, recoverTransactionAddress, type Address, type Hex, type PublicClient } from 'viem'
import type { SupervisorStore } from '@/lib/agentic/ops/journal'
import { agenticChains } from '@/lib/agentic/chains'
import { keeperAction, type KindId } from './kinds'

export type KeeperSigner = { address: Address; signTransaction: (tx: Record<string, unknown>) => Promise<Hex> }
export type KeeperClient = Pick<PublicClient, 'getChainId' | 'getBlock' | 'call' | 'estimateGas' | 'estimateFeesPerGas' |
  'getTransactionCount' | 'sendRawTransaction' | 'waitForTransactionReceipt' | 'getTransactionReceipt'>
export type KeeperCall = { entry: string; kind: KindId; chainId: number; to: Address; fn: string; reason: string }
export type KeeperOutcome =
  | { status: 'sent' | 'confirmed'; txHash: Hex }
  | { status: 'failed'; txHash: Hex }
  | { status: 'skipped'; reason: 'not_keeper_action' | 'not_testnet' | 'already_sent' | 'daily_cap' | 'simulation_failed' | 'gas_above_limit' | 'cost_above_limit' | 'chain_mismatch' }

export const KEEPER_LIMITS = { perDay: 5, maxGas: 500_000n, maxCostWei: 2_000_000_000_000_000n /* 0.002 test ETH */ }
const DAY_MS = 86_400_000
/** Every keeper action takes no arguments, so the calldata is fully determined by its name. */
const ABI = parseAbi(['function close()', 'function abandon()'])

export const keeperRows = (events: Record<string, unknown>[]) => events.filter((e) => e.kind === 'keeper_action')

/** The latest row per (entry, fn, txHash): submissions are later confirmed or failed by appending. */
function latest(events: Record<string, unknown>[]) {
  const by = new Map<string, Record<string, unknown>>()
  for (const e of keeperRows(events)) by.set(`${e.entry}:${e.fn}:${e.txHash}`, e)
  return [...by.values()]
}

export async function runKeeperCall(call: KeeperCall, deps: {
  client: KeeperClient; signer: KeeperSigner; store: SupervisorStore; now?: () => number; limits?: typeof KEEPER_LIMITS
}): Promise<KeeperOutcome> {
  const { client, signer, store } = deps, now = deps.now ?? Date.now, limits = deps.limits ?? KEEPER_LIMITS
  if (!keeperAction(call.kind, call.fn) || !['close', 'abandon'].includes(call.fn)) return { status: 'skipped', reason: 'not_keeper_action' }
  const chain = agenticChains[call.chainId]
  // Testnets, plus a local fork for rehearsals. Never a mainnet.
  if (chain?.kind !== 'testnet' && chain?.kind !== 'local-fork') return { status: 'skipped', reason: 'not_testnet' }
  const release = await store.lock(`keeper:${call.entry}:${call.fn}`)
  try {
    const rows = latest(await store.entries({ latestRuns: 200 }))
    if (rows.some((r) => r.entry === call.entry && r.fn === call.fn && ['submitted', 'confirmed'].includes(String(r.status))))
      return { status: 'skipped', reason: 'already_sent' }
    if (rows.filter((r) => Number(r.at) >= now() - DAY_MS && r.status !== 'failed').length >= limits.perDay)
      return { status: 'skipped', reason: 'daily_cap' }
    if ((await client.getChainId()) !== call.chainId) return { status: 'skipped', reason: 'chain_mismatch' }

    const data = encodeFunctionData({ abi: ABI, functionName: call.fn as 'close' | 'abandon' })
    const block = await client.getBlock()
    try { await client.call({ account: signer.address, to: call.to, data, blockNumber: block.number }) }
    catch { return { status: 'skipped', reason: 'simulation_failed' } }
    const [estimate, fees, nonce] = await Promise.all([
      client.estimateGas({ account: signer.address, to: call.to, data }), client.estimateFeesPerGas(),
      client.getTransactionCount({ address: signer.address, blockTag: 'pending' })])
    const gas = (estimate * 12n) / 10n
    if (gas > limits.maxGas) return { status: 'skipped', reason: 'gas_above_limit' }
    if (gas * (fees.maxFeePerGas ?? 0n) > limits.maxCostWei) return { status: 'skipped', reason: 'cost_above_limit' }

    const raw = await signer.signTransaction({ type: 'eip1559', chainId: call.chainId, to: call.to, data, value: 0n, gas, nonce,
      maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas })
    if ((await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` })).toLowerCase() !== signer.address.toLowerCase())
      throw Error('keeper_signer_mismatch')
    const txHash = keccak256(raw)
    const base = { kind: 'keeper_action', entry: call.entry, chainId: call.chainId, to: call.to, fn: call.fn, reason: call.reason,
      from: signer.address, txHash, at: now() }
    // Recorded before broadcast: a crash or a second runner finds it and never sends again.
    await store.append({ ...base, status: 'submitted' })
    try { await client.sendRawTransaction({ serializedTransaction: raw }) } catch { return { status: 'sent', txHash } }
    try {
      const receipt = await client.waitForTransactionReceipt({ hash: txHash, timeout: 30_000, pollingInterval: 1_000 })
      const status = receipt.status === 'success' ? 'confirmed' : 'failed'
      await store.append({ ...base, status, block: String(receipt.blockNumber), verifiedAt: now() })
      return { status, txHash }
    } catch { return { status: 'sent', txHash } }
  } finally { await release() }
}

/** A hash with no receipt this long after sending, while the keeper has nothing pending, was dropped. */
export const KEEPER_UNCONFIRMED_AFTER_MS = 6 * 3_600_000

/** Later runs settle sends that were not confirmed in time. A missing receipt stays submitted until it is
 *  clearly dropped, so a call is never repeated while the first might still land. */
export async function verifyKeeperSends(store: SupervisorStore,
  clientFor: (chainId: number) => Pick<PublicClient, 'getTransactionReceipt' | 'getTransactionCount'>, now = Date.now) {
  for (const r of latest(await store.entries({ latestRuns: 200 })).filter((r) => r.status === 'submitted')) {
    const client = clientFor(Number(r.chainId))
    try {
      const receipt = await client.getTransactionReceipt({ hash: r.txHash as Hex })
      await store.append({ ...r, status: receipt.status === 'success' ? 'confirmed' : 'failed', block: String(receipt.blockNumber), verifiedAt: now() })
    } catch {
      try {
        if (now() - Number(r.at) < KEEPER_UNCONFIRMED_AFTER_MS) continue
        const from = r.from as Address
        const [mined, pending] = await Promise.all([client.getTransactionCount({ address: from, blockTag: 'latest' }),
          client.getTransactionCount({ address: from, blockTag: 'pending' })])
        if (mined === pending) await store.append({ ...r, status: 'failed', failure: 'transaction_unconfirmed', verifiedAt: now() })
      } catch { /* Unreadable: checked again next run. */ }
    }
  }
}
