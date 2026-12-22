import { isAddress, parseUnits, zeroAddress } from 'viem'
export const STOCKS = Object.freeze({
  TSLA: '0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E',
  AMZN: '0x5884aD2f920c162CFBbACc88C9C51AA75eC09E02',
  PLTR: '0x1FBE1a0e43594b3455993B5dE5Fd0A7A266298d0',
  NFLX: '0x3b8262A63d25f0477c4DDE23F83cfe22Cb768C93',
  AMD: '0x71178BAc73cBeb415514eB542a8995b82669778d',
})
export const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()
export const check = (ok, message) => { if (!ok) throw Error(message) }
export function decimal(value, places) {
  check(typeof value === 'string' && new RegExp(`^\\d+(?:\\.\\d{1,${places}})?$`).test(value), `positive decimal with at most ${places} places required`)
  const raw = parseUnits(value, places)
  check(raw > 0n && raw < 2n ** 255n, 'positive int256 amount required')
  return raw
}
export function options(argv) {
  const [action, ...rest] = argv
  check(['install', 'push-price'].includes(action), 'use install TICKER --price USD [--stock-seed 5] [--broadcast], install TICKER --feed ADDRESS, or push-price ADDRESS --price USD [--broadcast]')
  const target = rest.shift()
  const flags = {}
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]
    check(['--price', '--stock-seed', '--feed', '--broadcast'].includes(flag) && !(flag in flags), `unknown/duplicate option: ${flag}`)
    if (flag !== '--broadcast') check(typeof rest[i+1] === 'string' && !rest[i+1].startsWith('--'), `missing value for ${flag}`)
    flags[flag] = flag === '--broadcast' ? true : rest[++i]
  }
  const answer = flags['--price'] === undefined ? 0n : decimal(flags['--price'], 8)
  if (action === 'push-price') {
    check(isAddress(target ?? '') && !same(target, zeroAddress) && answer > 0n && !flags['--feed'] && !flags['--stock-seed'], 'push-price needs a feed address and --price only')
    return { action, feed: target, answer, broadcast: !!flags['--broadcast'] }
  }
  check(Object.hasOwn(STOCKS, target ?? ''), 'ticker must be TSLA, AMZN, PLTR, NFLX or AMD')
  const feed = flags['--feed'] ?? zeroAddress
  check(isAddress(feed) && (!same(feed, zeroAddress) ? answer === 0n : answer > 0n), 'choose --price for TEST ONLY feed or --feed for an external AggregatorV3')
  const stockSeed = decimal(flags['--stock-seed'] ?? '5', 18)
  check(stockSeed <= 5n * 10n ** 18n, 'stock seed exceeds one 5-token faucet claim')
  return { action, ticker: target, stock: STOCKS[target], feed, answer, stockSeed, broadcast: !!flags['--broadcast'] }
}
export function quoteSeed(stockSeed, priceWad, quoteDecimals) {
  check(Number.isInteger(quoteDecimals) && quoteDecimals >= 0 && quoteDecimals <= 18, 'invalid quote decimals')
  check(priceWad >= 10n ** 16n && priceWad <= 10n ** 24n, 'stock price outside install bounds ($0.01..$1,000,000)')
  const denominator = 10n ** BigInt(36 - quoteDecimals)
  return (stockSeed * priceWad + denominator - 1n) / denominator
}
