import { it, expect, vi } from 'vitest'
import { BaseError } from 'viem'
import { fixture, provider } from '../../../evals/agentic/journey/fixtures'
import { eligibility } from './eligibility'
import { quote } from './quote'
import { prepare } from './prepare'
it('returns labeled NAV estimate only when simulation is unsupported; never prepares from it', async () => {
  const f = fixture()
  f.state.allowance = 100000000n
  const read = f.client.readContract
  f.client.readContract = vi.fn(async (args) => {
    if (args.functionName === 'totalNav') return 1000000000n
    if (args.functionName === 'totalSupply') return 1000000000000000000000n
    if (args.functionName === 'quoteAsset') return f.market.currency0
    if (args.functionName === 'readPricesForExit') return [10n ** 18n, 10n ** 18n]
    if (args.functionName === 'decimals') return 6
    return read(args)
  }) as typeof read
  f.client.simulateContract = vi.fn(async () => {
    throw new BaseError('Unsupported eth_call', {
      cause: Object.assign(new Error('unsupported'), { code: -32601 }),
    })
  }) as typeof f.client.simulateContract
  const eligible = await eligibility(f.input, f.options)
  if (!eligible.ok) throw Error('expected')
  expect(await quote(f.input, eligible.observation, f.client)).toMatchObject({
    method: 'nav_estimate',
    shares: '100000000000000000000',
    minShares: '99000000000000000000',
  })
  expect(await prepare(f.input, provider(), f.options)).toMatchObject({
    ok: false,
    estimate: { method: 'nav_estimate' },
    transactions: [],
  })
})
it('does not estimate over a contract revert or a network outage', async () => {
  const f = fixture()
  f.state.allowance = 100000000n
  f.state.simulationFails = true
  const eligible = await eligibility(f.input, f.options)
  if (!eligible.ok) throw Error('expected')
  await expect(quote(f.input, eligible.observation, f.client)).rejects.toThrow('quote_unavailable')
  expect(f.reads.some((r) => r.functionName === 'totalNav')).toBe(false)
})
