import {
  createWalletClient,
  http,
  encodeFunctionData,
  decodeFunctionResult,
  erc20Abi,
  keccak256,
  type Address,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { assertLocalForkRpc } from '../chains'
import { rpcClient } from '../ops/state'
import { OpsStore } from '../ops/store'
import { abi, readSnapshot, type Snapshot } from './state'
import { authorize, decide, type Decision } from './decide'
import type { Policy } from './policy'
// Public, disposable Anvil fixture keys. No environment/real seat key is accepted.
export const relayer = privateKeyToAccount(`0x${'0'.repeat(63)}1`)
export const member = privateKeyToAccount(`0x${'0'.repeat(63)}2`)
export type Outcome = {
  status: 'reported' | 'simulated' | 'sent' | 'duplicate' | 'escalated'
  hashes: Hex[]
  error?: string
}
export async function execute(
  snapshot: Snapshot,
  policy: Policy,
  decision: Decision,
  options: { rpc: string; executeLocal: boolean; store: OpsStore },
): Promise<Outcome> {
  authorize(snapshot, policy, decision)
  if (decision.action === 'none' || decision.action === 'retune')
    return { status: 'reported', hashes: [] }
  const rpc = assertLocalForkRpc(options.rpc)
  const client = rpcClient(rpc)
  const hashes: Hex[] = []
  try {
    if (
      (await client.getChainId()) !== 31337 ||
      !String(await client.request({ method: 'web3_clientVersion' }))
        .toLowerCase()
        .includes('anvil')
    )
      throw Error('local_anvil_required')
    if (
      snapshot.context.relayer !== relayer.address.toLowerCase() ||
      snapshot.context.member !== member.address.toLowerCase()
    )
      throw Error('local_fixture_accounts_required')
    if (
      decision.action === 'refill' &&
      (await client.readContract({
        address: snapshot.gateway,
        abi,
        functionName: 'refillDone',
        args: [decision.id],
      }))
    )
      return { status: 'duplicate', hashes }
    if ((await client.getBlock()).hash !== snapshot.blockHash) throw Error('new_snapshot_required')
    if (
      options.executeLocal &&
      !(await options.store.claim(
        `cardops:${snapshot.chainId}:${snapshot.gateway}:${snapshot.context.member}:${snapshot.blockHash}:${decision.action}`,
      ))
    )
      return { status: 'duplicate', hashes }
    const account = decision.action === 'refill' ? relayer : member
    const wallet = createWalletClient({
      account,
      transport: http(rpc, { retryCount: 0, fetchOptions: { redirect: 'error' } }),
    })
    const send = async (to: Address, data: Hex) => {
      const request = await wallet.prepareTransactionRequest({
        account,
        chain: null,
        to,
        data,
        value: 0n,
      })
      const raw = await wallet.signTransaction({ ...request, chain: null })
      const hash = keccak256(raw)
      await options.store.append({ kind: 'cardops_send_intent', id: decision.id, raw, hash })
      const sent = await client.sendRawTransaction({ serializedTransaction: raw })
      hashes.push(sent)
      if ((await client.waitForTransactionReceipt({ hash: sent })).status !== 'success')
        throw Error('transaction_reverted')
    }
    if (decision.action === 'refill') {
      const data = encodeFunctionData({
        abi,
        functionName: 'refill',
        args: [decision.id, snapshot.context.member, BigInt(decision.shares)],
      })
      const simulation = await client.call({
        account: account.address,
        to: snapshot.gateway,
        data,
        blockNumber: BigInt(snapshot.block),
      })
      if (
        !simulation.data ||
        decodeFunctionResult({ abi, functionName: 'refill', data: simulation.data }) !==
          BigInt(decision.amount)
      )
        throw Error('partial_payout_risk')
      await options.store.append({
        kind: 'cardops_simulated',
        id: decision.id,
        block: snapshot.block,
        payout: decision.amount,
      })
      if (options.executeLocal) {
        if ((await client.getBlock()).hash !== snapshot.blockHash)
          throw Error('new_snapshot_required')
        await send(snapshot.gateway, data)
      }
    } else {
      const approval = encodeFunctionData({
        abi: erc20Abi,
        functionName: 'approve',
        args: [snapshot.vault, BigInt(decision.amount)],
      })
      await client.call({
        account: account.address,
        to: snapshot.asset,
        data: approval,
        blockNumber: BigInt(snapshot.block),
      })
      // Full deposit simulation needs the exact allowance. Simulation-only cannot mutate it.
      const allowance = await client.readContract({
        address: snapshot.asset,
        abi: erc20Abi,
        functionName: 'allowance',
        args: [member.address, snapshot.vault],
        blockNumber: BigInt(snapshot.block),
      })
      if (!options.executeLocal && allowance < BigInt(decision.amount))
        throw Error('sweep_simulation_requires_local_approval')
      if (options.executeLocal) await send(snapshot.asset, approval)
      const fresh = await readSnapshot(
        snapshot.chainId,
        snapshot.gateway,
        snapshot.vault,
        snapshot.context,
        rpc,
      )
      const checked = decide(fresh, policy)
      if (
        checked.action !== 'sweep' ||
        checked.amount !== decision.amount ||
        checked.shares !== decision.shares
      )
        throw Error('new_snapshot_required_after_approval')
      const data = encodeFunctionData({
        abi,
        functionName: 'deposit',
        args: [BigInt(decision.amount), snapshot.context.member],
      })
      const simulation = await client.call({
        account: account.address,
        to: snapshot.vault,
        data,
        blockNumber: BigInt(fresh.block),
      })
      if (
        !simulation.data ||
        decodeFunctionResult({ abi, functionName: 'deposit', data: simulation.data }) <
          BigInt(decision.shares) ||
        !BigInt(decision.shares)
      )
        throw Error('sweep_share_shortfall')
      await options.store.append({
        kind: 'cardops_simulated',
        id: decision.id,
        block: fresh.block,
        shares: decision.shares,
      })
      if (options.executeLocal) {
        if ((await client.getBlock()).hash !== fresh.blockHash)
          throw Error('new_snapshot_required_before_deposit')
        await send(snapshot.vault, data)
      }
    }
    return { status: options.executeLocal ? 'sent' : 'simulated', hashes }
  } catch (e) {
    return { status: 'escalated', hashes, error: String(e) }
  }
}
