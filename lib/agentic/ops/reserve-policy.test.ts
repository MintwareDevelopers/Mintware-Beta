import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicClient } from 'viem'
import { readReserveState } from './reserve-policy'
import { SnapshotSchema } from './state'
import { decide } from './decide'
import { snapshot, policy as opsPolicy } from '@/evals/agentic/ops/fixtures'
import { normalize } from '../supervisor/adapters'
import { reconcile, project } from '../supervisor/inbox'
import { registry } from '../supervisor/registry'
import { OpsStore } from './store'
import { capitalFacts } from '../capital/facts'
import { answer, checkAnswer } from '../capital/answer'
import { fixture } from '@/evals/agentic/capital/scenarios'

const engine = `0x${'1'.repeat(40)}` as const
const policy = `0x${'2'.repeat(40)}` as const
const reserve = `0x${'3'.repeat(40)}` as const
function fixtureClient() {
  const calls: { functionName: string; blockNumber: bigint }[] = []
  const values: Record<string, unknown> = {
    policy, reserveAddress: reserve, quoteAsset: engine, totalNav: 120_000_000n,
    reserveTerms: [reserve, 5000n, 30_000_000n],
    reserveState: [20n, 100n, 5000n, 30_000_000n, 10_000_000n], decimals: 6,
  }
  const client = { readContract: async (args: {functionName: string; blockNumber: bigint}) => {
    calls.push(args)
    if (!(args.functionName in values)) throw Error('unexpected read')
    return values[args.functionName]
  }} as unknown as PublicClient
  return { client, calls, values }
}

it('pins every reserve read, verifies cached identity and preserves quote units', async () => {
  const { client, calls, values } = fixtureClient()
  const result = await readReserveState(client, engine, 42n)
  expect(result).toMatchObject({ value: '20000000', absoluteCap: '30000000', headroom: '10000000', ratioBps: 5000 })
  expect(calls).toHaveLength(7)
  expect(calls.every(c => c.blockNumber === 42n)).toBe(true)
  expect(SnapshotSchema.parse({...snapshot, reserve: result}).reserve).toEqual(result)
  values.reserveAddress = engine
  await expect(readReserveState(client, engine, 42n)).rejects.toThrow('reserve_policy_mismatch')
})

it('renders actual capital, ratio and cap as closed facts; no reserve action is introduced', async () => {
  const r = await readReserveState(fixtureClient().client, engine, 42n)
  const capital = fixture()
  capital.positions[0].reserve = r
  const text = capitalFacts(capital).find(f => f.id.endsWith(':reserve'))!.text
  expect(text).toContain("Mintware's own capital in this market: 20 (cap 30)")
  expect(text).toContain("50% of other holders' shares")
  expect(checkAnswer(capital, {sentences: answer(capital, 'what capital?').sentences})).toBe(true)
  expect(decide({...snapshot, reserve: r}, opsPolicy)).toEqual(decide(snapshot, opsPolicy))
})

it('updates one nonblocking inbox notice after inflows, exits and unavailable reads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reserve-inbox-'))
  try {
    const store = new OpsStore(directory)
    const r = await readReserveState(fixtureClient().client, engine, 42n)
    for (const [i, state] of [r, {...r, headroom: '0'}, null].entries()) {
      const result = normalize(registry[0], 'ops', {snapshot: {reserve: state}})
      expect(result.conditions).toHaveLength(1)
      expect(result.conditions[0]).toMatchObject({audience: 'operations', type: 'notice'})
      await reconcile(store, 'reserve:ops', result.conditions, 1000 + i)
      const items = project(await store.entries(), 1000 + i)
      expect(items).toHaveLength(1)
      expect(items[0].blocking).toBe(false)
      expect(items[0].title).toContain(state === null ? 'headroom is unknown' : `Reserve headroom: ${i === 0 ? 10 : 0}`)
    }
  } finally { await rm(directory, {recursive: true, force: true}) }
})

it('never invents a zero for unavailable or legacy reserve reads', async () => {
  const client = {readContract: async () => { throw Error('legacy_or_unavailable') }} as unknown as PublicClient
  await expect(readReserveState(client, engine, 42n)).rejects.toThrow('legacy_or_unavailable')
  const capital = fixture()
  capital.positions[0].reserve = null
  expect(capitalFacts(capital).find(f => f.id.endsWith(':reserve'))!.text).toContain('unavailable')
  expect(SnapshotSchema.parse({...snapshot, reserve: null}).reserve).toBeNull()
})

it('shows a reserve over its cap honestly and handles empty supply', async () => {
  const {client, values} = fixtureClient()
  values.reserveState = [40n, 80n, 5000n, 30_000_000n, 0n]
  expect(await readReserveState(client, engine, 42n)).toMatchObject({value: '40000000', absoluteCap: '30000000', headroom: '0'})
  values.reserveState = [0n, 0n, 5000n, 30_000_000n, 0n]
  expect((await readReserveState(client, engine, 42n)).value).toBe('0')
})
