import { decodeEventLog, type Hash } from 'viem'
import { engineAbi, journeyClient, type JourneyClient } from './client'
import type { JourneyPlan } from './prepare'
import { readImpact } from '../monitor/repository'
import { notices, type StoredFinding } from '../monitor/checks'
/** Reconciliation is read-only and remains possible after preparation expires. */
export async function confirm(
  plan: JourneyPlan,
  hash: Hash,
  client: JourneyClient = journeyClient(plan.chainId),
  monitor = readImpact,
) {
  const settlement = await reconcile(plan, hash, client)
  let findingsSincePreparation: StoredFinding[]
  try {
    findingsSincePreparation = await monitor(plan, Math.floor(Date.parse(plan.createdAt) / 1000))
  } catch {
    return {
      ...settlement,
      monitoringNotices: [
        'Monitoring unavailable — re-check before signing any further transaction',
      ],
      findingsSincePreparation: null,
    }
  }
  return {
    ...settlement,
    monitoringNotices: [...new Set(findingsSincePreparation.map((f) => notices[f.kind]))],
    findingsSincePreparation,
  }
}
async function reconcile(plan: JourneyPlan, hash: Hash, client: JourneyClient) {
  const mismatch = { ok: false as const, reason: 'settlement_mismatch' }
  try {
    if ((await client.getChainId()) !== plan.chainId) return mismatch
    const [tx, receipt] = await Promise.all([
      client.getTransaction({ hash }),
      client.getTransactionReceipt({ hash }),
    ])
    const expected = plan.transactions.at(-1)!
    const same = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase()
    if (
      !same(tx.hash, hash) ||
      !same(receipt.transactionHash, hash) ||
      tx.chainId !== plan.chainId ||
      !same(tx.from, plan.wallet) ||
      !same(tx.to, expected.to) ||
      !same(tx.input, expected.data) ||
      tx.value !== 0n ||
      receipt.status !== 'success' ||
      !same(receipt.from, plan.wallet) ||
      !same(receipt.to, expected.to) ||
      tx.blockHash !== receipt.blockHash ||
      receipt.blockNumber <= BigInt(plan.block)
    )
      return mismatch
    const block = await client.getBlock({ blockHash: receipt.blockHash })
    if (
      Number(block.timestamp) * 1000 > Date.parse(plan.expiresAt) ||
      Number(block.timestamp) * 1000 < Date.parse(plan.createdAt) - 15000
    )
      return mismatch
    const events = receipt.logs
      .filter((l) => same(l.address, plan.engine))
      .flatMap((l) => {
        try {
          return [decodeEventLog({ abi: engineAbi, data: l.data, topics: l.topics, strict: true })]
        } catch {
          return []
        }
      })
      .filter((e) => e.eventName === (plan.intent.kind === 'deposit' ? 'Deposited' : 'Withdrawn'))
    if (events.length !== 1) return mismatch
    const event = events[0]
    if (!same(event.args.account, plan.wallet)) return mismatch
    if (event.eventName === 'Deposited' && plan.intent.kind === 'deposit') {
      const e = event.args
      if (
        e.amount0 !== BigInt(plan.intent.amount0) ||
        e.amount1 !== BigInt(plan.intent.amount1) ||
        e.shares < BigInt(plan.quote.minShares)
      )
        return mismatch
      return {
        ok: true as const,
        hash,
        event: 'Deposited',
        shares: e.shares.toString(),
        amount0: e.amount0.toString(),
        amount1: e.amount1.toString(),
      }
    }
    if (event.eventName === 'Withdrawn' && plan.intent.kind === 'withdraw') {
      const e = event.args
      if (
        !same(e.recipient, plan.intent.recipient) ||
        e.sharesBurned === 0n ||
        e.sharesBurned > BigInt(plan.intent.shares) ||
        e.amount0 < BigInt(plan.quote.minAmount0) ||
        e.amount1 < BigInt(plan.quote.minAmount1)
      )
        return mismatch
      return {
        ok: true as const,
        hash,
        event: 'Withdrawn',
        shares: e.sharesBurned.toString(),
        amount0: e.amount0.toString(),
        amount1: e.amount1.toString(),
        partial: e.sharesBurned < BigInt(plan.intent.shares),
      }
    }
    return mismatch
  } catch {
    return { ok: false as const, reason: 'receipt_unavailable' }
  }
}
