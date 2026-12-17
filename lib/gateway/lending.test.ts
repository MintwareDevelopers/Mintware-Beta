import { expect, it } from 'vitest'
import { ContractFunctionExecutionError, ContractFunctionRevertedError } from 'viem'
import { MARKET_ENGINE_ABI } from '@/lib/web3/artifacts/marketEngine'
import { readFixedPrice, readLending } from './lending'
import { testMoneyFor } from '@/lib/earn/labels'
import { describeProblem } from '@/lib/earn/problem'

const A = (n: string) => ('0x' + n.repeat(20)) as `0x${string}`
const AAVE = '0xE4C23309117Aa30342BFaae6c95c6478e0A4Ad00'
const inst = { chainId: 84532, engineAddress: A('e1'), token0: A('b7'), quoteAsset: A('d0') }
const revert = (functionName: string) => new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi: MARKET_ENGINE_ABI, functionName }), { abi: MARKET_ENGINE_ABI, functionName })
const client = (o: Record<string, unknown>) => ({ readContract: async ({ functionName: f }: { functionName: string }) => { const v = o[f]; if (v instanceof Error) throw v; if (v === undefined) throw new Error('offline'); return v } }) as never
const row = [0n, 0n, 0n, 0n, 0n, 527528145103767786985511n, 0n, 0n, 0n, 0n, 0n, 0]

it('reads what is lent and what Aave pays on the dollar side', async () => {
  const r = await readLending(client({ adapter1: A('a1'), ADDRESSES_PROVIDER: AAVE, totalAssets: 3_851_000_000n, getPoolDataProvider: A('aa'), getReserveData: row }), inst, 6)
  expect(r).toMatchObject({ venue: 'Aave', lentQuote: 3851 })
  expect((r as { ratePct: number }).ratePct).toBeCloseTo(0.0528, 4)
})
it('a market that only holds its money is not lending', async () => {
  expect(await readLending(client({ adapter1: A('a1'), ADDRESSES_PROVIDER: revert('owner') }), inst, 6)).toBeNull()
})
it('no answer, or a lender we do not know, is never read as either', async () => {
  expect(await readLending(client({ adapter1: A('a1') }), inst, 6)).toBe('unknown')
  expect(await readLending(client({ adapter1: A('a1'), ADDRESSES_PROVIDER: A('99'), totalAssets: 1n }), inst, 6)).toBe('unknown')
})
it('a missing rate does not hide the lending', async () => {
  expect(await readLending(client({ adapter1: A('a1'), ADDRESSES_PROVIDER: AAVE, totalAssets: 5_000_000n }), inst, 6)).toEqual({ venue: 'Aave', lentQuote: 5, ratePct: null })
})
it('tells a price set at launch from one that moves', async () => {
  expect(await readFixedPrice(client({ nonQuoteMark: A('01'), priceWad: 1n }), A('e1'))).toBe(true)
  expect(await readFixedPrice(client({ nonQuoteMark: A('01'), priceWad: revert('owner') }), A('e1'))).toBe(false)
  expect(await readFixedPrice(client({ nonQuoteMark: A('01') }), A('e1'))).toBeNull()
})
it('picks test dollars by token address, because two are called USDC', () => {
  expect(testMoneyFor(84532, '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f')).toMatchObject({ mint: true, maker: 'Aave' })
  expect(testMoneyFor(84532, '0x036CbD53842c5426634e7929541eC2318f3dCF7e')).toMatchObject({ mint: false, dollars: 'https://faucet.circle.com/' })
  expect(testMoneyFor(null, null)).toBeNull()
})
it('explains a silent lender and the faucet wait', () => {
  expect(describeProblem(new Error('AdapterNavUnavailable(0x1)')).kind).toBe('lender')
  expect(describeProblem(new Error('Error: Mint timelock exceeded')).kind).toBe('wait')
})
