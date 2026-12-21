import { appraisalTypedData } from '../appraisal/signature'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  createWalletClient,
  erc20Abi,
  parseAbi,
  encodeDeployData,
  encodeAbiParameters,
  getCreate2Address,
  keccak256,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { chainIds, localForkChain, assertLocalForkRpc } from '../chains'
import { readAdmittedMarketsWithReport } from '../markets'
import type { MarketAdmission } from '../admissions'
import { forge, readJson, type startFork } from './runtime'
import { sqrt } from './evm'
import { martelPackage, standInLabel, type replayMartelinvest } from './martelinvest'
import { validateLaunch } from '../launch/validate'

export async function deployMartelinvest(
  fork: Awaited<ReturnType<typeof startFork>>,
  dossier: Awaited<ReturnType<typeof replayMartelinvest>>,
) {
  assertLocalForkRpc(fork.url)
  const { client, transport } = fork
  assert.equal(await client.getChainId(), chainIds.localFork)
  const buildRoot = `tmp/agentic-forge-martelinvest-${randomUUID()}`
  try {
  await promisify(execFile)(
    forge,
    ['build', '--offline', '--ast', '--out', `${buildRoot}/out`, '--cache-path', `${buildRoot}/cache`, 'contracts-v4/test/fork/AgenticMartelinvestStandIn.sol', 'contracts-v4/src/vaults/MintwareMarketPolicy.sol'],
    { timeout: 180000, maxBuffer: 8 * 1024 * 1024 },
  )
  const keys = [
    '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
    '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  ] as const
  const [owner, investor, outsider] = keys.map((key) =>
    createWalletClient({ account: privateKeyToAccount(key), transport }),
  )
  const hashes: Hex[] = []
  const receipt = async (hash: Hex) => {
    hashes.push(hash)
    const r = await client.waitForTransactionReceipt({ hash })
    assert.equal(r.status, 'success')
    return r
  }
  const artifact = async (name: string) => readJson(`${buildRoot}/out/${name}.sol/${name}.json`)
  const standinArtifact = async (name: string) =>
    readJson(`${buildRoot}/out/AgenticMartelinvestStandIn.sol/${name}.json`)
  const create = async (name: string, args: unknown[] = []) => {
    const a = name.startsWith('AgenticMartel')
      ? await standinArtifact(name)
      : name === 'IssuerAllowlist'
      ? await readJson(`${buildRoot}/out/OwnedPoolFixtures.sol/IssuerAllowlist.json`)
      : await artifact(name)
    const r = await receipt(
      await owner.deployContract({ chain: null, abi: a.abi, bytecode: a.bytecode.object, args }),
    )
    assert(r.contractAddress)
    const transaction = await client.getTransaction({ hash: r.transactionHash })
    assert.equal(
      transaction.input,
      encodeDeployData({ abi: a.abi, bytecode: a.bytecode.object, args }),
      'deployed constructor must match the validated parameters',
    )
    return { address: r.contractAddress.toLowerCase() as Address, abi: a.abi as Abi, artifact: a }
  }
  const read = (c: { address: Address; abi: Abi }, name: string, args: unknown[] = []) =>
    client.readContract({ ...c, functionName: name, args })
  const write = async (
    c: { address: Address; abi: Abi },
    name: string,
    args: unknown[],
    signer = owner,
  ) => {
    const { request } = await client.simulateContract({
      ...c,
      functionName: name,
      args,
      account: signer.account,
    })
    return receipt(await signer.writeContract({ ...request, chain: null }))
  }
  // Replay dated filing evidence without pretending the historical fork clock is the capture clock.
  const clock = Math.max(
    Number((await client.getBlock()).timestamp),
    Date.parse(dossier.source.fetchedAt) / 1000 + 1,
  )
  await client.request({
    method: 'evm_setNextBlockTimestamp' as never,
    params: [clock + 1] as never,
  })
  await client.request({ method: 'evm_mine' as never })
  const token = await create('AgenticMartelinvestStandIn')
  const checker = await create('IssuerAllowlist')
  assert.equal(await read(token, 'name'), standInLabel)
  assert.equal(await read(token, 'symbol'), standInLabel)
  const now = Number((await client.getBlock()).timestamp)
  const launch = martelPackage(dossier, token.address, checker.address, now)
  const p = launch.package
  assert.equal(
    keccak256((await client.getCode({ address: p.poolManager as Address }))!),
    '0x03c45db6d09b14da7c1f7239a5a49697f976d395277e6d2acb6fbed3f9e0249f',
    'Base Sepolia pool manager runtime',
  )
  assert.equal(
    await client.readContract({
      address: p.quote.address as Address,
      abi: erc20Abi,
      functionName: 'symbol',
    }),
    'USDC',
  )
  const code = async (address: string) =>
    !!(await client.getCode({ address: address as Address }))?.replace(/^0x$/, '')
  const facts = {
    chainId: p.chainId,
    block: String(await client.getBlockNumber()),
    timestamp: now,
    poolManagerCode: await code(p.poolManager),
    feeds: [],
    tokens: await Promise.all(
      [p.asset, p.quote].map(async (t) => ({
        address: t.address,
        code: await code(t.address),
        decimals: await client.readContract({
          address: t.address as Address,
          abi: erc20Abi,
          functionName: 'decimals',
        }),
      })),
    ),
    permissions: { checker: checker.address, checkerCode: await code(checker.address) },
  }
  const validation = validateLaunch(p, launch.asset, facts, now)
  assert(validation.ok, JSON.stringify(validation))
  const factory = await create('PermissionsAdapterFactory', [p.poolManager])
  await write(factory, 'createPermissionsAdapter', [
    token.address,
    owner.account.address,
    checker.address,
  ])
  // Factory CREATE is deterministic but read the emitted binding, not an assumed address.
  const logs = await client.getLogs({
    address: factory.address,
    fromBlock: BigInt(facts.block),
    toBlock: 'latest',
  })
  const { decodeEventLog } = await import('viem')
  const created = logs
    .map((l) => {
      try {
        return decodeEventLog({ abi: factory.abi, data: l.data, topics: l.topics })
      } catch {
        return null
      }
    })
    .find((e) => e?.eventName === 'PermissionsAdapterCreated')
  assert(created, 'adapter creation event missing')
  const args = created.args as unknown as Record<string, Address>
  const adapterAddress = (args.permissionsAdapter ?? args.adapter) as Address
  assert(adapterAddress, JSON.stringify(args))
  const adapter = {
    address: adapterAddress.toLowerCase() as Address,
    abi: (await artifact('PermissionsAdapter')).abi as Abi,
  }
  for (const who of [
    owner.account.address,
    investor.account.address,
    outsider.account.address,
    adapter.address,
  ])
    await write(token, 'setEligible', [who, true])
  await write(token, 'mint', [owner.account.address, 100n * 10n ** 18n + 1n])
  await write(token, 'transfer', [adapter.address, 1n])
  await write(factory, 'verifyPermissionsAdapter', [adapter.address])
  assert.equal(
    String(await read(factory, 'verifiedPermissionsAdapterOf', [adapter.address])).toLowerCase(),
    token.address,
  )
  const helper = await create('AgenticMartelinvestHelper')
  const hookArtifact = await artifact('MintwareRwaAppraisalHook')
  const hookCode = encodeDeployData({
    abi: hookArtifact.abi,
    bytecode: hookArtifact.bytecode.object,
    args: [
      p.poolManager,
      owner.account.address,
      owner.account.address,
      p.hookConfig,
    ],
  })
  let salt: Hex = toHex(0n, { size: 32 })
  let hookAddress: Address
  for (let i = 0n; ; i++) {
    salt = toHex(i, { size: 32 })
    hookAddress = getCreate2Address({ from: helper.address, salt, bytecode: hookCode })
    if ((BigInt(hookAddress) & 0x3fffn) === 0x2ac0n) break
  }
  await write(helper, 'create', [hookCode, salt])
  const hook = { address: hookAddress!.toLowerCase() as Address, abi: hookArtifact.abi as Abi }
  const propertyFirst = BigInt(adapter.address) < BigInt(p.quote.address)
  const key = {
    currency0: propertyFirst ? adapter.address : p.quote.address,
    currency1: propertyFirst ? p.quote.address : adapter.address,
    fee: 0x800000,
    tickSpacing: 60,
    hooks: hook.address,
  }
  const rawPrice = BigInt(p.initialAppraisal.priceQuoteAtomic)
  const unit = 10n ** 18n
  const [tick, rounded] = (await read(helper, 'price', [
    sqrt(propertyFirst ? (rawPrice * (1n << 192n)) / unit : (unit * (1n << 192n)) / rawPrice),
  ])) as [number, bigint]
  await write(hook, 'pinPoolKey', [key, factory.address, p.quote.address])
  await write(hook, 'setPriceSource', [1, owner.account.address])
  // Deterministic local-fork account only; production appraisers use the Privy signing command.
  const appraisal = { hook: hook.address, chainId: chainIds.localFork, appraiser: owner.account.address,
    tick, priceWad: String(await read(hook, 'priceAtTick', [tick])), timestamp: String(now),
    validUntil: String(now + p.hookConfig.maxAppraisalAge), nonce: '0', sourceEpoch: '1', reportHash: p.initialAppraisal.reportHash }
  const signature = await owner.signTypedData(appraisalTypedData(appraisal))
  const appraisalReceipt = await write(hook, 'initAppraisal', [
    tick,
    BigInt(now),
    p.initialAppraisal.reportHash,
    BigInt(appraisal.validUntil), 0n, signature,
  ])
  await write(
    {
      address: p.poolManager as Address,
      abi: parseAbi([
        'function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),uint160) returns (int24)',
      ]),
    },
    'initialize',
    [key, rounded],
  )
  const lifecycle = await create('MintwareMarketLifecycleModule')
  const marketPolicy = await create('MintwareMarketPolicy', [owner.account.address])
  const config = {
    poolManager: p.poolManager,
    poolKey: key,
    quoteAsset: p.quote.address,
    nonQuoteMark: hook.address,
    lifecycleModule: lifecycle.address,
    policy: marketPolicy.address,
    initialOwner: owner.account.address,
    tickLower: tick - 600,
    tickUpper: tick + 600,
    maxMarkAge: p.hookConfig.maxAppraisalAge,
    maxSpotMarkDeviationBps: p.caps.maxSpotMarkDeviationBps,
    minInitialContribution: BigInt(p.caps.minimumInitialContribution),
    principalCap: BigInt(p.caps.principalCap),
    maxPositionBps: p.caps.maxPositionBps,
    recenterEdgeTicks: 120,
    maxRecenterTickMove: 600,
    recenterCooldown: 3600,
  }
  const engine = await create('MintwareOwnedPoolMarketEngine', [config])
  await write(hook, 'setVault', [engine.address])
  const currencies = propertyFirst
    ? [token.address, p.quote.address as Address]
    : [p.quote.address as Address, token.address]
  const idle0 = await create('MintwareIdleYieldAdapter', [
    currencies[0],
    engine.address,
    owner.account.address,
    (1n << 256n) - 1n,
  ])
  const idle1 = await create('MintwareIdleYieldAdapter', [
    currencies[1],
    engine.address,
    owner.account.address,
    (1n << 256n) - 1n,
  ])
  await write(engine, 'configureAdapters', [idle0.address, idle1.address])
  await write(engine, 'setGuardian', [owner.account.address])
  await write(adapter, 'updateAllowedWrapper', [engine.address, true])
  for (const who of [engine.address, idle0.address, idle1.address])
    await write(token, 'setEligible', [who, true])
  for (const who of [engine.address, owner.account.address, investor.account.address])
    await write(checker, 'set', [who, token.address, '0x0002'])
  await write(engine, 'activate', [])
  const fundQuote = async (holder: Address, amount: bigint) => {
    for (let slot = 0; slot < 64; slot++) {
      const location = keccak256(
        encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, BigInt(slot)]),
      )
      const previous =
        (await client.getStorageAt({ address: p.quote.address as Address, slot: location })) ??
        toHex(0, { size: 32 })
      await client.request({
        method: 'anvil_setStorageAt' as never,
        params: [p.quote.address, location, toHex(amount, { size: 32 })] as never,
      })
      if (
        (await client.readContract({
          address: p.quote.address as Address,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [holder],
        })) === amount
      )
        return
      await client.request({
        method: 'anvil_setStorageAt' as never,
        params: [p.quote.address, location, previous] as never,
      })
    }
    throw Error('USDC funding layout unavailable')
  }
  await fundQuote(owner.account.address, 5000_000000n)
  for (const t of currencies)
    await write({ address: t, abi: erc20Abi }, 'approve', [
      engine.address,
      t === token.address ? 100n * unit : 5000_000000n,
    ])
  const seed = propertyFirst ? [100n * unit, 5000_000000n] : [5000_000000n, 100n * unit]
  await write(engine, 'deposit', [...seed, 1n])
  await write(engine, 'deployLiquidity', [seed[0] / 2n, seed[1] / 2n, false, 0n, 0n, 0n, 1n])
  const runtime = (await client.getCode({ address: engine.address }))!
  const hash = keccak256(runtime)
  const refs = engine.artifact.deployedBytecode.immutableReferences as Record<
    string,
    { start: number; length: number }[]
  >
  const masked = (code: string) => {
    const bytes = code.slice(2).split('')
    for (const r of Object.values(refs).flat())
      bytes.fill('0', r.start * 2, (r.start + r.length) * 2)
    return bytes.join('')
  }
  assert.equal(masked(runtime), masked(engine.artifact.deployedBytecode.object))
  for (const [name, expected] of Object.entries({
    poolManager: p.poolManager,
    quoteAsset: p.quote.address,
    nonQuoteMark: hook.address,
    lifecycleModule: lifecycle.address,
    owner: owner.account.address,
    tickLower: tick - 600,
    tickUpper: tick + 600,
  })) {
    assert.equal(String(await read(engine, name)).toLowerCase(), String(expected).toLowerCase())
  }
  // All hook config fields are observable, including the age and grace missing from the main installer.
  assert.deepEqual(
    ((await read(hook, 'config')) as readonly unknown[]).map(Number),
    Object.values(p.hookConfig),
  )
  assert.equal(await read(hook, 'observedAt'), BigInt(now))
  assert(
    appraisalReceipt.logs.some((l) => {
      try {
        const event = decodeEventLog({ abi: hook.abi, data: l.data, topics: l.topics })
        return (
          event.eventName === 'ObservationRecorded' &&
          (event.args as unknown as { reportHash: string }).reportHash ===
            p.initialAppraisal.reportHash
        )
      } catch {
        return false
      }
    }),
  )
  const chain = {
    ...localForkChain(fork.url),
    marketTrust: {
      engine: engine.address,
      owner: owner.account.address,
      quoteAsset: p.quote.address as Address,
      codeHashes: [],
      ownedCodeHashes: [hash],
      ownedVersions: { [hash]: 1 },
    },
  }
  const admission: MarketAdmission = {
    chainId: chainIds.localFork,
    engine: engine.address,
    kind: 'owned_pool',
    admittedBy: 'T13 stand-in fixture',
    admittedAt: new Date().toISOString(),
    note: standInLabel,
  }
  const markets = (operation: 'deposit' | 'withdraw' = 'deposit') =>
    readAdmittedMarketsWithReport(chainIds.localFork, {
      operation,
      chains: { [chainIds.localFork]: chain },
      admissions: { [chainIds.localFork]: [admission] },
      client,
    })
  assert.equal((await markets()).markets.length, 1, JSON.stringify(await markets()))
  return {
    client,
    launch,
    validation,
    facts,
    chain,
    engine,
    hook,
    token,
    checker,
    adapter,
    owner,
    investor,
    outsider,
    admission,
    markets,
    receipt,
    hashes,
    fundQuote,
    propertyFirst,
    read,
    write,
    verification: {
      label: standInLabel,
      config,
      hookConfig: p.hookConfig,
      codeHash: hash,
      factory: factory.address,
      adapter: adapter.address,
      engine: engine.address,
      hook: hook.address,
    },
  }
  } finally { await rm(buildRoot, { recursive: true, force: true }) }
}
