import { erc20Abi, parseAbi } from 'viem'
import type { JourneyInput, Observation } from './eligibility'
import type { JourneyClient } from './client'
import type { Quote } from './quote'
const abi = parseAbi([
  'function totalNav() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function quoteAsset() view returns (address)',
  'function readPricesForExit() view returns (uint256,uint256)',
  'function adapter0() view returns (address)',
  'function adapter1() view returns (address)',
  'function positionLiquidity() view returns (uint128)',
  'function totalAssets() view returns (uint256)',
])
/** Informational fallback, never proof of executable capacity. LP token composition cannot be
 * inferred from NAV, so exits with an LP position fail closed rather than inventing amounts. */
export async function estimate(
  input: JourneyInput,
  observation: Observation,
  client: JourneyClient,
): Promise<Quote> {
  const blockNumber = BigInt(observation.block)
  const common = { address: input.engine, abi, blockNumber }
  const [nav, supply] = await Promise.all([
    client.readContract({ ...common, functionName: 'totalNav' }),
    client.readContract({ ...common, functionName: 'totalSupply' }),
  ])
  const floor = (v: bigint) => (v * BigInt(10000 - input.intent.slippageBps)) / 10000n
  let shares: bigint
  let amount0: bigint
  let amount1: bigint
  if (input.intent.kind === 'deposit') {
    const [quoteAsset, prices, decimals] = await Promise.all([
      client.readContract({ ...common, functionName: 'quoteAsset' }),
      // Contract restricts this view to self-calls. eth_call uses engine as sender, without signing.
      client.readContract({ ...common, functionName: 'readPricesForExit', account: input.engine }),
      Promise.all(
        observation.tokens.map((address) =>
          client.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber }),
        ),
      ),
    ])
    const quoteIndex = observation.tokens.findIndex(
      (t) => t.toLowerCase() === quoteAsset.toLowerCase(),
    )
    if (quoteIndex < 0 || decimals.some((d) => d > 18) || prices.some((p) => p === 0n))
      throw Error('quote_unavailable')
    amount0 = BigInt(input.intent.amount0)
    amount1 = BigInt(input.intent.amount1)
    const contribution = [amount0, amount1].reduce(
      (sum, amount, i) =>
        sum + (amount * prices[i]) / 10n ** BigInt(decimals[i] + 18 - decimals[quoteIndex]),
      0n,
    )
    if (supply > 0n && nav === 0n) throw Error('quote_unavailable')
    shares =
      supply === 0n
        ? (nav + contribution) * 10n ** BigInt(18 - decimals[quoteIndex])
        : (contribution * supply) / nav
  } else {
    if (
      supply === 0n ||
      (await client.readContract({ ...common, functionName: 'positionLiquidity' })) !== 0n
    )
      throw Error('quote_unavailable')
    const adapters = await Promise.all([
      client.readContract({ ...common, functionName: 'adapter0' }),
      client.readContract({ ...common, functionName: 'adapter1' }),
    ])
    const assets = await Promise.all(
      observation.tokens.map(async (address, i) => {
        const [idle, managed] = await Promise.all([
          client.readContract({
            address,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [input.engine],
            blockNumber,
          }),
          client.readContract({
            address: adapters[i],
            abi,
            functionName: 'totalAssets',
            blockNumber,
          }),
        ])
        return idle + managed
      }),
    )
    shares = BigInt(input.intent.shares)
    amount0 = (assets[0] * shares) / supply
    amount1 = (assets[1] * shares) / supply
  }
  if (shares === 0n || (input.intent.kind === 'deposit' && floor(shares) === 0n))
    throw Error('quote_unavailable')
  return {
    method: 'nav_estimate',
    shares: String(shares),
    amount0: String(amount0),
    amount1: String(amount1),
    minShares: input.intent.kind === 'deposit' ? String(floor(shares)) : '0',
    minAmount0: input.intent.kind === 'withdraw' ? String(floor(amount0)) : '0',
    minAmount1: input.intent.kind === 'withdraw' ? String(floor(amount1)) : '0',
  }
}
