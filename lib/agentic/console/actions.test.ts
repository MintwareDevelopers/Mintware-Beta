import { project } from '../supervisor/inbox'
import { registry } from '../supervisor/registry'
import { beforeEach, expect, it, vi } from 'vitest'
import { encodeFunctionData, TransactionNotFoundError, type PublicClient, type Hex } from 'viem'
import { PREPARED_ACTION_ABI } from '@/lib/web3/artifacts/preparedActions'
import { assertReview, decodedAction, safeOutput } from './action-model'
import { readActions, reviewActions, simulateAction, recordSubmission, verifySubmissions, UNCONFIRMED_AFTER_MS } from './actions'
import type { SupervisorStore } from '../ops/journal'
import { runOnce } from '../supervisor/run'
export const keeper = '0x0000000000000000000000000000000000001234'
export const target = '0x0000000000000000000000000000000000005678'
const hash = `0x${'ab'.repeat(32)}` as Hex, blockHash = `0x${'cd'.repeat(32)}` as Hex
const at = Date.now()
export function preparation(chainId = 84532) {
  return { chainId, to: target, from: keeper,
    data: encodeFunctionData({ abi: PREPARED_ACTION_ABI, functionName: 'postAppraisal', args: [12, 1n, hash, 100n, 0n, '0x1234'] }), value: 0 as const,
    simulation: { ok: true as const, block: '1' }, snapshotBlock: '1', reason: 'Update the approved appraisal to tick 12', expiresAt: new Date(at + 900000).toISOString() }
}
export function inbox(transaction: unknown = preparation()) {
  return { kind: 'inbox', item: { id: 'a'.repeat(64), scope: 'rwa', title: 'Update the approved appraisal to tick 12', type: 'prepared', state: 'open', evidence: ['report:approved'], transaction, createdAt: at, updatedAt: at } }
}
let events: Record<string, unknown>[], store: SupervisorStore
let client: ReturnType<typeof fakeClient>
function fakeClient() {
  return { getChainId: vi.fn(async () => 84532), getBlock: vi.fn(async () => ({ number: 2n, hash: blockHash, timestamp: BigInt(Math.floor(at / 1000)) })), call: vi.fn(async () => ({})),
    getTransactionReceipt: vi.fn(async () => ({ status: 'success', to: target, transactionHash: hash, blockHash, blockNumber: 2n })),
    getTransaction: vi.fn(async () => ({ hash, to: target, from: keeper, chainId: 84532, value: 0n, input: preparation().data, blockHash })),
  }
}
const input = () => { const p = preparation(); return { account: p.from, chainId: p.chainId, to: p.to, data: p.data, value: p.value } }
beforeEach(() => {
  events = [inbox()]
  store = { root: '/tmp/t54-test', entries: vi.fn(async () => events), append: vi.fn(async e => { events.push(e as Record<string, unknown>) }), lock: vi.fn(async () => async () => {}) }
  client = fakeClient()
})
it('projects stable immutable IDs, named decoded arguments and Safe output from bounded hosted rows', async () => {
  const [a] = await readActions(store)
  expect(store.entries).toHaveBeenCalledWith({ latestRuns: 100 })
  expect(decodedAction(a.transaction!).arguments[0]).toEqual({ name: 'tick', type: 'int24', value: '12' })
  expect(safeOutput(a.transaction!).transactions[0]).toEqual({ to: target, value: '0', data: preparation().data })
  expect(reviewActions([...events, inbox()])[0].id).toBe(a.id)
  expect(reviewActions([inbox({ ...preparation(), to: keeper })])[0].id).not.toBe(a.id)
})
it.each(['expired', 'chain', 'account', 'target', 'data', 'value', 'cleared', 'manual', 'unknown-selector'])('refuses %s before RPC', async mode => {
  const p = preparation(), body = input()
  if (mode === 'expired') p.expiresAt = new Date(at - 1).toISOString()
  if (mode === 'chain') body.chainId++
  if (mode === 'account') body.account = target
  if (mode === 'target') body.to = keeper
  if (mode === 'data') body.data = '0x12345678'
  if (mode === 'value') (body as {value: number}).value = 1
  if (mode === 'unknown-selector') p.data = '0x12345678'
  const row = inbox(mode === 'manual' ? { ...p, executable: false } : p)
  if (mode === 'cleared') row.item.state = 'cleared'
  events = [row]
  const a = reviewActions(events, at)[0]
  expect(() => assertReview(a, body, at)).toThrow()
  await expect(simulateAction(store, a.id, body, () => client as unknown as PublicClient)).rejects.toThrow()
  expect(client.call).not.toHaveBeenCalled()
})
it('re-simulates the exact pinned latest state and refuses RPC chain mismatch, failures and mid-call changes', async () => {
  const id = reviewActions(events)[0].id, factory = () => client as unknown as PublicClient
  expect(await simulateAction(store, id, input(), factory)).toMatchObject({ ok: true, block: '2' })
  expect(client.call).toHaveBeenCalledWith({ account: keeper, to: target, data: preparation().data, value: 0n, blockNumber: 2n })
  client.getChainId.mockResolvedValueOnce(46630)
  await expect(simulateAction(store, id, input(), factory)).rejects.toThrow('rpc_chain_mismatch')
  client.call.mockRejectedValueOnce(Error('revert'))
  expect(await simulateAction(store, id, input(), factory)).toMatchObject({ ok: false })
  client.call.mockImplementationOnce(async () => { events.push(inbox({ ...preparation(), to: keeper })); return {} })
  await expect(simulateAction(store, id, input(), factory)).rejects.toThrow('changed')
})
it('records a hash once, rejects a conflicting retry or unlinked account, retains late confirmation', async () => {
  const id = reviewActions(events)[0].id
  await expect(recordSubmission(store, id, hash, 'admin', [target])).rejects.toThrow('account_mismatch')
  await recordSubmission(store, id, hash, 'admin', [keeper], at + 999999)
  await recordSubmission(store, id, hash, 'admin', [keeper])
  expect(events.filter(e => e.kind === 'human_action')).toHaveLength(1)
  expect(reviewActions(events)[0].state).toBe('submitted')
  await expect(recordSubmission(store, id, blockHash, 'admin', [keeper])).rejects.toThrow('conflict')
})
it.each(['success', 'reverted', 'target', 'calldata', 'sender', 'value', 'chain', 'pending', 'reorg'])('verifies receipt %s', async mode => {
  const id = reviewActions(events)[0].id
  await recordSubmission(store, id, hash, 'admin', [keeper])
  if (mode === 'reverted') client.getTransactionReceipt.mockResolvedValueOnce({ ...await client.getTransactionReceipt(), status: 'reverted' })
  const tx = await client.getTransaction()
  if (mode === 'target') tx.to = keeper
  if (mode === 'calldata') tx.input = '0x12345678'
  if (mode === 'sender') tx.from = target
  if (mode === 'value') tx.value = 1n
  if (mode === 'chain') tx.chainId = 46630
  client.getTransaction.mockResolvedValue(tx)
  if (mode === 'pending') client.getTransactionReceipt.mockRejectedValueOnce(Error('not found'))
  if (mode === 'reorg') client.getBlock.mockResolvedValueOnce({ ...await client.getBlock(), hash })
  await verifySubmissions(store, () => client as unknown as PublicClient)
  expect(reviewActions(events)[0].state).toBe(['pending', 'reorg'].includes(mode) ? 'submitted' : mode === 'success' ? 'done' : 'failed')
  if (!['pending', 'reorg'].includes(mode)) expect(await verifySubmissions(store, () => client as unknown as PublicClient)).toEqual([])
})
it('rotates unconfirmed hashes and makes a dropped hash terminal only after the age bound with no pending nonce', async () => {
  const id = reviewActions(events)[0].id
  await recordSubmission(store, id, hash, 'admin', [keeper], at)
  const missing = { ...client, getTransaction: vi.fn(async () => { throw new TransactionNotFoundError({ hash }) }),
    getTransactionReceipt: vi.fn(async () => { throw Error('not found') }), getTransactionCount: vi.fn(async () => 7) }
  const factory = () => missing as unknown as PublicClient
  expect(await verifySubmissions(store, factory, at + 1000)).toEqual([])
  expect(events.at(-1)).toMatchObject({ status: 'submitted', checkedAt: at + 1000 })
  expect(missing.getTransactionCount).not.toHaveBeenCalled()
  missing.getTransactionCount.mockResolvedValueOnce(6) // Sender still has a pending transaction: keep waiting.
  expect(await verifySubmissions(store, factory, at + UNCONFIRMED_AFTER_MS)).toEqual([])
  expect(reviewActions(events, at + 1000)[0].state).toBe('submitted')
  expect(await verifySubmissions(store, factory, at + UNCONFIRMED_AFTER_MS + 1)).toEqual([{ id, status: 'failed' }])
  expect(events.at(-1)).toMatchObject({ status: 'failed', failure: 'transaction_unconfirmed' })
  expect(reviewActions(events, at + 1000)[0].state).toBe('failed')
  const timed = { ...inbox(), item: { ...inbox().item, expiresAt: at + 900000 } }
  expect(project([timed, ...events.slice(1)], at + 900001)[0].state).toBe('expired') // No longer pinned open by a stuck submission.
})
it('next supervisor pass verifies submitted actions even with no due skills', async () => {
  const id = reviewActions(events)[0].id
  await recordSubmission(store, id, hash, 'admin', [keeper])
  events.push(...registry[0].skills.map(skill => ({kind:'supervisor_skill',entry:registry[0].id,skill:skill.name,finishedAt:Date.now()})))
  const run = await runOnce([registry[0]], {}, { runner: async () => ({conditions: [], decisions: 0, automatic: 0, complete: true, evidence: {}}), store, actionClient: () => client as unknown as PublicClient })
  expect(run.verifications).toEqual([{ id, status: 'done' }])
  events.push(inbox()) // A replay of the unchanged local preparation cannot reopen a completed action.
  expect(project(events)[0]).toMatchObject({state: 'cleared', blocking: false})
})

it('refuses a preparation that expires while eth_call is in flight', async () => {
  let now = at
  const id = reviewActions(events, now)[0].id
  client.call.mockImplementationOnce(async () => { now = at + 900001; return {} })
  await expect(simulateAction(store, id, input(), () => client as unknown as PublicClient, () => now)).rejects.toThrow()
})
