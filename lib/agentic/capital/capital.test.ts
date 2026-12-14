import { expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createAgenticServer } from '../mcp/server'
import { answer, checkAnswer } from './answer'
import { capitalView } from './facts'
import { readCapital, pin, simulateExit } from './read'
import { scenarios, fixture, wallet, token } from '@/evals/agentic/capital/scenarios'
import type { PublicClient } from 'viem'
it.each(scenarios)('$name produces grounded facts and fallback', ({ snapshot, contains }) => {
  const result = answer(snapshot, 'can I get my money out today?')
  expect(result.sentences.map((s) => s.text).join(' ')).toContain(contains)
  expect(checkAnswer(snapshot, { sentences: result.sentences })).toBe(true)
  expect(
    answer(snapshot, 'what is earning?', {
      kind: 'fixture',
      output: { sentences: result.sentences },
    }).fallback,
  ).toBe(false)
  const view = capitalView(snapshot)
  for (const fact of view.facts)
    for (const path of fact.fields)
      expect(
        path
          .split('/')
          .slice(1)
          .reduce<unknown>((v, key) => (v as Record<string, unknown>)[key], snapshot),
      ).not.toBeUndefined()
})
it.each([
  'Idle funds are earning 9% APY.',
  'You can receive 987654321 units today.',
  'Your savings are guaranteed.',
  'No price risk or impermanent loss.',
  'Held idle, earning returns.',
])('rejects altered claims: %s', (text) => {
  const snapshot = fixture({ activity: 'idle', source: 'none' })
  const fallback = answer(snapshot, '')
  fallback.sentences[0].text = text
  expect(checkAnswer(snapshot, { sentences: fallback.sentences })).toBe(false)
  expect(answer(snapshot, '', { kind: 'recorded', output: fallback }).fallback).toBe(true)
})
it('rejects missing testnet/risk/exit facts and invented citations', () => {
  const s = fixture()
  const raw = answer(s, '')
  expect(
    checkAnswer(s, { sentences: raw.sentences.filter((x) => !x.citations.includes('label')) }),
  ).toBe(false)
  expect(
    checkAnswer(s, { sentences: raw.sentences.map((x) => ({ ...x, citations: ['invented'] })) }),
  ).toBe(false)
})
it('refuses mainnet before any RPC', async () => {
  const getChainId = vi.fn()
  await expect(
    readCapital(wallet, {
      chainId: 8453,
      clients: { 8453: { getChainId } as unknown as PublicClient },
    }),
  ).rejects.toThrow('testnet_required')
  expect(getChainId).not.toHaveBeenCalled()
})
it('pins legacy reads while retaining explicit historical block queries', async () => {
  const calls: unknown[] = []
  const client = {
    readContract: vi.fn(async (x) => {
      calls.push(x)
      return 0n
    }),
    getCode: vi.fn(async (x) => {
      calls.push(x)
      return '0x'
    }),
    simulateContract: vi.fn(async (x) => {
      calls.push(x)
      return {}
    }),
    getBlock: vi.fn(async () => ({ number: 1n })),
  } as unknown as PublicClient
  const p = pin(client, { number: 123n } as Awaited<ReturnType<PublicClient['getBlock']>>)
  await p.readContract({ address: token, abi: [], functionName: 'test' })
  await p.getCode({ address: token })
  await p.simulateContract({ address: token, abi: [], functionName: 'test' })
  expect(calls.every((x) => (x as { blockNumber: bigint }).blockNumber === 123n)).toBe(true)
  expect((await p.getBlock()).number).toBe(123n)
  expect((await p.getBlock({ blockNumber: 1n })).number).toBe(1n)
})
it('uses eth_call from the wallet with full shares and no overrides; distinguishes partial and failure', async () => {
  const simulateContract = vi.fn(async () => ({ result: [50n, 10n, 20n] }))
  const client = { simulateContract } as unknown as PublicClient
  const tokens = [
    { token, decimals: 6 },
    { token, decimals: 18 },
  ]
  expect(await simulateExit(client, token, wallet, '100', 123n, tokens)).toMatchObject({
    status: 'simulated',
    burned: '50',
    partial: true,
  })
  expect(simulateContract.mock.calls[0]).toMatchObject([
    { account: wallet, blockNumber: 123n, args: [100n, wallet, 0n, 0n] },
  ])
  simulateContract.mockRejectedValueOnce(Error('reverted'))
  expect(await simulateExit(client, token, wallet, '100', 123n, tokens)).toMatchObject({
    status: 'unavailable',
    amounts: [],
  })
})
it('MCP returns exactly the shared page facts and refuses mainnet', async () => {
  const view = capitalView(fixture())
  const capital = vi.fn(async () => view)
  const server = createAgenticServer(
    { label: 'fixtures', assets: [], chains: [], admissions: [] },
    {
      capital,
      options: async () => {
        throw Error('unused')
      },
      findings: async () => [],
      close: async () => {},
    },
  )
  const client = new Client({ name: 'capital-eval', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(a)
    await client.connect(b)
    expect(
      (await client.callTool({ name: 'get_capital_view', arguments: { address: wallet } }))
        .structuredContent,
    ).toEqual(view)
    expect(
      (
        await client.callTool({
          name: 'get_capital_view',
          arguments: { address: wallet, chainId: 8453 },
        })
      ).structuredContent,
    ).toMatchObject({ reason: 'testnet_required' })
    expect(capital).toHaveBeenCalledTimes(1)
  } finally {
    await client.close()
    await server.close()
  }
})
it('sums complete harvest history and refuses to turn a failed log read into zero', async () => {
  const { collectedFees } = await import('./read')
  const getContractEvents = vi.fn(async () => [
    { args: { amount0: 2n, amount1: 3n } },
    { args: { amount0: 5n, amount1: 7n } },
  ])
  const client = {
    getCode: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) =>
      blockNumber >= 100n ? '0x1234' : undefined,
    ),
    getContractEvents,
  } as unknown as PublicClient
  const tokens = [
    { token, decimals: 6 },
    { token, decimals: 18 },
  ]
  expect(await collectedFees(client, `0x${'1'.repeat(40)}`, 123n, tokens)).toMatchObject({
    fromBlock: '100',
    throughBlock: '123',
    amounts: [{ amount: '7' }, { amount: '10' }],
  })
  getContractEvents.mockRejectedValueOnce(Error('archive unavailable'))
  expect(await collectedFees(client, `0x${'1'.repeat(40)}`, 123n, tokens)).toMatchObject({
    amounts: null,
    reason: 'historical_logs_unavailable',
  })
})
it('preserves risks when an answer tries to hide the issuer controls', () => {
  const s = fixture({ kind: 'rwa', transferable: false })
  const result = answer(s, 'why stuck?')
  expect(
    checkAnswer(s, { sentences: result.sentences.filter((x) => !x.citations.includes('lp:risk')) }),
  ).toBe(false)
})
