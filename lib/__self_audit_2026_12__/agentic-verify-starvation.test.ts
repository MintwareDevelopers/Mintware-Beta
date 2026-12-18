// AGENTIC-02 PoC (self-audit 2026-12). Expected to FAIL on current code: verifySubmissions only ever looks at
// the FIRST 20 'submitted' signature records (lib/agentic/console/actions.ts:107). A recorded hash that never
// gets a receipt (wallet "speed up"/cancel replacement, dropped tx, failed Privy broadcast) stays 'submitted'
// forever and keeps its slot, so after 20 such records no newer submission is ever verified.
import { expect, it } from 'vitest'
import { encodeFunctionData, keccak256, type Hex } from 'viem'
import { verifySubmissions } from '@/lib/agentic/console/actions'
import { PREPARED_ACTION_ABI } from '@/lib/web3/artifacts/preparedActions'
import type { SupervisorStore } from '@/lib/agentic/ops/journal'

class MemoryStore implements SupervisorStore {
  readonly root = 'mem'; events: Record<string, unknown>[] = []
  async append(e: unknown) { this.events.push(JSON.parse(JSON.stringify(e))) }
  async entries() { return this.events.map(e => ({ ...e })) }
  async lock() { return async () => {} }
}
const from = `0x${'1'.repeat(40)}`, to = `0x${'2'.repeat(40)}`
const fn = PREPARED_ACTION_ABI.find(f => f.type === 'function' && f.name === 'allocateIdle')!
const data = encodeFunctionData({ abi: PREPARED_ACTION_ABI, functionName: fn.name, args: fn.inputs.map(() => 1n) } as never)
const transaction = { chainId: 46630, to, from, data, value: 0, simulation: { ok: true, block: '1' },
  expiresAt: new Date(Date.now() + 600000).toISOString(), reason: 'test', snapshotBlock: '1' }
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex

it('AGENTIC-02: 20 never-mined submissions permanently starve verification of later actions', async () => {
  const store = new MemoryStore()
  for (let i = 1; i <= 20; i++) await store.append({ kind: 'human_action', id: `stuck-${i}`, entry: 'e', action: 'signature',
    at: i, actor: 'op', evidence: ['x'], txHash: hash(i), status: 'submitted', transaction, itemId: `item-${i}` })
  const good = hash(999)
  await store.append({ kind: 'human_action', id: 'good', entry: 'e', action: 'signature', at: 21, actor: 'op', evidence: ['x'],
    txHash: good, status: 'submitted', transaction, itemId: 'item-good' })
  const blockHash = hash(7777)
  const client = {
    getChainId: async () => 46630,
    getTransactionReceipt: async ({ hash: h }: { hash: Hex }) => {
      if (h !== good) throw Error('TransactionReceiptNotFoundError') // replaced / dropped: never mined
      return { blockHash, blockNumber: 5n, transactionHash: good, to, status: 'success' }
    },
    getTransaction: async ({ hash: h }: { hash: Hex }) => {
      if (h !== good) throw Error('TransactionNotFoundError')
      return { hash: good, blockHash, to, from, chainId: 46630, value: 0n, input: data }
    },
    getBlock: async () => ({ hash: blockHash }),
  }
  // Three supervisor passes; the good, mined transaction should be verified on the first.
  for (let pass = 0; pass < 3; pass++) await verifySubmissions(store, () => client as never)
  const latest = store.events.filter(e => e.id === 'good').at(-1)!
  expect(keccak256(data)).toBeTruthy()
  expect(latest.status).toBe('done') // current code: stays 'submitted' forever
})

it('AGENTIC-02 control: with 19 stuck submissions the same mined transaction IS verified (passes today)', async () => {
  const store = new MemoryStore()
  for (let i = 1; i <= 19; i++) await store.append({ kind: 'human_action', id: `stuck-${i}`, entry: 'e', action: 'signature',
    at: i, actor: 'op', evidence: ['x'], txHash: hash(i), status: 'submitted', transaction, itemId: `item-${i}` })
  const good = hash(999), blockHash = hash(7777)
  await store.append({ kind: 'human_action', id: 'good', entry: 'e', action: 'signature', at: 21, actor: 'op', evidence: ['x'],
    txHash: good, status: 'submitted', transaction, itemId: 'item-good' })
  const client = {
    getChainId: async () => 46630,
    getTransactionReceipt: async ({ hash: h }: { hash: Hex }) => { if (h !== good) throw Error('not found'); return { blockHash, blockNumber: 5n, transactionHash: good, to, status: 'success' } },
    getTransaction: async ({ hash: h }: { hash: Hex }) => { if (h !== good) throw Error('not found'); return { hash: good, blockHash, to, from, chainId: 46630, value: 0n, input: data } },
    getBlock: async () => ({ hash: blockHash }),
  }
  await verifySubmissions(store, () => client as never)
  expect(store.events.filter(e => e.id === 'good').at(-1)!.status).toBe('done')
})
