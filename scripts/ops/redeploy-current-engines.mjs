#!/usr/bin/env node
// Testnet-only, new installs. Never sends a call to an old engine or edits deployment/app state.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { encodeAbiParameters, keccak256, parseAbi, recoverTypedDataAddress, stringToHex, zeroAddress } from 'viem'
import { initialAppraisal } from './lib/current-engine-appraisal.mjs'
import { checkPreRunFunding, createForgeRun, json, MODULE_HASH, privyAccount, ROOT, seatAddress } from './privy-forge-run.mjs'

const names = ['base-usdc-weth', 'base-lending', 'base-rwa', 'rh-tusdg-tpons']
const [name, ...flags] = process.argv.slice(2)
if (!names.includes(name) || flags.some(f => f !== '--broadcast') || flags.length > 1) {
  console.error(`usage: node scripts/ops/redeploy-current-engines.mjs <${names.join('|')}> [--broadcast]`)
  process.exit(1)
}
const chainId = name === 'rh-tusdg-tpons' ? 46630 : 84532
if (process.env.CHAIN && Number(process.env.CHAIN) !== chainId) throw Error(`CHAIN conflicts with ${name}; expected ${chainId}`)
const rwa = name === 'base-rwa'
const lending = name === 'base-lending'
const prefix = rwa ? 'RWA_ORACLE' : 'GATEWAY_ORACLE'
const records = JSON.parse(readFileSync(resolve(ROOT, 'config/deployments.json'), 'utf8')).testnet[chainId === 84532 ? 'base-sepolia' : 'robinhood-testnet']
const module = records.MintwareMarketLifecycleModule_v4
const previous = records[rwa ? 'RwaOwnedPool_Engine' : lending ? 'MintwareMarketEngine_Lending' : 'MintwareMarketEngine']
const guardian = seatAddress('RWA_TRADER')
const protocolOwner = seatAddress('GATEWAY_ORACLE')
const ABI = parseAbi([
  'function owner() view returns (address)', 'function guardian() view returns (address)',
  'function poolManager() view returns (address)', 'function quoteAsset() view returns (address)',
  'function nonQuoteMark() view returns (address)', 'function lifecycleModule() view returns (address)',
  'function policy() view returns (address)', 'function adapter0() view returns (address)', 'function adapter1() view returns (address)',
  'function token0() view returns (address)', 'function token1() view returns (address)',
  'function yieldSource() view returns (address)', 'function keeper() view returns (address)',
  'function vault() view returns (address)', 'function asset() view returns (address)',
  'function activated() view returns (bool)', 'function totalSupply() view returns (uint256)',
  'function totalAssets() view returns (uint256)', 'function totalNav() view returns (uint256)',
  'function positionLiquidity() view returns (uint128)', 'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)', 'function latestMark() view returns (uint256,uint64)',
  'function poolKey() view returns (address,address,uint24,int24,address)',
  'function tickLower() view returns (int24)', 'function tickUpper() view returns (int24)',
  'function recenterEdgeTicks() view returns (int24)', 'function maxRecenterTickMove() view returns (int24)',
  'function recenterCooldown() view returns (uint64)', 'function reserveAddress() view returns (address)',
  'function settings(address,uint8) view returns (uint256 value,uint256 pending,uint256 eta)',
  'function sourceProvider() view returns (address)', 'function sourceEpoch() view returns (uint256)',
  'function priceSource() view returns (uint8)', 'function swappingEnabled() view returns (bool)',
  'function verifiedPermissionsAdapterOf(address) view returns (address)',
  'function PERMISSIONED_TOKEN() view returns (address)', 'function allowListChecker() view returns (address)',
  'function eligible(address) view returns (bool)', 'function checkAllowlist(address,address) view returns (bytes2)',
])
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()
const check = (ok, message) => { if (!ok) throw Error(message) }
const keyObject = k => ({ currency0: k[0], currency1: k[1], fee: k[2], tickSpacing: k[3], hooks: k[4] })
const poolId = k => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], k))
let run
try {
  run = await createForgeRun({ chainId, prefix, label: name, broadcast: flags.includes('--broadcast') })
  await run.guard(async () => {
    const { pub, owner } = run
    const read = (address, functionName, args = []) => pub.readContract({ address, abi: ABI, functionName, args })
    check(!same(owner, guardian), 'owner and guardian must be separate seats')
    if (rwa) check(!same(protocolOwner, owner) && !same(protocolOwner, guardian), 'RWA protocol governance must be separate from market owner and guardian')
    check(module?.chainId === chainId && module.runtimeCodeHash === MODULE_HASH, 'current module record missing or wrong pin')
    check(keccak256(await pub.getCode({ address: module.address }) ?? '0x') === MODULE_HASH, 'live lifecycle module runtime differs from engine pin')
    let env = { MARKET_LIFECYCLE_MODULE: module.address }
    let expectedKey, expectedMark, expectedQuote, expectedManager
    const funding = []
    async function need(token, required, faucet = false, label = token) {
      const balance = await read(token, 'balanceOf', [owner])
      const shortfall = required > balance ? required - balance : 0n
      const report = { token, label, requiredRaw: required, balanceRaw: balance, shortfallRaw: shortfall, openFaucetInScript: faucet }
      funding.push(report)
      console.log(`Funding: ${json(report)}`)
    }
    if (rwa) {
      expectedQuote = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
      expectedManager = '0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408'
      await need(expectedQuote, 500_000n, false, 'test USDC')
      funding.push({ label: 'new RWA fixture', createdByPlan: 'property', requiredRaw: 50n * 10n ** 18n + 1n })
      console.log(`Funding: ${json(funding.at(-1))}`)
      const observed = (await pub.getBlock()).timestamp
      env = { ...env, RWA_OWNER: owner, RWA_GUARDIAN: guardian, RWA_APPRAISER: guardian,
        RWA_PROTOCOL_OWNER: protocolOwner, RWA_PREPARE_ONLY: 'true', RWA_OBSERVED_AT: String(observed),
        RWA_REPORT_HASH: keccak256(stringToHex(`Mintware fictional test property; tick magnitude 230280; ${observed}; ${owner}`)) }
    } else {
      const old = previous.address
      const [key, quote, mark, manager] = await Promise.all(['poolKey', 'quoteAsset', 'nonQuoteMark', 'poolManager'].map(f => read(old, f)))
      expectedKey = key; expectedMark = mark; expectedQuote = quote; expectedManager = manager
      check(same(key[4], zeroAddress), 'existing engine is not hookless')
      if (previous.poolKey) check(json(keyObject(key)).toLowerCase() === json(previous.poolKey).toLowerCase(), 'recorded PoolKey differs from old engine; reconcile before deploying')
      if (previous.poolId) check(same(poolId(key), previous.poolId), 'recorded poolId differs from old engine')
      if (previous.mark) check(same(mark, previous.mark), 'recorded mark differs from old engine')
      const asset = same(quote, key[0]) ? key[1] : key[0]
      check(same(await read(mark, 'asset'), asset) && same(await read(mark, 'quoteAsset'), quote), 'existing mark identity incompatible with current engine')
      const [price, timestamp] = await read(mark, 'latestMark')
      const maxAge = name === 'base-usdc-weth' ? 90000 : 31536000
      const now = (await pub.getBlock()).timestamp
      check(price > 0n && timestamp <= now && now - timestamp <= BigInt(maxAge), `existing mark is stale/invalid (${mark}): price ${price}, observation ${timestamp}, chain time ${now}, max age ${maxAge}`)
      const [d0, d1] = await Promise.all([read(key[0], 'decimals'), read(key[1], 'decimals')])
      const quoteFirst = same(quote, key[0])
      // Fresh seed, never an old-position withdrawal. Defaults: $2 of each leg; lending keeps its original seed.
      const quoteSeed = 2n * 10n ** BigInt(quoteFirst ? d0 : d1)
      const assetSeed = (2n * 10n ** 18n * 10n ** BigInt(quoteFirst ? d1 : d0) + price - 1n) / price
      let a0 = lending ? 13_999_999n : quoteFirst ? quoteSeed : assetSeed
      let a1 = lending ? 10_000_000_000n : quoteFirst ? assetSeed : quoteSeed
      if (process.env.MARKET_SEED0) a0 = BigInt(process.env.MARKET_SEED0)
      if (process.env.MARKET_SEED1) a1 = BigInt(process.env.MARKET_SEED1)
      check(a0 > 0n && a1 > 0n, 'seed amounts must be positive raw token units')
      await need(key[0], a0, lending, lending ? 'Aave faucet WBTC' : name === 'base-usdc-weth' ? 'test USDC' : 'tUSDG')
      await need(key[1], a1, lending, lending ? 'Aave faucet USDC' : name === 'base-usdc-weth' ? 'WETH' : 'tPONS')
      let source1 = zeroAddress
      if (lending) {
        source1 = process.env.LAUNCH_AAVE_ERC4626_VAULT?.trim()
        check(/^0x[0-9a-fA-F]{40}$/.test(source1 ?? '') && !same(source1, zeroAddress), 'LAUNCH_AAVE_ERC4626_VAULT required: independently verified Aave static-aToken wrapper over test USDC; old direct Aave adapter is not reusable')
        check((await pub.getCode({ address: source1 }))?.length > 2 && same(await read(source1, 'asset'), quote), 'Aave ERC4626 wrapper missing code or wrong underlying')
      }
      env = { ...env, MARKET_KEYLESS: 'true', MARKET_TEST_ONLY: 'true', MARKET_OWNER: owner, MARKET_GUARDIAN: guardian,
        MARKET_POOL_MANAGER: manager, MARKET_CURRENCY0: key[0], MARKET_CURRENCY1: key[1], MARKET_QUOTE_ASSET: quote,
        MARKET_NONQUOTE_MARK: mark, MARKET_POOL_FEE: String(key[2]), MARKET_TICK_SPACING: String(key[3]),
        MARKET_POLICY: zeroAddress, MARKET_CURRENCY0_ERC4626: zeroAddress, MARKET_CURRENCY1_ERC4626: source1,
        MARKET_MAX_MARK_AGE: String(maxAge), MARKET_MAX_SPOT_MARK_DEVIATION_BPS: '500', MARKET_MAX_POSITION_BPS: '8000',
        MARKET_MIN_INITIAL_CONTRIBUTION: '1000000', MARKET_PRINCIPAL_CAP: lending ? '1000000000000' : chainId === 46630 ? '10000000000' : '100000000000',
        MARKET_AAVE_FAUCET: String(lending), MARKET_SEED0: String(a0), MARKET_SEED1: String(a1),
        MARKET_LP0: String(lending ? a0 : a0 / 2n), MARKET_LP1: String(lending ? a0 * price / 10n ** 20n : a1 / 2n) }
      for (const [getter, variable] of Object.entries({ tickLower: 'TICK_LOWER', tickUpper: 'TICK_UPPER', recenterEdgeTicks: 'RECENTER_EDGE_TICKS', maxRecenterTickMove: 'MAX_RECENTER_TICK_MOVE', recenterCooldown: 'RECENTER_COOLDOWN' })) {
        env[`MARKET_${variable}`] = String(await read(old, getter))
      }
      console.log(`Reusing pool ${poolId(key)} and compatible mark ${mark}; copying the old engine's ticks/recenter settings.`)
    }
    run.save({ install: name, previousEngine: previous.address, funding, configuration: env })
    checkPreRunFunding(funding)
    const script = rwa ? 'contracts-v4/script/RedeployCurrentRwa.s.sol:RedeployCurrentRwa' : 'contracts-v4/script/RedeployCurrentEngine.s.sol:RedeployCurrentEngine'
    let preparation
    if (rwa) {
      preparation = await run.simulate(script, env, 'PREPARE_OK')
      const s = preparation.said
      check(s.hook && s.price_wad && s.source_epoch === '1', 'preparation did not report hook, price and initial source epoch')
      const typed = initialAppraisal({ hook: s.hook, chainId, tick: Number(s.appraisal_tick),
        priceWad: BigInt(s.price_wad), observation: BigInt(env.RWA_OBSERVED_AT), reportHash: env.RWA_REPORT_HASH })
      console.log(`Requesting Privy RWA_TRADER appraisal signature for ${s.hook} (also required for a full dry run).`)
      const signer = await privyAccount('RWA_TRADER')
      const signature = await signer.signTypedData(typed)
      check(same(await recoverTypedDataAddress({ ...typed, signature }), guardian), 'Privy appraisal signer differs from RWA_TRADER')
      run.save({ appraisal: { ...typed, signature } })
      env = { ...env, RWA_PREPARE_ONLY: 'false', RWA_EXPECTED_HOOK: s.hook, RWA_APPRAISAL_SIGNATURE: signature,
        RWA_APPRAISAL_NONCE: '0', RWA_APPRAISAL_VALID_UNTIL: String(typed.message.validUntil) }
    }
    const plan = await run.simulate(script, env)
    if (preparation) check(plan.nonce === preparation.nonce && same(plan.said.hook, preparation.said.hook)
      && same(plan.said.property, preparation.said.property) && same(plan.said.permissions_adapter, preparation.said.permissions_adapter), 'RWA prediction changed between preparation and signed simulation')
    const verify = async s => {
      const engine = s.engine
      check(engine && s.adapter0 && s.adapter1 && s.policy && s.codehash, 'simulation missing deployment identities')
      const assertRead = async (address, fn, expected) => check(same(await read(address, fn), expected), `${address}.${fn} differs from expected ${expected}`)
      await assertRead(engine, 'owner', owner); await assertRead(engine, 'guardian', guardian)
      await assertRead(engine, 'lifecycleModule', module.address)
      check(keccak256(await pub.getCode({ address: module.address }) ?? '0x') === MODULE_HASH, 'module runtime changed')
      await assertRead(engine, 'poolManager', expectedManager); await assertRead(engine, 'quoteAsset', expectedQuote)
      await assertRead(engine, 'policy', s.policy); await assertRead(s.policy, 'owner', protocolOwner)
      check(keccak256(await pub.getCode({ address: engine }) ?? '0x') === s.codehash, 'engine runtime differs from simulation')
      const key = await read(engine, 'poolKey')
      if (rwa) {
        expectedMark = s.hook
        expectedKey = BigInt(s.permissions_adapter) < BigInt(expectedQuote)
          ? [s.permissions_adapter, expectedQuote, 0x800000, 60, s.hook] : [expectedQuote, s.permissions_adapter, 0x800000, 60, s.hook]
        await assertRead(s.hook, 'owner', owner); await assertRead(s.hook, 'guardian', guardian)
        await assertRead(s.hook, 'vault', engine); await assertRead(s.hook, 'sourceProvider', guardian)
        check(Number(await read(s.hook, 'priceSource')) === 1, 'RWA hook is not using SignedAppraisal')
        check(same(await read(s.factory, 'verifiedPermissionsAdapterOf', [s.permissions_adapter]), s.property), 'permissions adapter mapping differs')
        check(same(await read(s.checker, 'checkAllowlist', [owner, s.property]), '0xffff'), 'RWA contributor permission missing')
        await assertRead(s.permissions_adapter, 'owner', owner)
        await assertRead(s.permissions_adapter, 'PERMISSIONED_TOKEN', s.property)
        await assertRead(s.permissions_adapter, 'allowListChecker', s.checker)
        check(!await read(s.permissions_adapter, 'swappingEnabled'), 'RWA swaps unexpectedly enabled')
        for (const a of [owner, s.permissions_adapter, engine, s.adapter0, s.adapter1]) check(await read(s.property, 'eligible', [a]), `RWA custody missing for ${a}`)
        check(same(await read(s.checker, 'checkAllowlist', [engine, s.property]), '0x0002'), 'RWA engine LP permission missing')
      }
      check(json(key).toLowerCase() === json(expectedKey).toLowerCase(), 'installed PoolKey differs')
      await assertRead(engine, 'nonQuoteMark', expectedMark)
      for (const i of [0, 1]) {
        await assertRead(engine, `adapter${i}`, s[`adapter${i}`])
        await assertRead(s[`adapter${i}`], 'vault', engine); await assertRead(s[`adapter${i}`], 'owner', protocolOwner)
        await assertRead(s[`adapter${i}`], 'asset', await read(engine, `token${i}`))
      }
      const supply = await read(engine, 'totalSupply')
      check(await read(engine, 'activated') && supply > 0n && await read(engine, 'positionLiquidity') > 0n, 'engine is not activated and seeded')
      check(await read(engine, 'balanceOf', [owner]) === supply, 'owner does not hold entire initial supply')
      await assertRead(engine, 'keeper', zeroAddress)
      if (lending) {
        await assertRead(s.adapter1, 'yieldSource', env.MARKET_CURRENCY1_ERC4626)
        check(await read(s.adapter1, 'totalAssets') * 10n >= await read(engine, 'totalNav'), 'less than a tenth of NAV is lent')
      }
      const pendingPolicy = {}
      if (!rwa) for (const [param, role] of [[1, 'feeRecipient'], [7, 'reserve']]) {
        const [value, pending, eta] = await read(s.policy, 'settings', [engine, param])
        check(value === 0n && pending === BigInt(owner) && eta > 0n, `${role} proposal differs`)
        pendingPolicy[role] = { address: owner, eta, status: 'pending-48h-confirmation' }
      }
      const engineReceipt = JSON.parse(readFileSync(run.log, 'utf8')).steps.find(step => same(step.predicted, engine))
      check(engineReceipt?.status === 'success', 'engine CREATE receipt missing from step log')
      return { address: engine, deployTx: engineReceipt.hash, deployBlock: Number(engineReceipt.block), chainId, status: 'testnet, internal-audit-only', runtimeCodeHash: s.codehash,
        owner, guardian, lifecycleModule: module.address, moduleCodeHash: MODULE_HASH, policy: s.policy, policyOwner: protocolOwner, adapterOwner: protocolOwner,
        mark: expectedMark, poolManager: expectedManager, poolKey: keyObject(key), poolId: poolId(key),
        quoteAsset: expectedQuote, activated: true, totalSupply: supply, adapter0: s.adapter0, adapter1: s.adapter1,
        pendingPolicy, keeper: 'not granted', ...(rwa ? { hook: s.hook, property: s.property, checker: s.checker, permissionsAdapter: s.permissions_adapter, factory: s.factory, appraiser: guardian } : {}),
        configuration: Object.fromEntries(Object.entries(env).filter(([k]) => !/SIGNATURE|PREPARE/.test(k))),
        source: run.log, verified: new Date().toISOString().slice(0, 10), previousEngineUntouched: previous.address }
    }
    let result
    await run.execute(plan, async said => { result = await verify(said); return result }, funding)
    if (result) console.log(`Verified record (review and paste into config/deployments.json):\n${json(result)}`)
    else console.log(`Dry run complete. Predicted addresses only; nothing broadcast:\n${json(plan.said)}`)
    if (!rwa) console.log(`${result ? 'Fee recipient and reserve were proposed' : 'Dry-run plan proposes fee recipient and reserve'} to GATEWAY_ORACLE. Confirmation requires policy.configure(engine, param 1/7, 0, op 1) after the on-chain ETA. No keeper grant.`)
  })
} catch (e) {
  console.error(e.shortMessage ?? e.message)
  process.exitCode = 1
}
