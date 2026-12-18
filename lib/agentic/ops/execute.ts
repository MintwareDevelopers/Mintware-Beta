import { currentExecution } from '../supervisor/budget'
import { errorClass } from '../supervisor/errors'
import { venueAbi } from './venues'
import { activeKeeper, decisionHash, reasonCode } from './keeper'
import {
  createWalletClient,
  encodeFunctionData,
  http,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
} from 'viem'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { assertLocalForkRpc } from '../chains'
import { abi, rpcClient, type OpsSnapshot } from './state'
import { decide, type Decision } from './decide'
import type { Policy } from './policy'
export type Prepared = {
  chainId: number
  to: Address
  data: Hex
  value: 0
  from: Address
  simulation: { ok: true; block: string }
  reason: string
  expiresAt: string
  snapshotBlock: string
}
export type Outcome = {
  decision: Decision
  status: 'reported' | 'prepared' | 'sent' | 'escalated'
  simulation?: { ok: boolean; block: string; error?: string }
  decisionHash?: Hex
  txHash?: Hex
  prepared?: Prepared
  error?: string
}
export function calldata(decision: Decision, keeperHash?: Hex): Hex {
  if (decision.action === 'none' || decision.action === 'rebalance_venues') throw Error('not_an_action')
  return encodeFunctionData({
    abi,
    functionName: keeperHash ? (decision.action === 'allocateIdle' ? 'keeperAllocateIdle' : 'keeperDeployLiquidity') : decision.action,
    args: [...decision.params.map((policy) =>
      typeof policy === 'boolean' ? policy : BigInt(policy)),
      ...(keeperHash ? [reasonCode(decision), keeperHash] : [])] as never,
  })
}
/** An ephemeral account is intentionally gas-only: no ambient wallet/private-key env is accepted. */
export function operatorAccount() {
  return privateKeyToAccount(generatePrivateKey())
}
export async function executeDecision(
  snapshot: OpsSnapshot,
  policy: Policy,
  decision: Decision,
  options: {
    client: PublicClient
    prepareForReview?: boolean
    executeLocal: boolean
    rpc?: string
    operator?: PrivateKeyAccount
    now?: number
    beforeSend?: (raw: Hex, hash: Hex) => Promise<void>
  },
): Promise<Outcome> {
  const now = options.now ?? Date.now()
  const hash = decisionHash(snapshot, policy, decision)
  if (
    !decide(snapshot, policy).some(
      (expected) => JSON.stringify(expected) === JSON.stringify(decision),
    )
  )
    throw Error('decision_not_authorized')
  if (decision.mode === 'none') return { decision: decision, decisionHash: hash, status: 'reported' }
  if (options.executeLocal) assertLocalForkRpc(options.rpc ?? '')
  const venueAction = decision.action === 'rebalance_venues'
  const venue = venueAction ? snapshot.venueAdapters?.find(v => v?.address.toLowerCase() === String(decision.params[0]).toLowerCase()) : null
  if (venueAction && (!venue || (options.executeLocal && options.operator?.address.toLowerCase() !== venue.keeper.toLowerCase()))) throw Error('venue_keeper_required')
  const to = (venue?.address ?? snapshot.engine) as Address
  const ownerAction = decision.action === 'deployLiquidity' || decision.action === 'allocateIdle'
  if ((ownerAction && decision.mode !== 'prepare') || (!ownerAction && decision.mode !== 'execute'))
    throw Error('authority_violation')
  if (options.operator?.address.toLowerCase() === snapshot.owner.toLowerCase())
    throw Error('owner_cannot_be_operator')
  // Execution always constructs its own local transport; caller-supplied clients can only simulate.
  const client = options.executeLocal ? rpcClient(assertLocalForkRpc(options.rpc!)) : options.client
  if (
    options.executeLocal &&
    ((await client.getChainId()) !== 31337 ||
      !String(await client.request({ method: 'web3_clientVersion' }))
        .toLowerCase()
        .includes('anvil'))
  )
    throw Error('local_anvil_required')
  const keeperAction = ownerAction && activeKeeper(snapshot) && (
    options.executeLocal ? options.operator?.address.toLowerCase() === snapshot.keeper!.address.toLowerCase() : !!options.prepareForReview)
  // recallIdle is owner/confirmed-keeper only on-chain (self-audit ENGINE-02): simulate it from that seat, and
  // send it locally only when the operator IS the active keeper; otherwise prepare it for review.
  const recallAction = decision.action === 'recallIdle'
  const recallSeat = (activeKeeper(snapshot) ? snapshot.keeper!.address : snapshot.owner) as Address
  const keeperRecall = recallAction && options.executeLocal && !!activeKeeper(snapshot)
    && options.operator?.address.toLowerCase() === snapshot.keeper!.address.toLowerCase()
  const from = venueAction ? venue!.keeper as Address : ownerAction && !keeperAction
    ? (snapshot.owner as Address)
    : recallAction ? (keeperRecall ? options.operator!.address : recallSeat)
    : !options.executeLocal && options.prepareForReview ? (activeKeeper(snapshot) ? snapshot.keeper!.address : snapshot.owner) as Address
    : options.operator?.address ?? '0x000000000000000000000000000000000000bEEF'
  const block = BigInt(snapshot.block)
  try {
    const data = venueAction ? encodeFunctionData({abi:venueAbi,functionName:'rebalance',args:[venue!.venues.map(v=>v.address as Address),decision.params.slice(1).map(Number),reasonCode(decision),hash]}) : calldata(decision, keeperAction ? hash : undefined)
    if ((await client.getBlock({ blockNumber: block })).hash !== snapshot.blockHash)
      throw Error('snapshot_reorg')
    await client.call({
      account: from,
      to,
      data,
      value: 0n,
      blockNumber: block,
    })
    const simulation = { ok: true as const, block: snapshot.block }
    if (!options.executeLocal && !options.prepareForReview) return { decision: decision, decisionHash: hash, status: 'reported', simulation }
    if (now >= snapshot.timestamp * 1000 + 15 * 60 * 1000) throw Error('snapshot_expired')
    if ((!options.executeLocal && options.prepareForReview) || (ownerAction && !keeperAction) || (recallAction && !keeperRecall))
      return {
        decision: decision, decisionHash: hash,
        status: 'prepared',
        simulation,
        prepared: {
          chainId: snapshot.chainId,
          to,
          data,
          value: 0,
          from,
          simulation,
          reason: decision.reason,
          expiresAt: new Date(
            Math.min(now + 15 * 60 * 1000, snapshot.timestamp * 1000 + 15 * 60 * 1000),
          ).toISOString(),
          snapshotBlock: snapshot.block,
        },
      }
    if (!options.operator || !options.beforeSend)
      throw Error('durable_journal_and_operator_required')
    // A fresh latest-state preflight supplements the mandatory pinned eth_call.
    if ((await client.getBlock()).hash !== snapshot.blockHash)
      throw Error('new_snapshot_required_before_send')
    await client.call({ account: from, to, data, value: 0n })
    const wallet = createWalletClient({
      account: options.operator,
      transport: http(assertLocalForkRpc(options.rpc!), {
        retryCount: 0,
        fetchOptions: { redirect: 'error' },
      }),
    })
    const request = await wallet.prepareTransactionRequest({
      account: options.operator,
      chain: null,
      to,
      data,
      value: 0n,
    })
    const serialized = await wallet.signTransaction({ ...request, chain: null })
    const { keccak256 } = await import('viem')
    await options.beforeSend(serialized, keccak256(serialized))
    const txHash = await client.sendRawTransaction({ serializedTransaction: serialized })
    const receipt = await client.waitForTransactionReceipt({ hash: txHash })
    if (receipt.status !== 'success')
      return {
        decision: decision, decisionHash: hash,
        status: 'escalated',
        simulation,
        txHash,
        error: 'transaction_reverted',
      }
    return { decision: decision, decisionHash: hash, status: 'sent', simulation, txHash }
  } catch (error) {
    return {
      decision: decision, decisionHash: hash,
      status: 'escalated',
      simulation: {
        ok: false,
        block: snapshot.block,
        error: currentExecution() ? errorClass(error) : error instanceof Error ? error.message : String(error),
      },
      error: currentExecution() ? errorClass(error) : error instanceof Error ? error.message : String(error),
    }
  }
}
