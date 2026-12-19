import { describe, expect, it } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import { keccak256, type Hex } from 'viem'
import { KEEPER_LIMITS, KEEPER_UNCONFIRMED_AFTER_MS, runKeeperCall, verifyKeeperSends, type KeeperCall, type KeeperClient } from './keeper'
import { keeperAction } from './kinds'
import type { SupervisorStore } from '@/lib/agentic/ops/journal'

// Anvil's first development key: a public test key with no value anywhere.
const account = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')
const signer = { address: account.address, signTransaction: (tx: Record<string, unknown>) => account.signTransaction(tx as never) }
const OPENING = '0xF5d7d5bcECD6C0372921466523a91E9A120f444E'
const call: KeeperCall = { entry: 'northfield-opening', kind: 'opening', chainId: 84532, to: OPENING, fn: 'close', reason: 'opening-close-due' }
const NOW = 1_800_000_000_000

function memStore(): SupervisorStore & { rows: Record<string, unknown>[]; log: string[] } {
  const rows: Record<string, unknown>[] = [], log: string[] = []
  return { root: 'mem', rows, log, append: async (e) => { rows.push(e as Record<string, unknown>); log.push(`append:${(e as { status: string }).status}`) },
    entries: async () => rows, lock: async () => async () => {} }
}
function fakeClient(log: string[], over: Partial<Record<keyof KeeperClient, unknown>> = {}): KeeperClient {
  return {
    getChainId: async () => 84532,
    getBlock: async () => ({ number: 100n, timestamp: 1n }),
    call: async () => { log.push('simulate'); return {} },
    estimateGas: async () => 60_000n,
    estimateFeesPerGas: async () => ({ maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1_000_000n }),
    getTransactionCount: async () => 0,
    sendRawTransaction: async () => { log.push('broadcast'); return '0x' },
    waitForTransactionReceipt: async () => ({ status: 'success', blockNumber: 101n }),
    getTransactionReceipt: async () => ({ status: 'success', blockNumber: 101n }),
    ...over,
  } as unknown as KeeperClient
}

describe('what the keeper may send', () => {
  it('only anyone-callable, no-argument actions marked for the keeper', () => {
    expect(keeperAction('opening', 'close')).not.toBeNull()
    expect(keeperAction('opening', 'abandon')).not.toBeNull()
    for (const fn of ['pair', 'claim', 'claimTeam']) expect(keeperAction('opening', fn)).toBeNull()
    for (const fn of ['deployLiquidity', 'allocateIdle', 'harvest']) expect(keeperAction('engine', fn)).toBeNull()
    expect(keeperAction('rwa', 'postAppraisal')).toBeNull()
  })
  it('refuses anything else, and any mainnet', async () => {
    const store = memStore(), client = fakeClient(store.log)
    expect(await runKeeperCall({ ...call, fn: 'claimTeam' }, { client, signer, store })).toEqual({ status: 'skipped', reason: 'not_keeper_action' })
    expect(await runKeeperCall({ ...call, kind: 'engine', fn: 'deployLiquidity' }, { client, signer, store })).toEqual({ status: 'skipped', reason: 'not_keeper_action' })
    expect(await runKeeperCall({ ...call, chainId: 8453 }, { client, signer, store })).toEqual({ status: 'skipped', reason: 'not_testnet' })
    expect(store.log).toEqual([])
  })
})

