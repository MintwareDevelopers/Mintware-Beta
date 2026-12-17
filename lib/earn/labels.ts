// Plain names for the test markets. A market is a pool of two tokens; people put in the dollar side.
const NAMES: Record<string, string> = { WETH: 'Ether', ETH: 'Ether', USDC: 'USDC', USDG: 'USDG', PONS: 'Pons', WBTC: 'Bitcoin' }

const clean = (s: string) => s.trim().replace(/\s*\d[\d.]*\s*%\s*$/, '').replace(/^t(?=[A-Z]{3,})/, '')

export function pairSymbols(pairLabel: string | null | undefined): [string, string] {
  const parts = (pairLabel ?? '').split('/').map(clean)
  return [parts[0] || 'TOKEN', parts[1] || 'USDG']
}
export const tokenName = (symbol: string) => NAMES[symbol.toUpperCase()] ?? symbol

/** Test dollars: where they come from. `mint` = the token itself lets anyone create test units. `faucet` = a
 *  contract that does, with a wait between uses. `dollars` = only the maker's own page gives them out. */
export type TestMoney = { mint: boolean; faucet?: `0x${string}`; maker?: string; dollars?: string; gas: string }
export const TEST_MONEY: Record<number, TestMoney> = {
  46630: { mint: true, gas: 'https://faucet.testnet.chain.robinhood.com/' },
  84532: { mint: false, dollars: 'https://faucet.circle.com/', gas: 'https://www.alchemy.com/faucets/base-sepolia' },
}
// Two different test tokens are both called USDC on Base Sepolia, so this goes by address, never by name.
const BY_TOKEN: Record<string, Partial<TestMoney>> = {
  '84532:0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f': { mint: true, faucet: '0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc', maker: 'Aave', dollars: undefined },
}
export function testMoneyFor(chainId: number | null, quoteAsset: string | null | undefined): TestMoney | null {
  const base = chainId == null ? null : TEST_MONEY[chainId]
  return base ? { ...base, ...BY_TOKEN[`${chainId}:${quoteAsset?.toLowerCase()}`] } : null
}
