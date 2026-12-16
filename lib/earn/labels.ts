// Plain names for the test markets. A market is a pool of two tokens; people put in the dollar side.
const NAMES: Record<string, string> = { WETH: 'Ether', ETH: 'Ether', USDC: 'USDC', USDG: 'USDG', PONS: 'Pons' }

const clean = (s: string) => s.trim().replace(/\s*\d[\d.]*\s*%\s*$/, '').replace(/^t(?=[A-Z]{3,})/, '')

export function pairSymbols(pairLabel: string | null | undefined): [string, string] {
  const parts = (pairLabel ?? '').split('/').map(clean)
  return [parts[0] || 'TOKEN', parts[1] || 'USDG']
}
export const tokenName = (symbol: string) => NAMES[symbol.toUpperCase()] ?? symbol

/** Test dollars: where they come from, per chain. `mint` = the token itself lets anyone create test units. */
export const TEST_MONEY: Record<number, { mint: boolean; dollars?: string; gas: string }> = {
  46630: { mint: true, gas: 'https://faucet.testnet.chain.robinhood.com/' },
  84532: { mint: false, dollars: 'https://faucet.circle.com/', gas: 'https://www.alchemy.com/faucets/base-sepolia' },
}
