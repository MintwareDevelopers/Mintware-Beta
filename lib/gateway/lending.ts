import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, parseAbi, type PublicClient } from 'viem'
import { MARKET_ENGINE_ABI } from '@/lib/web3/artifacts/marketEngine'

/** Aave v3 deployments we can name. An adapter pointing anywhere else is never called "Aave". */
const AAVE_PROVIDERS: Record<number, string> = { 84532: '0xe4c23309117aa30342bfaae6c95c6478e0a4ad00' }

export type Lending = { venue: 'Aave'; /** dollars lent now, decimals applied */ lentQuote: number; /** what Aave pays on them now, % a year */ ratePct: number | null }

const ADAPTER = parseAbi(['function ADDRESSES_PROVIDER() view returns (address)', 'function totalAssets() view returns (uint256)'])
const PROVIDER = parseAbi(['function getPoolDataProvider() view returns (address)'])
const DATA = parseAbi(['function getReserveData(address) view returns (uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint40)'])
const FIXED = parseAbi(['function priceWad() view returns (uint256)'])
const missing = (e: unknown) => e instanceof BaseError && !!e.walk((x) => x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError)

type Client = Pick<PublicClient, 'readContract'>
type Address = `0x${string}`

/** Does this market lend its spare dollars, and how much is lent right now? null = it doesn't. 'unknown' = the
 *  network didn't answer, which must never be shown as "it doesn't lend". */
export async function readLending(client: Client, inst: { chainId: number; engineAddress: Address; quoteAsset: Address; token0: Address }, quoteDecimals: number | null): Promise<Lending | null | 'unknown'> {
  try {
    const quoteIs0 = inst.quoteAsset.toLowerCase() === inst.token0.toLowerCase()
    const adapter = await client.readContract({ address: inst.engineAddress, abi: MARKET_ENGINE_ABI, functionName: quoteIs0 ? 'adapter0' : 'adapter1' }) as Address
    let provider: Address
    try { provider = await client.readContract({ address: adapter, abi: ADAPTER, functionName: 'ADDRESSES_PROVIDER' }) }
    catch (e) { return missing(e) ? null : 'unknown' }
    if (provider.toLowerCase() !== AAVE_PROVIDERS[inst.chainId] || quoteDecimals == null) return 'unknown'
    const lent = await client.readContract({ address: adapter, abi: ADAPTER, functionName: 'totalAssets' })
    const rate = await client.readContract({ address: provider, abi: PROVIDER, functionName: 'getPoolDataProvider' })
      .then((data) => client.readContract({ address: data, abi: DATA, functionName: 'getReserveData', args: [inst.quoteAsset] })).then((r) => Number(r[5]) / 1e25).catch(() => null)
    return { venue: 'Aave', lentQuote: Number(lent) / 10 ** quoteDecimals, ratePct: rate }
  } catch { return 'unknown' }
}

/** True when the market's price was set once at launch and doesn't follow the real one. null = couldn't tell. */
export async function readFixedPrice(client: Client, engine: Address): Promise<boolean | null> {
  try {
    const mark = await client.readContract({ address: engine, abi: MARKET_ENGINE_ABI, functionName: 'nonQuoteMark' })
    try { await client.readContract({ address: mark, abi: FIXED, functionName: 'priceWad' }); return true } catch (e) { return missing(e) ? false : null }
  } catch { return null }
}
