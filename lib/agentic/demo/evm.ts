import { immutableNodes, immutableId } from './artifacts'
import assert from 'node:assert/strict'
import {
  createWalletClient,
  erc20Abi,
  parseAbi,
  encodeAbiParameters,
  keccak256,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { chainIds, localForkChain } from '../chains'
import type { MarketAdmission } from '../admissions'
import { readAdmittedMarketsWithReport } from '../markets'
import type { LaunchFacts } from '../launch/facts'
import type { HooklessLaunchPackageSchema } from '../launch/types'
import type { z } from 'zod'
import { compile, readJson, type startFork } from './runtime'

type Fork = Awaited<ReturnType<typeof startFork>>
type Package = z.infer<typeof HooklessLaunchPackageSchema>
const abi = parseAbi([
  'function decimals() view returns (uint8)',
  'function description() view returns (string)',
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'function latestMark() view returns (uint256,uint64)',
  'function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),uint160) returns (int24)',
])
export function sqrt(n: bigint): bigint {
  if (n < 2n) return n
  let x = n
  let y = (x + 1n) / 2n
  while (y < x) {
    x = y
    y = (x + n / x) / 2n
  }
  return x
}
export function demoAdmissions(engine: Address): Record<number, readonly MarketAdmission[]> {
  return {
    [chainIds.localFork]: [
      {
        chainId: chainIds.localFork,
        engine,
        kind: 'hookless',
        admittedBy: 'T10 local fixture',
        admittedAt: new Date().toISOString(),
        note: 'Ephemeral deployment; never shared admission.',
      },
    ],
  }
}
export async function launchFacts(fork: Fork, launchPackage: Package): Promise<LaunchFacts> {
  const { client } = fork
  const block = await client.getBlock()
  const code = async (address: string) =>
    !!(await client.getCode({ address: address as Address, blockNumber: block.number }))?.replace(
      /^0x$/,
      ''
    )
  const tokens = await Promise.all(
    [launchPackage.asset, launchPackage.quote].map(async (t) => ({
      address: t.address,
      code: await code(t.address),
      decimals: await client.readContract({
        address: t.address as Address,
        abi,
        functionName: 'decimals',
        blockNumber: block.number,
      }),
    }))
  )
  const feeds = await Promise.all(
    [
      launchPackage.mark.assetFeed,
      launchPackage.mark.quoteFeed,
      launchPackage.mark.sequencerFeed,
    ].map(async (a) => {
      const request = { address: a as Address, abi, blockNumber: block.number }
      const [round, description, decimals] = await Promise.all([
        client.readContract({ ...request, functionName: 'latestRoundData' }),
        client.readContract({ ...request, functionName: 'description' }),
        client.readContract({ ...request, functionName: 'decimals' }),
      ])
      return {
        address: a,
        code: await code(a),
        description,
        decimals,
        roundId: String(round[0]),
        answer: String(round[1]),
        startedAt: Number(round[2]),
        updatedAt: Number(round[3]),
        answeredInRound: String(round[4]),
      }
    })
  )
  return {
    chainId: launchPackage.chainId,
    block: String(block.number),
    timestamp: Number(block.timestamp),
    tokens,
    feeds,
    poolManagerCode: await code(launchPackage.poolManager),
  }
}
export async function deploy(fork: Fork, launchPackage: Package) {
  if (launchPackage.poolMode === 'liquid') throw Error('liquid_requires_t27_rehearsal')
  await compile()
  const { client, transport } = fork
  assert.equal(await client.getChainId(), chainIds.localFork)
  const accounts = [
    '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
    '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
    '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  ] as const
  const [owner, investor, arbitrageur] = accounts.map((key) =>
    createWalletClient({ account: privateKeyToAccount(key), transport })
  )
  const hashes: Hex[] = []
  const receipt = async (hash: Hex) => {
    hashes.push(hash)
    const r = await client.waitForTransactionReceipt({ hash })
    assert.equal(r.status, 'success', `local transaction reverted: ${hash}`)
    return r
  }
  const artifact = async (name: string) => readJson(`contracts-v4/out/${name}.sol/${name}.json`)
  const write = async (
    address: Address,
    contractAbi: Abi,
    functionName: string,
    args: readonly unknown[],
    signer = owner
  ) => {
    const r = await client.simulateContract({
      address,
      abi: contractAbi,
      functionName,
      args,
      account: signer.account,
    })
    return receipt(await signer.writeContract({ ...r.request, chain: null }))
  }
  async function create(name: string, args: unknown[]) {
    const a = await artifact(name)
    const r = await receipt(
      await owner.deployContract({ chain: null, abi: a.abi, bytecode: a.bytecode.object, args })
    )
    assert(r.contractAddress)
    return { address: r.contractAddress, artifact: a, abi: a.abi as Abi }
  }
  const mark = await create('ChainlinkUsdRatioMarketMark', [
    launchPackage.asset.address,
    launchPackage.quote.address,
    launchPackage.mark.assetFeed,
    launchPackage.mark.quoteFeed,
    launchPackage.mark.sequencerFeed,
    launchPackage.mark.gracePeriod,
  ])
  const lifecycle = await create('MintwareMarketLifecycleModule', [])
  const key = {
    currency0: launchPackage.currency0 as Address,
    currency1: launchPackage.currency1 as Address,
    fee: launchPackage.pool.fee,
    tickSpacing: launchPackage.pool.tickSpacing,
    hooks: zeroAddress,
  }
  const helper = await create('AgenticJourneySwap', [launchPackage.poolManager])
  const q = key.currency0 === launchPackage.quote.address ? 0 : 1
  const [price] = await client.readContract({
    address: mark.address,
    abi,
    functionName: 'latestMark',
  })
  const assetUnit = 10n ** BigInt(launchPackage.asset.decimals)
  const quoteRaw = (price * 10n ** BigInt(launchPackage.quote.decimals)) / 10n ** 18n
  const target = (raw: bigint) =>
    sqrt(q === 0 ? (assetUnit * (1n << 192n)) / raw : (raw * (1n << 192n)) / assetUnit)
  const observe = async (blockNumber?: bigint) =>
    client.readContract({
      address: helper.address,
      abi: helper.abi,
      functionName: 'observe',
      args: [key, assetUnit, q === 0],
      blockNumber,
    }) as Promise<readonly [bigint, number, bigint, bigint]>
  // An uninitialised pool has sqrtPrice 0, so the helper's quote math reverts: treat that as "not created yet".
  const initialised = await observe().then(
    (r) => r[0] !== 0n,
    () => false
  )
  if (!initialised)
    await write(launchPackage.poolManager as Address, abi, 'initialize', [key, target(quoteRaw)])
  const marketPolicy = await create('MintwareMarketPolicy', [owner.account.address])
  const config = {
    poolManager: launchPackage.poolManager,
    poolKey: key,
    quoteAsset: launchPackage.quote.address,
    nonQuoteMark: mark.address,
    lifecycleModule: lifecycle.address,
    policy: marketPolicy.address,
    initialOwner: owner.account.address,
    tickLower: launchPackage.pool.tickLower,
    tickUpper: launchPackage.pool.tickUpper,
    maxMarkAge: launchPackage.mark.maxAge,
    maxSpotMarkDeviationBps: launchPackage.maxSpotMarkDeviationBps,
    minInitialContribution: BigInt(launchPackage.minimumInitialContribution),
    principalCap: BigInt(launchPackage.principalCap),
    maxPositionBps: launchPackage.maxPositionBps,
    recenterEdgeTicks: launchPackage.recenterEdgeTicks,
    maxRecenterTickMove: launchPackage.maxRecenterTickMove,
    recenterCooldown: launchPackage.recenterCooldown,
  }
  const engine = await create('MintwareMarketEngine', [config])
  // Verify private immutables from the compiled AST, and every other executable byte against the compiler template.
  const core = await artifact('MintwareMarketEngineCore')
  const nodes = immutableNodes(core, 'MintwareMarketEngineCore')
  const runtime = (await client.getCode({ address: engine.address }))!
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
  for (const name of [
    'maxMarkAge',
    'maxSpotMarkDeviationBps',
    'minInitialContribution',
    'principalCap',
    'maxPositionBps',
    'recenterEdgeTicks',
    'maxRecenterTickMove',
    'recenterCooldown',
  ] as const) {
    const id = immutableId(nodes, name)
    assert(refs[id]?.length)
    for (const r of refs[id])
      assert.equal(
        BigInt(`0x${runtime.slice(2 + r.start * 2, 2 + (r.start + r.length) * 2)}`),
        BigInt(config[name])
      )
  }
  for (const [contract, expected] of [
    [
      engine,
      {
        poolManager: launchPackage.poolManager,
        quoteAsset: launchPackage.quote.address,
        nonQuoteMark: mark.address,
        lifecycleModule: lifecycle.address,
        owner: owner.account.address,
        token0: launchPackage.currency0,
        token1: launchPackage.currency1,
        tickLower: launchPackage.pool.tickLower,
        tickUpper: launchPackage.pool.tickUpper,
      },
    ],
    [
      mark,
      {
        asset: launchPackage.asset.address,
        quoteAsset: launchPackage.quote.address,
        assetUsdFeed: launchPackage.mark.assetFeed,
        quoteUsdFeed: launchPackage.mark.quoteFeed,
        sequencerUptimeFeed: launchPackage.mark.sequencerFeed,
        sequencerGracePeriod: BigInt(launchPackage.mark.gracePeriod),
      },
    ],
  ] as const) {
    for (const [name, value] of Object.entries(expected))
      assert.equal(
        String(
          await client.readContract({
            address: contract.address,
            abi: contract.abi,
            functionName: name,
          })
        ).toLowerCase(),
        String(value).toLowerCase()
      )
  }
  assert.equal(
    JSON.stringify(
      await client.readContract({
        address: engine.address,
        abi: engine.abi,
        functionName: 'poolKey',
      })
    ).toLowerCase(),
    JSON.stringify([
      key.currency0,
      key.currency1,
      key.fee,
      key.tickSpacing,
      key.hooks,
    ]).toLowerCase()
  )
  const adapters = [key.currency0, key.currency1]
  const a0 = await create('MintwareIdleYieldAdapter', [
    adapters[0],
    engine.address,
    owner.account.address,
    (1n << 256n) - 1n,
  ])
  const a1 = await create('MintwareIdleYieldAdapter', [
    adapters[1],
    engine.address,
    owner.account.address,
    (1n << 256n) - 1n,
  ])
  await write(engine.address, engine.abi, 'configureAdapters', [a0.address, a1.address])
  await write(engine.address, engine.abi, 'setGuardian', [owner.account.address])
  await write(engine.address, engine.abi, 'activate', [])
  async function fund(token: Address, holder: Address, amount: bigint) {
    for (let slot = 0; slot < 64; slot++) {
      const key = keccak256(
        encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, BigInt(slot)])
      )
      const previous =
        (await client.getStorageAt({ address: token, slot: key })) ?? toHex(0, { size: 32 })
      await client.request({
        method: 'anvil_setStorageAt' as never,
        params: [token, key, toHex(amount, { size: 32 })] as never,
      })
      if (
        (await client.readContract({
          address: token,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [holder],
        })) === amount
      )
        return
      await client.request({
        method: 'anvil_setStorageAt' as never,
        params: [token, key, previous] as never,
      })
    }
    throw Error(`Local funding layout unavailable: ${token}`)
  }
  const seed = q === 0 ? [2000_000000n, assetUnit / 2n] : [assetUnit / 2n, 2000_000000n]
  for (const [i, token] of [key.currency0, key.currency1].entries()) {
    await fund(token, owner.account.address, seed[i])
    await write(token, erc20Abi, 'approve', [engine.address, seed[i]])
  }
  await write(engine.address, engine.abi, 'deposit', [...seed, 1n])
  await write(engine.address, engine.abi, 'deployLiquidity', [
    (seed[0] * 2n) / 5n,
    (seed[1] * 2n) / 5n,
    false,
    0n,
    0n,
    0n,
    1n,
  ])
  assert((await observe())[2] > 0n)
  const chain = {
    ...localForkChain(fork.url),
    marketTrust: {
      engine: engine.address,
      owner: owner.account.address,
      quoteAsset: launchPackage.quote.address as Address,
      codeHashes: [keccak256(runtime)],
      ownedCodeHashes: [],
      ownedVersions: {},
    },
  }
  const admissions = demoAdmissions(engine.address)
  const markets = async (blockNumber?: bigint) =>
    readAdmittedMarketsWithReport(chainIds.localFork, {
      chains: { [chainIds.localFork]: chain },
      admissions,
      client:
        blockNumber === undefined ? client : { ...client, getBlockNumber: async () => blockNumber },
    })
  assert.equal((await markets()).markets.length, 1)
  async function move(raw: bigint) {
    const before = await observe()
    const limit = target(raw)
    const zeroForOne = limit < before[0]
    const token = zeroForOne ? key.currency0 : key.currency1
    const decimals = await client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'decimals',
    })
    const budget = 1000000n * 10n ** BigInt(decimals)
    await fund(token, arbitrageur.account.address, budget)
    await write(token, erc20Abi, 'approve', [helper.address, budget], arbitrageur)
    await write(
      helper.address,
      helper.abi,
      'swap',
      [
        key,
        { zeroForOne, amountSpecified: -budget, sqrtPriceLimitX96: limit },
        { takeClaims: false, settleUsingBurn: false },
        '0x',
      ],
      arbitrageur
    )
    const after = await observe()
    assert.notEqual(before[0], after[0], 'arbitrage must exchange tokens')
    return { before, after }
  }
  const markedQuote = async (blockNumber: bigint) => {
    const [value] = await client.readContract({
      address: mark.address,
      abi,
      functionName: 'latestMark',
      blockNumber,
    })
    return (value * 10n ** BigInt(launchPackage.quote.decimals)) / 10n ** 18n
  }
  return {
    client,
    chain,
    engine: engine.address,
    investor,
    receipt,
    hashes,
    fund,
    markets,
    admissions,
    observe,
    move,
    quoteRaw,
    markedQuote,
    key,
    mark: mark.address,
    verification: {
      engine: engine.address,
      mark: mark.address,
      module: lifecycle.address,
      helper: helper.address,
      config,
      codeHash: keccak256(runtime),
      method:
        'Compiler runtime and AST immutable offsets; contract getters; pinned admission reader',
      owner: owner.account.address,
      investor: investor.account.address,
      arbitrageur: arbitrageur.account.address,
    },
  }
}
