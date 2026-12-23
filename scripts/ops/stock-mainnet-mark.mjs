#!/usr/bin/env node
// READ-ONLY Robinhood mainnet (4663) deploy of the session calendar + stock mark against the real
// Chainlink feed. No pool, engine, hook or token movement; the only cost is real ETH gas.
// Dry run by default:  node --env-file=<privy env> scripts/ops/stock-mainnet-mark.mjs TSLA
// Send:                ... scripts/ops/stock-mainnet-mark.mjs TSLA --broadcast
import { parseAbi } from 'viem'
import { createForgeRun, json, seatAddress } from './privy-forge-run.mjs'
import { check, same } from './lib/stock-testnet.mjs'
import { MAINNET_STOCKS } from './lib/stock-mainnet.mjs'

const ABI = parseAbi([
  'function owner() view returns (address)', 'function asset() view returns (address)',
  'function quoteAsset() view returns (address)', 'function calendar() view returns (address)',
  'function latestMark() view returns (uint256,uint64)', 'function session() view returns (uint8)',
])

try {
  const argv = process.argv.slice(2)
  const ticker = argv[0]
  check(Object.hasOwn(MAINNET_STOCKS, ticker ?? ''), `ticker must be one of ${Object.keys(MAINNET_STOCKS).join(', ')}`)
  check(argv.slice(1).every(a => a === '--broadcast') && argv.length <= 2, 'usage: stock-mainnet-mark.mjs TSLA [--broadcast]')
  const broadcast = argv.includes('--broadcast')
  const { token, feed } = MAINNET_STOCKS[ticker]
  const owner = seatAddress('RWA_ORACLE')
  const run = await createForgeRun({ chainId: 4663, prefix: 'RWA_ORACLE', label: `stock-mainnet-mark-${ticker}`, broadcast, allowMainnetReadOnly: true })
  await run.guard(async () => {
    const plan = await run.simulate('contracts-v4/script/DeployStockMarkMainnet.s.sol:DeployStockMarkMainnet', {
      STOCK_MARKET_OWNER: owner, STOCK_ASSET: token, STOCK_FEED: feed,
    })
    // Only CREATEs and calendar.addClosure calls from the one seat; nothing carries value.
    check(plan.steps.every(s => BigInt(s.value ?? 0) === 0n), 'a step carries value')
    console.log(`Plan: ${plan.steps.map(s => s.name).join(', ')}`)
    await run.execute(plan, async said => {
      const read = (address, functionName) => run.pub.readContract({ address, abi: ABI, functionName })
      const mark = said.mark, calendar = said.calendar
      check(same(await read(mark, 'owner'), owner) && same(await read(calendar, 'owner'), owner), 'owner readback')
      check(same(await read(mark, 'asset'), token) && same(await read(mark, 'calendar'), calendar), 'mark wiring readback')
      const [priceWad, updatedAt] = await read(mark, 'latestMark')
      const result = { chainId: 4663, ticker, token, feed, calendar, mark, owner, priceWad, updatedAt, session: await read(mark, 'session') }
      console.log(`Verified mainnet mark: ${json(result)}`)
      return result
    })
    if (!broadcast) console.log('Mainnet simulation complete; nothing signed or sent.')
  })
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
