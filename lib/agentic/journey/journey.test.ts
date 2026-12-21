import { describe, it, expect, vi } from 'vitest'
import { decodeFunctionData, erc20Abi } from 'viem'
import { evaluate } from '../../../evals/agentic/journey/evaluate'
import {
  fixture,
  provider,
  settledClient,
  hash,
  now,
  wallet,
} from '../../../evals/agentic/journey/fixtures'
import { prepare } from './prepare'
import { confirm } from './confirm'
import { explain, journeyFixtureProvider } from './explain'
import { IntentSchema } from './intent'
import { digest } from '../launch/artifact'
import { ownedDisclosures } from '../launch/owned'
import { chainIds } from '../chains'
it('passes the offline golden corpus', async () => {
  const report = await evaluate()
  expect(report.passed).toBe(report.cases)
})
describe('intent validation', () => {
  it.each([0, 501, 1.2])('rejects slippage %s', (slippageBps) =>
    expect(() =>
      IntentSchema.parse({ kind: 'deposit', amount0: '1', amount1: '0', slippageBps }),
    ).toThrow(),
  )
  it.each(['-1', '1.5', '01', (2n ** 256n).toString()])('rejects amount %s', (amount0) =>
    expect(() =>
      IntentSchema.parse({ kind: 'deposit', amount0, amount1: '0', slippageBps: 1 }),
    ).toThrow(),
  )
  it('rejects empty deposit and zero recipient', () => {
    expect(() =>
      IntentSchema.parse({ kind: 'deposit', amount0: '0', amount1: '0', slippageBps: 1 }),
    ).toThrow()
    expect(() =>
      IntentSchema.parse({
        kind: 'withdraw',
        shares: '1',
        recipient: `0x${'0'.repeat(40)}`,
        slippageBps: 1,
      }),
    ).toThrow()
  })
})
it('pins all balance, allowance, permission and simulation reads', async () => {
  const f = fixture()
  expect((await prepare(f.input, provider(), f.options)).ok).toBe(true)
  expect(f.reads.length).toBeGreaterThan(5)
  for (const r of f.reads) expect(r.blockNumber).toBe(100n)
})
it('exact approval, digest binding and floor rounding', async () => {
  const f = fixture()
  const r = await prepare(f.input, provider(), f.options)
  if (!r.ok) throw Error('expected plan')
  const approval = decodeFunctionData({ abi: erc20Abi, data: r.plan.transactions[0].data })
  expect(approval.args).toEqual([f.input.engine, 100000000n])
  expect(r.plan.quote.minShares).toBe('99000000')
  expect(Date.parse(r.plan.expiresAt) - now).toBeLessThanOrEqual(60000)
  for (const change of [
    { block: '101' },
    { expiresAt: new Date(now + 120000).toISOString() },
    { transactions: r.plan.transactions.map((t) => ({ ...t, value: '1' })) },
    { chainId: chainIds.robinhoodTestnet },
  ])
    expect(digest({ ...r.plan, ...change })).not.toBe(r.digest)
})
it('skips an already sufficient allowance', async () => {
  const f = fixture()
  f.state.allowance = 100000000n
  const r = await prepare(f.input, provider(), f.options)
  expect(r.ok && r.plan.transactions.length).toBe(1)
})
it('approval for both tokens is exact', async () => {
  const f = fixture()
  f.input.intent = { kind: 'deposit', amount0: '100000000', amount1: '100000000', slippageBps: 100 }
  const r = await prepare(f.input, provider(), f.options)
  expect(r.ok && r.plan.transactions.length).toBe(3)
})
it('fails closed when allowance layout cannot be proven', async () => {
  const f = fixture()
  const read = f.client.readContract
  f.client.readContract = vi.fn(async (args) =>
    args.functionName === 'allowance' ? 0n : read(args),
  ) as typeof read
  const r = await prepare(f.input, provider(), f.options)
  expect(r).toMatchObject({ ok: false, eligibility: { reason: 'quote_unavailable' } })
})
it('simulation revert never falls back to a successful preparation', async () => {
  const f = fixture()
  f.state.simulationFails = true
  expect(await prepare(f.input, provider(), f.options)).toMatchObject({
    ok: false,
    eligibility: { reason: 'quote_unavailable' },
  })
})
it('rejects observation expiry during work', async () => {
  const f = fixture()
  let calls = 0
  f.options.now = () => now + (++calls > 4 ? 61000 : 0)
  expect(await prepare(f.input, provider(), f.options)).toMatchObject({
    ok: false,
    eligibility: { reason: 'observation_expired' },
  })
})
it('rejects stale head', async () => {
  const f = fixture()
  f.client.getBlock = vi.fn(async () => ({
    timestamp: BigInt(now / 1000 - 61),
  })) as unknown as typeof f.client.getBlock
  expect(await prepare(f.input, provider(), f.options)).toMatchObject({
    ok: false,
    eligibility: { reason: 'observation_expired' },
  })
})
it('rejects wrong RPC chain', async () => {
  const f = fixture()
  f.client.getChainId = async () => chainIds.base
  expect(await prepare(f.input, provider(), f.options)).toMatchObject({
    ok: false,
    eligibility: { reason: 'chain_mismatch' },
  })
})
it('rejects insufficient shares', async () => {
  const f = fixture()
  f.state.shares = 0n
  f.input.intent = { kind: 'withdraw', shares: '1', recipient: wallet, slippageBps: 1 }
  expect(await prepare(f.input, provider(), f.options)).toMatchObject({
    ok: false,
    eligibility: { reason: 'insufficient_shares' },
  })
})
it('does not require permission to exit an owned market', async () => {
  const f = fixture()
  f.state.allowlisted = false
  f.input.intent = { kind: 'withdraw', shares: '100', recipient: wallet, slippageBps: 100 }
  f.options.admissions = [
    {
      chainId: f.input.chainId,
      engine: f.input.engine,
      kind: 'owned_pool',
      admittedAt: 'fixture',
      admittedBy: 'fixture',
      note: 'synthetic',
    },
  ]
  const r = await prepare(f.input, provider(), f.options)
  expect(r.ok).toBe(true)
  expect(f.reads.some((r) => r.functionName === 'isAllowed')).toBe(false)
})
it('discloses unknowns, conflicts and every owned risk', async () => {
  const f = fixture()
  f.input.asset.dossier!.redemption.status = 'unknown'
  f.input.asset.dossier!.jurisdiction.status = 'conflicting'
  const r = await explain(f.input.asset, true, provider())
  expect(r.disclosures).toEqual(
    expect.arrayContaining([
      ...ownedDisclosures,
      'redemption: unknown.',
      'jurisdiction: conflicting.',
    ]),
  )
})
it('rejects unsupported prose even with an existing citation', async () => {
  const f = fixture()
  const r = await explain(
    f.input.asset,
    false,
    journeyFixtureProvider([
      { fieldIds: ['claim'], status: 'stated', plain: 'Guaranteed returns' },
    ]),
  )
  expect(r.rejected[0].checks).toContain('forbidden')
  expect(r.fullyExtractive).toBe(true)
})
it('unknown cannot be presented as stated', async () => {
  const f = fixture()
  f.input.asset.dossier!.claim.status = 'unknown'
  const r = await explain(f.input.asset, false, provider())
  expect(r.rejected[0].checks).toContain('status')
  expect(r.statements.find((s) => s.fieldIds.includes('claim'))?.status).toBe('unknown')
})
it.each([
  { from: '0x3333333333333333333333333333333333333333' },
  { to: wallet },
  { chainId: chainIds.base },
  { value: 1n },
  { blockHash: `0x${'b'.repeat(64)}` },
])('rejects mismatched transaction', async (patch) => {
  const f = fixture()
  const r = await prepare(f.input, provider(), f.options)
  if (!r.ok) throw Error('expected')
  expect(await confirm(r.plan, hash, settledClient(r.plan, patch))).toMatchObject({
    ok: false,
    reason: 'settlement_mismatch',
  })
})
it('rejects reverted receipt and forged event emitter', async () => {
  const f = fixture()
  const r = await prepare(f.input, provider(), f.options)
  if (!r.ok) throw Error('expected')
  for (const kind of ['reverted', 'emitter', 'missing', 'duplicate']) {
    const c = settledClient(r.plan)
    const receipt = await c.getTransactionReceipt({ hash })
    c.getTransactionReceipt = vi.fn(async () => ({
      ...receipt,
      status: kind === 'reverted' ? 'reverted' : 'success',
      logs:
        kind === 'emitter'
          ? receipt.logs.map((l) => ({ ...l, address: wallet }))
          : kind === 'missing'
          ? []
          : kind === 'duplicate'
          ? [...receipt.logs, ...receipt.logs]
          : receipt.logs,
    })) as typeof c.getTransactionReceipt
    expect(await confirm(r.plan, hash, c)).toMatchObject({
      ok: false,
      reason: 'settlement_mismatch',
    })
  }
})
it('reports missing receipt separately', async () => {
  const f = fixture()
  const r = await prepare(f.input, provider(), f.options)
  if (!r.ok) throw Error('expected')
  const c = settledClient(r.plan)
  c.getTransactionReceipt = async () => {
    throw Error('not found')
  }
  expect(await confirm(r.plan, hash, c)).toMatchObject({ ok: false, reason: 'receipt_unavailable' })
})

it.each([[510_000n, '1400000'], [6_000_000n, '6000000']] as const)('includes an estimated withdrawal gas limit with the exit floor (%s)', async (estimate, expected) => {
  const f = fixture()
  f.input.intent = { kind: 'withdraw', shares: '100', recipient: wallet, slippageBps: 100 }
  f.client.estimateContractGas = vi.fn(async () => estimate) as typeof f.client.estimateContractGas
  const r = await prepare(f.input, provider(), f.options)
  if (!r.ok) throw Error('expected withdrawal plan')
  expect(r.plan.transactions[0].gas).toBe(expected)
})

it('does not produce a withdrawal plan when gas estimation fails', async () => {
  const f = fixture()
  f.input.intent = { kind: 'withdraw', shares: '100', recipient: wallet, slippageBps: 100 }
  f.client.estimateContractGas = vi.fn(async () => { throw Error('estimate failed') })
  expect(await prepare(f.input, provider(), f.options)).toMatchObject({ ok: false, transactions: [] })
})
