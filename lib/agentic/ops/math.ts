// Integer TickMath constants from the repository's Uniswap v4 TickMath (MIT).
export const Q96 = 1n << 96n
const factors = [
  'fffcb933bd6fad37aa2d162d1a594001',
  'fff97272373d413259a46990580e213a',
  'fff2e50f5f656932ef12357cf3c7fdcc',
  'ffe5caca7e10e4e61c3624eaa0941cd0',
  'ffcb9843d60f6159c9db58835c926644',
  'ff973b41fa98c081472e6896dfb254c0',
  'ff2ea16466c96a3843ec78b326b52861',
  'fe5dee046a99a2a811c461f1969c3053',
  'fcbe86c7900a88aedcffc83b479aa3a4',
  'f987a7253ac413176f2b074cf7815e54',
  'f3392b0822b70005940c7a398e4b70f3',
  'e7159475a2c29b7443b29c7fa6e889d9',
  'd097f3bdfd2022b8845ad8f792aa5825',
  'a9f746462d870fdf8a65dc1f90e061e5',
  '70d869a156d2a1b890bb3df62baf32f7',
  '31be135f97d08fd981231505542fcfa6',
  '9aa508b5b7a84e1c677de54f3e99bc9',
  '5d6af8dedb81196699c329225ee604',
  '2216e584f5fa1ea926041bedfe98',
  '48a170391f7dc42444e8fa2',
].map((v) => BigInt(`0x${v}`))
export function sqrtAtTick(tick: number) {
  if (!Number.isSafeInteger(tick) || Math.abs(tick) > 887272) throw Error('invalid_tick')
  const t = Math.abs(tick)
  let r = 1n << 128n
  for (let i = 0; i < factors.length; i++) if (t & (1 << i)) r = (r * factors[i]) >> 128n
  if (tick > 0) r = ((1n << 256n) - 1n) / r
  return (r + (1n << 32n) - 1n) >> 32n
}
export const min = (a: bigint, b: bigint) => (a < b ? a : b)
export const max = (a: bigint, b: bigint) => (a > b ? a : b)
export function sqrt(n: bigint): bigint {
  if (n < 0n) throw Error('negative_sqrt')
  if (n < 2n) return n
  let x = n
  let y = (x + 1n) / 2n
  while (y < x) {
    x = y
    y = (x + n / x) / 2n
  }
  return x
}
export function liquidity(s: bigint, a: bigint, b: bigint, x: bigint, y: bigint) {
  const l0 = (lo: bigint, hi: bigint) => (x * ((lo * hi) / Q96)) / (hi - lo)
  const l1 = (lo: bigint, hi: bigint) => (y * Q96) / (hi - lo)
  return s <= a ? l0(a, b) : s >= b ? l1(a, b) : min(l0(s, b), l1(a, s))
}
export function amounts(s: bigint, a: bigint, b: bigint, l: bigint): [bigint, bigint] {
  return [
    s >= b ? 0n : (l * Q96 * (b - max(s, a))) / b / max(s, a),
    s <= a ? 0n : (l * (min(s, b) - a)) / Q96,
  ]
}
export const quoteValue = (raw: bigint, decimals: number, quoteDecimals: number, mark: bigint) =>
  (raw * mark) / 10n ** BigInt(decimals + 18 - quoteDecimals)
