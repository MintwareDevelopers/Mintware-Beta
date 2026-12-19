// Rehearsal on a local copy of Base Sepolia: move time past the live opening's close date and let the keeper do
// what it would do on the day. Nothing is sent to Base Sepolia itself.
import { it, expect } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import type { PublicClient } from 'viem'
import { startFork, ForkUnavailable } from '@/lib/agentic/demo/runtime'
import { rpcClient } from '@/lib/agentic/ops/state'
import { openingClock } from './opening-clock'
import { openingDeadlines, REFUND_GRACE_SECS } from './deadlines'
import { runKeeperCall } from './keeper'
import type { SupervisorStore } from '@/lib/agentic/ops/journal'

const OPENING = '0xF5d7d5bcECD6C0372921466523a91E9A120f444E'
// Anvil's first development key, funded only on the local fork.
const account = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')
const signer = { address: account.address, signTransaction: (tx: Record<string, unknown>) => account.signTransaction(tx as never) }
const memStore = (): SupervisorStore & { rows: Record<string, unknown>[] } => {
  const rows: Record<string, unknown>[] = []
  return { root: 'mem', rows, append: async (e) => { rows.push(e as Record<string, unknown>) }, entries: async () => rows, lock: async () => async () => {} }
}

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)('keeper closes the live opening after its close date, and switches it to refunds after the grace', async (test) => {
  const upstream = process.env.BASE_SEPOLIA_RPC_URL!
  let block: number
  try { block = Number(await rpcClient(upstream).getBlockNumber()) } catch (e) { console.warn(`not run: fork RPC unavailable: ${e}`); test.skip(); return }
  let fork: Awaited<ReturnType<typeof startFork>>
  try { fork = await startFork(upstream, block) } catch (e) { if (e instanceof ForkUnavailable) { console.warn(e.message); test.skip(); return } throw e }
  const prevRpc = process.env.AGENTIC_LOCAL_FORK_RPC_URL
  process.env.AGENTIC_LOCAL_FORK_RPC_URL = fork.url
  try {
    const client = fork.client as unknown as PublicClient
    const rpc = (method: string, params: unknown[] = []) => client.request({ method: method as never, params: params as never })
    const warpTo = async (t: number) => { await rpc('evm_setNextBlockTimestamp', [t]); await rpc('evm_mine') }
    const before = await openingClock(client, OPENING, true)
    expect(before.phase).toBe('pairing')
    const call = (fn: 'close' | 'abandon') => ({ entry: 'northfield-opening', kind: 'opening' as const, chainId: 31337, to: OPENING as `0x${string}`, fn, reason: fn })
    const snapshot = await rpc('evm_snapshot')

    // Before the close date the keeper's simulation fails, so it sends nothing.
    const early = memStore()
    expect(await runKeeperCall(call('close'), { client, signer, store: early })).toEqual({ status: 'skipped', reason: 'simulation_failed' })
    expect(early.rows).toEqual([])

    // On the day: the deadlines check asks for close(), the keeper sends it once.
    await warpTo(before.closesAt + 60)
    const due = await openingClock(client, OPENING, true)
    expect(openingDeadlines(due, due.now).map((f) => f.action)).toEqual(['close'])
    const store = memStore()
    const sent = await runKeeperCall(call('close'), { client, signer, store })
    expect(sent.status).toBe('confirmed')
    const after = await openingClock(client, OPENING, true)
    // Nobody paired on testnet, so it missed its minimum and everyone (only the team) can take their money back.
    expect(['opened', 'missed']).toContain(after.phase)
    expect(openingDeadlines(after, after.now).filter((f) => f.action)).toEqual([])
    expect(await runKeeperCall(call('close'), { client, signer, store })).toEqual({ status: 'skipped', reason: 'already_sent' })

    // Had nobody closed it for 14 days, the keeper would switch it to refunds instead.
    await rpc('evm_revert', [snapshot])
    await warpTo(before.closesAt + REFUND_GRACE_SECS + 60)
    const late = await openingClock(client, OPENING, true)
    expect(openingDeadlines(late, late.now).map((f) => f.action)).toEqual(['abandon'])
    const refunds = await runKeeperCall(call('abandon'), { client, signer, store: memStore() })
    expect(refunds.status).toBe('confirmed')
    expect((await openingClock(client, OPENING, true)).phase).toBe('missed')
  } finally {
    if (prevRpc === undefined) delete process.env.AGENTIC_LOCAL_FORK_RPC_URL; else process.env.AGENTIC_LOCAL_FORK_RPC_URL = prevRpc
    await fork.close()
  }
}, 120_000)
