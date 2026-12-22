#!/usr/bin/env node
// T19: whole-plan simulation -> per-seat Privy signatures. No .env loading or raw keys.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { encodeAbiParameters, keccak256, parseAbi, zeroAddress } from 'viem'
import { createForgeRun, checkPreRunFunding, json, MODULE_HASH, ROOT, seatAddress } from './privy-forge-run.mjs'
import { options, quoteSeed, same, check } from './lib/stock-testnet.mjs'

const ABI = parseAbi([
  'function owner() view returns (address)', 'function guardian() view returns (address)',
  'function poolManager() view returns (address)', 'function quoteAsset() view returns (address)',
  'function nonQuoteMark() view returns (address)', 'function lifecycleModule() view returns (address)',
  'function policy() view returns (address)', 'function adapter0() view returns (address)', 'function adapter1() view returns (address)',
  'function vault() view returns (address)', 'function asset() view returns (address)',
  'function keeper() view returns (address)', 'function activated() view returns (bool)',
  'function totalSupply() view returns (uint256)', 'function positionLiquidity() view returns (uint128)',
  'function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)',
  'function latestMark() view returns (uint256,uint64)',
  'function poolKey() view returns (address,address,uint24,int24,address)',
  'function poolId() view returns (bytes32)', 'function poolBound() view returns (bool)',
  'function liquidMark() view returns (address)', 'function marketSessions() view returns (address)',
  'function calendar() view returns (address)', 'function feed24x7() view returns (bool)',
  'function settings(address,uint8) view returns (uint256 value,uint256 pending,uint256 eta)',
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'function TEST_ONLY() view returns (bool)',
  'function windows(uint256) view returns (uint32,uint32,uint8)',
  'function transitions(uint256) view returns (uint64,uint32)',
  'function closures(uint256) view returns (uint64,uint64)',
])
const artifactAbi = name => JSON.parse(readFileSync(resolve(ROOT, `contracts-v4/out/${name}.sol/${name}.json`), 'utf8')).abi
const id = k => keccak256(encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint24'},{type:'int24'},{type:'address'}], k))
try {
  const o = options(process.argv.slice(2))
  check(!process.env.CHAIN || Number(process.env.CHAIN) === 46630, 'CHAIN must be 46630')
  const marketOwner = seatAddress('RWA_ORACLE')
  const protocolOwner = o.action === 'install' ? seatAddress('GATEWAY_ORACLE') : undefined
  const guardian = o.action === 'install' ? seatAddress('RWA_TRADER') : undefined
  const run = await createForgeRun({ chainId: 46630, prefix: 'RWA_ORACLE', label: `stock-${o.action}-${o.ticker ?? 'price'}`,
    additionalPrefixes: o.action === 'install' ? ['GATEWAY_ORACLE'] : [], broadcast: o.broadcast })
  await run.guard(async () => {
    const read = (address, functionName, args = []) => run.pub.readContract({ address, abi: ABI, functionName, args })
    if (o.action === 'push-price') {
      check(await read(o.feed, 'TEST_ONLY') && same(await read(o.feed, 'owner'), marketOwner), 'not an RWA_ORACLE-owned TEST ONLY feed')
      const before = await read(o.feed, 'latestRoundData')
      const plan = await run.simulate('contracts-v4/script/PushTestStockPrice.s.sol:PushTestStockPrice', {
        STOCK_FEED: o.feed, STOCK_MARKET_OWNER: marketOwner, STOCK_INITIAL_ANSWER: String(o.answer),
      })
      await run.execute(plan, async () => {
        const round = await read(o.feed, 'latestRoundData')
        check(round[0] === before[0] + 1n && round[1] === o.answer && round[3] >= before[3], 'price readback differs')
        const result = { feed: o.feed, round: round[0], answer: round[1], updatedAt: round[3], testOnly: true }
        console.log(`Verified price: ${json(result)}`)
        return result
      })
      if (!o.broadcast) console.log('Price simulation complete; nothing signed or sent.')
      return
    }
    check(new Set([marketOwner, protocolOwner, guardian].map(a => a.toLowerCase())).size === 3, 'three distinct seats required')
    const records = JSON.parse(readFileSync(resolve(ROOT, 'config/deployments.json'), 'utf8')).testnet['robinhood-testnet']
    const current = records.MintwareMarketEngine_v4
    const module = records.MintwareMarketLifecycleModule_v4
    check(current?.chainId === 46630 && module?.runtimeCodeHash === MODULE_HASH
      && same(module.address, '0xc203D43999D84A317690C0507Fd4178cEE6e7424'), 'current Robinhood records/pin missing')
    check(keccak256(await run.pub.getCode({ address: module.address }) ?? '0x') === MODULE_HASH, 'live module differs from pin')
    const quote = await read(current.address, 'quoteAsset')
    const manager = await read(current.address, 'poolManager')
    check(same(quote, current.quoteAsset) && same(manager, current.poolManager), 'current engine/record mismatch')
    check(same(manager, '0x8366a39CC670B4001A1121B8F6A443A643e40951'), 'unexpected PoolManager')
    check(Number(await read(o.stock, 'decimals')) === 18, 'unexpected stock decimals')
    let price = o.answer * 10n ** 10n
    if (!same(o.feed, zeroAddress)) {
      const decimals = Number(await read(o.feed, 'decimals'))
      check(decimals <= 18, 'feed decimals exceed 18')
      const [round, answer,, at, answered] = await read(o.feed, 'latestRoundData')
      const now = (await run.pub.getBlock()).timestamp
      check(round > 0n && answered >= round && answer > 0n && at > 0n && at <= now && now - at <= 3600n, 'external feed invalid/stale')
      price = answer * 10n ** BigInt(18 - decimals)
    }
    const quoteAmount = quoteSeed(o.stockSeed, price, Number(await read(quote, 'decimals')))
    const funding = []
    for (const [prefix, seat, token, requiredRaw] of [['RWA_ORACLE', marketOwner, o.stock, o.stockSeed], ['GATEWAY_ORACLE', protocolOwner, quote, quoteAmount]]) {
      const balanceRaw = await read(token, 'balanceOf', [seat])
      const report = { prefix, seat, token, requiredRaw, balanceRaw, shortfallRaw: requiredRaw > balanceRaw ? requiredRaw - balanceRaw : 0n }
      funding.push(report); console.log(`Token funding: ${json(report)}`)
    }
    // Even if tokens are missing, print per-seat ETH shortfalls against conservative preflight budgets.
    // Successful Forge simulation replaces these with the actual summed gas estimates + 30%.
    const fees = await run.pub.estimateFeesPerGas()
    for (const [prefix, seat, gas] of [['RWA_ORACLE', marketOwner, 35_000_000n], ['GATEWAY_ORACLE', protocolOwner, 15_000_000n]]) {
      const balanceWei = await run.pub.getBalance({ address: seat })
      const budgetWei = gas * fees.maxFeePerGas
      console.log(`Preflight gas budget (simulation refines it): ${json({ prefix, seat, budgetWei, balanceWei, shortfallWei: budgetWei > balanceWei ? budgetWei - balanceWei : 0n })}`)
    }
    const env = { STOCK_PROTOCOL_OWNER: protocolOwner, STOCK_MARKET_OWNER: marketOwner, STOCK_GUARDIAN: guardian,
      STOCK_ASSET: o.stock, STOCK_QUOTE: quote, STOCK_FEED: o.feed, STOCK_INITIAL_ANSWER: String(o.answer),
      STOCK_SEED: String(o.stockSeed), STOCK_QUOTE_SEED: String(quoteAmount) }
    run.save({ funding, configuration: env, ticker: o.ticker })
    checkPreRunFunding(funding)
    const plan = await run.simulate('contracts-v4/script/InstallStockTestnet.s.sol:InstallStockTestnet', env)
    await run.execute(plan, async s => {
      for (const field of ['engine','hook','calendar','feed','mark','policy','adapter0','adapter1']) check(s[field], `missing ${field}`)
      for (const field of ['calendar','mark','feed','policy','adapter0','adapter1']) {
        check(keccak256(await run.pub.getCode({ address: s[field] }) ?? '0x') === s[`${field}_codehash`], `${field} runtime differs from simulation`)
      }
      const configAbi = artifactAbi('RobinhoodStockMarketMark')
      const markConfig = await run.pub.readContract({address:s.mark,abi:configAbi,functionName:'config'})
      check(keccak256(encodeAbiParameters(configAbi.find(f=>f.name==='config').outputs, markConfig)) === s.mark_config_hash, 'mark config differs')
      const windows = await Promise.all(Array.from({length:20},(_,i)=>read(s.calendar,'windows',[BigInt(i)])))
      const transitions = await Promise.all(Array.from({length:4},(_,i)=>read(s.calendar,'transitions',[BigInt(i)])))
      const closures = await Promise.all(Array.from({length:Number(s.closures_count)},(_,i)=>read(s.calendar,'closures',[BigInt(i)])))
      const calendarTypes = [
        {type:'tuple[]',components:[{type:'uint32'},{type:'uint32'},{type:'uint8'}]},
        {type:'tuple[]',components:[{type:'uint64'},{type:'uint32'}]},
        {type:'tuple[]',components:[{type:'uint64'},{type:'uint64'}]},
      ]
      check(keccak256(encodeAbiParameters(calendarTypes,[windows,transitions,closures])) === s.calendar_config_hash, 'calendar entries differ')
      const assertRead = async (a, fn, expected) => check(same(await read(a, fn), expected), `${a}.${fn} mismatch`)
      for (const a of [s.engine, s.policy, s.adapter0, s.adapter1]) await assertRead(a, 'owner', protocolOwner)
      for (const a of [s.hook, s.calendar, s.mark]) await assertRead(a, 'owner', marketOwner)
      if (same(o.feed, zeroAddress)) {
        await assertRead(s.feed, 'owner', marketOwner)
        check(await read(s.feed, 'TEST_ONLY'), 'test feed identity missing')
        const round = await read(s.feed, 'latestRoundData')
        check(round[1] === o.answer, 'initial test price differs')
      } else check(same(s.feed, o.feed), 'external feed differs')
      for (const a of [s.engine, s.hook]) {
        await assertRead(a, 'guardian', guardian); await assertRead(a, 'poolManager', manager)
        check(keccak256(await run.pub.getCode({ address: a }) ?? '0x') === (a === s.engine ? s.codehash : s.hook_codehash), 'runtime differs from simulation')
      }
      await assertRead(s.engine, 'lifecycleModule', module.address)
      check(keccak256(await run.pub.getCode({ address: module.address }) ?? '0x') === MODULE_HASH, 'module changed')
      await assertRead(s.engine, 'policy', s.policy); await assertRead(s.engine, 'nonQuoteMark', s.mark)
      await assertRead(s.engine, 'quoteAsset', quote); await assertRead(s.engine, 'keeper', zeroAddress)
      await assertRead(s.mark, 'asset', o.stock); await assertRead(s.mark, 'quoteAsset', quote)
      await assertRead(s.mark, 'calendar', s.calendar); await assertRead(s.hook, 'marketSessions', s.calendar)
      await assertRead(s.hook, 'liquidMark', s.mark)
      check(!await read(s.hook, 'feed24x7') && await read(s.hook, 'poolBound'), 'hook session binding differs')
      const key = await read(s.engine, 'poolKey')
      const currencies = BigInt(o.stock) < BigInt(quote) ? [o.stock, quote] : [quote, o.stock]
      check(same(key[0], currencies[0]) && same(key[1], currencies[1]) && key[2] === 0x800000 && key[3] === 60 && same(key[4], s.hook), 'PoolKey differs')
      await assertRead(s.hook, 'poolId', id(key))
      for (let i = 0; i < 2; i++) {
        await assertRead(s.engine, `adapter${i}`, s[`adapter${i}`])
        await assertRead(s[`adapter${i}`], 'vault', s.engine); await assertRead(s[`adapter${i}`], 'asset', currencies[i])
      }
      const supply = await read(s.engine, 'totalSupply')
      check(await read(s.engine, 'activated') && supply > 0n && await read(s.engine, 'positionLiquidity') > 0n, 'engine activation/seed differs')
      check(await read(s.engine, 'balanceOf', [protocolOwner]) === supply, 'seed share holder differs')
      await read(s.mark, 'latestMark')
      const [feeBps] = await read(s.policy, 'settings', [s.engine, 0])
      check(feeBps === 0n, 'protocol fee must start at zero')
      const pendingPolicy = {}
      for (const [param, role] of [[1,'feeRecipient'],[7,'reserve']]) {
        const [value, pending, eta] = await read(s.policy, 'settings', [s.engine, param])
        check(value === 0n && pending === BigInt(protocolOwner) && eta > 0n, 'pending policy identity differs')
        pendingPolicy[role] = { address: protocolOwner, eta, status: 'pending-48h-confirmation' }
      }
      const receipt = JSON.parse(readFileSync(run.log, 'utf8')).steps.find(step => same(step.predicted, s.engine))
      check(receipt?.status === 'success', 'engine CREATE receipt missing')
      const record = { address: s.engine, deployTx: receipt.hash, deployBlock: Number(receipt.block), chainId: 46630,
        status: 'testnet, internal-audit-only', ticker: o.ticker, stock: o.stock, quoteAsset: quote,
        runtimeCodeHash: s.codehash, hookRuntimeCodeHash: s.hook_codehash, owner: protocolOwner, guardian,
        marketOwner, policy: s.policy, policyOwner: protocolOwner, adapterOwner: protocolOwner,
        hook: s.hook, mark: s.mark, calendar: s.calendar, feed: s.feed, testOnlyFeed: same(o.feed, zeroAddress),
        quoteAssumption: 'test tUSDG = USD 1', feed24x7: false, calendarThrough: '2027-12-31',
        lifecycleModule: module.address, moduleCodeHash: MODULE_HASH, adapter0: s.adapter0, adapter1: s.adapter1,
        poolManager: manager, poolKey: {currency0:key[0],currency1:key[1],fee:key[2],tickSpacing:key[3],hooks:key[4]}, poolId: id(key),
        activated: true, totalSupply: supply, pendingPolicy, keeper: 'not granted', configuration: env,
        source: run.log, verified: new Date().toISOString().slice(0,10) }
      console.log(`Verified record (review and paste into config/deployments.json):\n${json({ [`Stock_${o.ticker}_tUSDG`]: record })}`)
      return record
    }, funding)
    if (!o.broadcast) console.log(`Dry run complete; predicted addresses only, nothing signed or sent:\n${json(plan.said)}`)
    console.log('Fee recipient/reserve require separate policy confirmation after their 48-hour ETAs. No keeper grant.')
  })
} catch (e) { console.error(e.shortMessage ?? e.message); process.exitCode = 1 }
