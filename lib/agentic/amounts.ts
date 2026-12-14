export type TokenAmount = { token: string; decimals: number; amount: string }

// Display metadata is chain-bound. Unknown assets retain their address; no guessed ticker.
const symbols: Record<number, Record<string, string>> = {
  84532: {
    '0x036cbd53842c5426634e7929541ec2318f3dcf7e': 'USDC',
    '0x4200000000000000000000000000000000000006': 'WETH',
    native: 'ETH',
  },
  46630: {
    '0x2a8c32e291bc90ceb8ae058b6a684be0312bb848': 'tUSDG',
    '0x4494bbcb351a263097978f314057875e5ec5b9a7': 'tPONS',
  },
}

/** Exact decimal display: never rounds a small nonzero balance to zero or converts money to Number. */
export function formatTokenAmount(raw: string | bigint, decimals: number, symbol: string): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255)
    throw Error('invalid_token_decimals')
  if (!/^-?\d+$/.test(String(raw))) throw Error('invalid_token_amount')
  const amount = BigInt(raw)
  const magnitude = amount < 0n ? -amount : amount
  const unit = 10n ** BigInt(decimals)
  const whole = magnitude / unit
  const fraction = (magnitude % unit).toString().padStart(decimals, '0').replace(/0+$/, '')
  const minimumPlaces = Math.min(2, decimals)
  const places = decimals ? `.${fraction.padEnd(minimumPlaces, '0')}` : ''
  return `${amount < 0n ? '-' : ''}${whole}${places} ${symbol}`
}
export function displayAmount(chainId: number, value: TokenAmount) {
  return formatTokenAmount(
    value.amount,
    value.decimals,
    symbols[chainId]?.[value.token.toLowerCase()] ?? value.token,
  )
}
export type AmountRow = TokenAmount & { label: string; chainId: number }