describe('sending', () => {
  it('simulates, records the signed hash, then broadcasts, then confirms', async () => {
    const store = memStore()
    const out = await runKeeperCall(call, { client: fakeClient(store.log), signer, store, now: () => NOW })
    expect(out.status).toBe('confirmed')
    expect(store.log).toEqual(['simulate', 'append:submitted', 'broadcast', 'append:confirmed'])
    expect(store.rows[0]).toMatchObject({ kind: 'keeper_action', entry: 'northfield-opening', fn: 'close', from: account.address, txHash: (out as { txHash: Hex }).txHash })
  })
  it('never sends the same call twice while one is submitted or confirmed', async () => {
    const store = memStore(), client = fakeClient(store.log)
    await runKeeperCall(call, { client, signer, store, now: () => NOW })
    expect(await runKeeperCall(call, { client, signer, store, now: () => NOW })).toEqual({ status: 'skipped', reason: 'already_sent' })
    expect(store.log.filter((x) => x === 'broadcast')).toHaveLength(1)
  })
  it('a failing simulation sends and records nothing', async () => {
    const store = memStore()
    const client = fakeClient(store.log, { call: async () => { throw Error('NotClosable') } })
    expect(await runKeeperCall(call, { client, signer, store })).toEqual({ status: 'skipped', reason: 'simulation_failed' })
    expect(store.rows).toEqual([])
  })
  it('stops at the gas and cost caps', async () => {
    const store = memStore()
    expect(await runKeeperCall(call, { client: fakeClient(store.log, { estimateGas: async () => 1_000_000n }), signer, store })).toEqual({ status: 'skipped', reason: 'gas_above_limit' })
    const pricey = fakeClient(store.log, { estimateFeesPerGas: async () => ({ maxFeePerGas: 10n ** 12n, maxPriorityFeePerGas: 1n }) })
    expect(await runKeeperCall(call, { client: pricey, signer, store })).toEqual({ status: 'skipped', reason: 'cost_above_limit' })
    expect(store.rows).toEqual([])
  })
  it('stops at the daily cap across the platform', async () => {
    const store = memStore()
    for (let i = 0; i < KEEPER_LIMITS.perDay; i++) store.rows.push({ kind: 'keeper_action', entry: `other-${i}`, fn: 'close', txHash: `0x${i}`, status: 'confirmed', at: NOW - 1000 })
    expect(await runKeeperCall(call, { client: fakeClient(store.log), signer, store, now: () => NOW })).toEqual({ status: 'skipped', reason: 'daily_cap' })
  })
  it('refuses an RPC on the wrong chain', async () => {
    const store = memStore()
    expect(await runKeeperCall(call, { client: fakeClient(store.log, { getChainId: async () => 1 }), signer, store })).toEqual({ status: 'skipped', reason: 'chain_mismatch' })
  })
  it('an unconfirmed broadcast stays submitted, so it is not repeated', async () => {
    const store = memStore()
    const out = await runKeeperCall(call, { client: fakeClient(store.log, { sendRawTransaction: async () => { throw Error('timeout') } }), signer, store, now: () => NOW })
    expect(out.status).toBe('sent')
    expect(store.rows.at(-1)?.status).toBe('submitted')
  })
})

describe('settling earlier sends', () => {
  const submitted = { kind: 'keeper_action', entry: 'northfield-opening', fn: 'close', chainId: 84532, from: account.address, txHash: keccak256('0x01'), status: 'submitted', at: NOW }
  it('marks a mined send confirmed', async () => {
    const store = memStore(); store.rows.push({ ...submitted })
    await verifyKeeperSends(store, () => fakeClient([]), () => NOW + 1000)
    expect(store.rows.at(-1)).toMatchObject({ status: 'confirmed', block: '101' })
  })
  it('keeps waiting before the cutoff, then marks a dropped send failed so it can be retried', async () => {
    const store = memStore(); store.rows.push({ ...submitted })
    const missing = () => fakeClient([], { getTransactionReceipt: async () => { throw Error('not found') } })
    await verifyKeeperSends(store, missing, () => NOW + 1000)
    expect(store.rows).toHaveLength(1)
    await verifyKeeperSends(store, missing, () => NOW + KEEPER_UNCONFIRMED_AFTER_MS)
    expect(store.rows.at(-1)).toMatchObject({ status: 'failed', failure: 'transaction_unconfirmed' })
    const again = await runKeeperCall(call, { client: fakeClient(store.log), signer, store, now: () => NOW + KEEPER_UNCONFIRMED_AFTER_MS })
    expect(again.status).toBe('confirmed')
  })
})
