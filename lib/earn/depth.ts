/** How far a trade moves the price in a simple market split evenly between dollars and the token (x·y = k).
 *  A buy of `trade` dollars lifts it by (1 + t/L)² − 1; selling tokens worth `trade` drops it by 1 − 1/(1 + t/L)²,
 *  where L is the dollar side, half the market. Shared by the homepage and the public pages. */
export function impactPct(depth: number, side: 'buy' | 'sell' = 'buy', trade = 1000) {
  const r = (1 + trade / (depth / 2)) ** 2
  return side === 'buy' ? (r - 1) * 100 : (1 - 1 / r) * 100
}
