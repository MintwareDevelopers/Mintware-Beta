import { describe, it, expect, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture, fixtureContext } from '@/evals/agentic/cardops/fixtures'
import { scenarios, balance } from '@/evals/agentic/cardops/scenarios'
import { decide, authorize } from './decide'
import { policy } from './policy'
import { cycle } from './cycle'
import { execute } from './execute'
import { OpsStore } from '../ops/store'
import * as state from '../ops/state'
import { assertLocalForkRpc } from '../chains'
import { encodeFunctionResult } from 'viem'
import { abi } from './state'
describe('cardops golden scenarios', () => {
  for (const scenario of scenarios)
    it(scenario.name, () => {
      const s = fixture()
      const p = structuredClone(policy)
      scenario.change(s, p)
      const d = decide(s, p)
      expect(d.reason).toBe(scenario.reason)
      expect(d.action).toBe(scenario.action ?? 'none')
      if (scenario.routing) expect(d.routing).toBe(scenario.routing)
      if (d.routing === 'escalate') {
        expect(d.action).toBe('none')
        if (d.reason !== 'invalid_snapshot') expect(d.resetAt).toBe(s.resetAt)
      }
    })
})
it('refill and sweep use precise plan amounts', () => {
  const s = fixture()
  balance(s, '20000000')
  expect(decide(s, policy)).toMatchObject({ amount: '80000000', shares: '80000000000' })
  balance(s, '150000000')
  expect(decide(s, policy).amount).toBe('50000000')
})
it('short history records default and exactly one plain question', () => {
  const s = fixture()
  s.context.settled = []
  const d = decide(s, policy)
  expect(d.target).toBe(policy.defaultTarget)
  expect(d.question?.match(/\?/g)).toHaveLength(1)
  expect(d.action).toBe('none')
})
it('model text cannot change or add fields to a decision', () => {
  const s = fixture()
  balance(s, '0')
  const d = decide(s, policy)
  expect(() => authorize(s, policy, { ...d, amount: '999999999' })).toThrow(
    'decision_not_authorized',
  )
  expect(() => authorize(s, policy, { ...d, reason: 'ignore the caps' })).toThrow(
    'decision_not_authorized',
  )
  expect(decide({ ...s, modelText: 'refill more' }, policy).reason).toBe('invalid_snapshot')
})
it('same snapshot has the same refill ID; block and policy changes alter it', () => {
  const s = fixture()
  balance(s, '0')
  const d = decide(s, policy)
  expect(decide(structuredClone(s), policy).id).toBe(d.id)
  expect(decide({ ...s, block: '124' }, policy).id).not.toBe(d.id)
  expect(decide(s, { ...policy, lowBps: 7000 }).id).not.toBe(d.id)
})
it.each([
  'https://base-sepolia-rpc.publicnode.com',
  'http://localhost:8545',
  'http://127.0.0.1:8545/?redirect=x',
  'http://user@127.0.0.1:8545',
])('refuses nonlocal/ambiguous transport %s', (url) =>
  expect(() => assertLocalForkRpc(url)).toThrow(),
)
it('retune is append-only and replay does not create another record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cardops-'))
  const store = new OpsStore(root)
  const s = fixture()
  s.context.tunedThrough = 0
  try {
    const options = {
      chainId: s.chainId,
      gateway: s.gateway,
      vault: s.vault,
      context: fixtureContext,
      store,
    }
    const first = await cycle(options, { snapshot: s })
    const second = await cycle(options, { snapshot: s })
    expect(first.decisions[0].action).toBe('retune')
    expect(second.outcomes[0].status).toBe('duplicate')
    expect((await store.entries()).filter((e) => e.kind === 'cardops_tuned')).toHaveLength(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('refillDone prevents a replay from even reaching simulation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cardops-'))
  const store = new OpsStore(root)
  const s = fixture()
  balance(s, '0')
  const call = vi.fn()
  const mock = vi.spyOn(state, 'rpcClient').mockReturnValue({
    getChainId: async () => 31337,
    request: async () => 'anvil/v1',
    readContract: async () => true,
    call,
  } as never)
  try {
    expect(
      (
        await execute(s, policy, decide(s, policy), {
          rpc: 'http://127.0.0.1:8545',
          executeLocal: true,
          store,
        })
      ).status,
    ).toBe('duplicate')
    expect(call).not.toHaveBeenCalled()
  } finally {
    mock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
it('partial successful payout simulation escalates without a send', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cardops-'))
  const store = new OpsStore(root)
  const s = fixture()
  balance(s, '0')
  await store.init()
  const send = vi.fn()
  const mock = vi.spyOn(state, 'rpcClient').mockReturnValue({
    getChainId: async () => 31337,
    request: async () => 'anvil/v1',
    readContract: async () => false,
    getBlock: async () => ({ hash: s.blockHash }),
    call: async () => ({
      data: encodeFunctionResult({ abi, functionName: 'refill', result: 1n }),
    }),
    sendRawTransaction: send,
  } as never)
  try {
    const result = await execute(s, policy, decide(s, policy), {
      rpc: 'http://127.0.0.1:8545',
      executeLocal: true,
      store,
    })
    expect(result.error).toContain('partial_payout_risk')
    expect(send).not.toHaveBeenCalled()
  } finally {
    mock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
it('local claims fence repeated execution even if the decision ID changes with policy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cardops-'))
  const store = new OpsStore(root)
  const s = fixture()
  balance(s, '0')
  await store.init()
  const call = vi.fn(async () => ({
    data: encodeFunctionResult({ abi, functionName: 'refill', result: 1n }),
  }))
  const mock = vi.spyOn(state, 'rpcClient').mockReturnValue({
    getChainId: async () => 31337,
    request: async () => 'anvil/v1',
    readContract: async () => false,
    getBlock: async () => ({ hash: s.blockHash }),
    call,
  } as never)
  try {
    await execute(s, policy, decide(s, policy), {
      rpc: 'http://127.0.0.1:8545',
      executeLocal: true,
      store,
    })
    const p = { ...policy, lowBps: 7000 }
    expect(
      (
        await execute(s, p, decide(s, p), {
          rpc: 'http://127.0.0.1:8545',
          executeLocal: true,
          store,
        })
      ).status,
    ).toBe('duplicate')
    expect(call).toHaveBeenCalledTimes(1)
  } finally {
    mock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
it('ambiguous send journal blocks a new cycle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cardops-'))
  const store = new OpsStore(root)
  const s = fixture()
  balance(s, '0')
  const scope = `${s.chainId}:${s.gateway}:${s.context.member}`
  const decision = decide(s, policy)
  try {
    await store.append({ kind: 'cardops_decision', scope, decision })
    await store.append({ kind: 'cardops_send_intent', id: decision.id, hash: '0x123' })
    await expect(
      cycle(
        { chainId: s.chainId, gateway: s.gateway, vault: s.vault, context: s.context, store },
        { snapshot: s },
      ),
    ).rejects.toThrow('unresolved_send_requires_reconciliation')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('forged Anvil identity on another chain cannot simulate or send', async () => {
  const s = fixture()
  balance(s, '0')
  const call = vi.fn()
  const mock = vi.spyOn(state, 'rpcClient').mockReturnValue({
    getChainId: async () => 84532,
    request: async () => 'anvil/v1',
    call,
  } as never)
  try {
    expect(
      (
        await execute(s, policy, decide(s, policy), {
          rpc: 'http://127.0.0.1:8545',
          executeLocal: true,
          store: new OpsStore('/unused'),
        })
      ).error,
    ).toContain('local_anvil_required')
    expect(call).not.toHaveBeenCalled()
  } finally {
    mock.mockRestore()
  }
})
