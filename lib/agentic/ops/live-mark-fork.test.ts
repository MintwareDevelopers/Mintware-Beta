import { writeEvidence } from '../evidence'
import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import {
  createWalletClient,
  parseAbi,
  toHex,
  keccak256,
  encodeFunctionData,
  type Address,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { startFork, ForkUnavailable, forge } from '../demo/runtime'
import { readSnapshot } from './state'
import { agenticChains } from '../chains'
import { json } from './store'

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  'live Chainlink mark: retained configuration blocks activation; stale rounds refuse',
  async (context) => {
    let fork: Awaited<ReturnType<typeof startFork>> | undefined
    try {
      const rpc = process.env.BASE_SEPOLIA_RPC_URL!
      const block = Number(process.env.OPS_BASE_BLOCK ?? 70813911)
      try {
        fork = await startFork(rpc, block)
      } catch (error) {
        if (!(error instanceof ForkUnavailable)) throw error
        console.warn(`not run in sandbox: ${error.message}`)
        context.skip('not run in sandbox')
        return
      }
      await promisify(execFile)(
        'bash',
        [
          '-c',
          '"$1" build --offline contracts-v4/test/fork/AgenticLiveMarkProposal.s.sol',
          'forge',
          forge,
        ],
        { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }
      )
      const { client, transport, url } = fork
      const request = (method: string, params: unknown[]) =>
        client.request({ method: method as never, params: params as never })
      const account = privateKeyToAccount(`0x${'3'.repeat(64)}`)
      const wallet = createWalletClient({ account, transport })
      await request('anvil_setBalance', [account.address, toHex(10n ** 20n)])
      const artifact = async (name: string) =>
        JSON.parse(await readFile(`contracts-v4/out/${name}.sol/${name}.json`, 'utf8'))
      const deploy = async (name: string, args: unknown[]) => {
        const a = await artifact(name)
        const hash = await wallet.deployContract({
          abi: a.abi,
          bytecode: a.bytecode.object,
          args,
          chain: null,
        })
        const receipt = await client.waitForTransactionReceipt({ hash })
        expect(receipt.status).toBe('success')
        return receipt.contractAddress!
      }
      const old = agenticChains[84532].marketTrust!.engine
      const snapshot = await readSnapshot(84532, old, { fork: url })
      const feedAbi = parseAbi([
        'function description() view returns (string)',
        'function decimals() view returns (uint8)',
        'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
      ])
      const feeds = []
      for (const [address, description, heartbeat] of [
        ['0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1', 'ETH / USD', 1200],
        ['0xd30e2101a97dcbAeBCBC04F14C3f624E67A35165', 'USDC / USD', 86400],
      ] as const) {
        const code = await client.getCode({ address })
        const name = await client.readContract({
          address,
          abi: feedAbi,
          functionName: 'description',
        })
        const decimals = await client.readContract({
          address,
          abi: feedAbi,
          functionName: 'decimals',
        })
        const round = await client.readContract({
          address,
          abi: feedAbi,
          functionName: 'latestRoundData',
        })
        expect(code!.length).toBeGreaterThan(2)
        expect(name).toBe(description)
        expect(decimals).toBe(8)
        expect(round[0]).toBeGreaterThan(0n)
        expect(round[1]).toBeGreaterThan(0n)
        expect(round[4]).toBeGreaterThanOrEqual(round[0])
        expect(BigInt(snapshot.timestamp) - round[3]).toBeLessThanOrEqual(90000n)
        feeds.push({ address, description, decimals, round, heartbeat })
      }
      const mark = await deploy('ChainlinkUsdRatioMarketMark', [
        snapshot.balances[1].token,
        snapshot.balances[0].token,
        feeds[0].address,
        feeds[1].address,
        '0x0000000000000000000000000000000000000000',
        0,
      ])
      const markAbi = (await artifact('ChainlinkUsdRatioMarketMark')).abi
      const latest = (await client.readContract({
        address: mark,
        abi: markAbi,
        functionName: 'latestMark',
      })) as [bigint, bigint]
      expect(latest[0]).toBe((feeds[0].round[1] * 10n ** 18n) / feeds[1].round[1])
      const oldAbi = (await artifact('MintwareMarketEngine')).abi
      const lifecycleModule = await client.readContract({
        address: old,
        abi: oldAbi,
        functionName: 'lifecycleModule',
      })
      const key = {
        currency0: snapshot.balances[0].token,
        currency1: snapshot.balances[1].token,
        fee: snapshot.fee,
        tickSpacing: snapshot.tickSpacing,
        hooks: '0x0000000000000000000000000000000000000000',
      }
      const config = {
        poolManager: agenticChains[84532].monitorMarket!.manager,
        poolKey: key,
        quoteAsset: snapshot.balances[0].token,
        nonQuoteMark: mark,
        lifecycleModule: lifecycleModule,
        policy: await deploy('MintwareMarketPolicy', [account.address]),
        initialOwner: snapshot.owner,
        tickLower: snapshot.tickLower,
        tickUpper: snapshot.tickUpper,
        maxMarkAge: 90000,
        maxSpotMarkDeviationBps: 500,
        minInitialContribution: 1000000n,
        principalCap: 100000000000n,
        maxPositionBps: 8000,
        recenterEdgeTicks: snapshot.edgeTicks,
        maxRecenterTickMove: snapshot.maxRecenterTickMove,
        recenterCooldown: BigInt(snapshot.cooldown),
      }
      const moduleHash = keccak256((await client.getCode({ address: lifecycleModule as Address }))!)
      const requiredModuleHash = keccak256(
        (await artifact('MintwareMarketLifecycleModule')).deployedBytecode.object
      )
      expect(moduleHash).not.toBe(requiredModuleHash)
      // Prove that the exact requested config fails before considering an alternative.
      await expect(deploy('MintwareMarketEngine', [config])).rejects.toThrow('0xc52a9bd3')
      // Explicit alternative: fresh canonical module, unchanged risk parameters and feed data.
      // This is an owner-review option, NOT proof of a mark-only migration.
      config.lifecycleModule = await deploy('MintwareMarketLifecycleModule', [])
      const engine = await deploy('MintwareMarketEngine', [config])
      const adapters: Address[] = []
      for (const b of snapshot.balances)
        adapters.push(
          await deploy('MintwareIdleYieldAdapter', [
            b.token,
            engine,
            snapshot.owner,
            2n ** 256n - 1n,
          ])
        )
      await request('anvil_setBalance', [snapshot.owner, toHex(10n ** 20n)])
      await request('anvil_impersonateAccount', [snapshot.owner])
      try {
        const hash = (await request('eth_sendTransaction', [
          {
            from: snapshot.owner,
            to: engine,
            data: encodeFunctionData({
              abi: oldAbi,
              functionName: 'configureAdapters',
              args: adapters,
            }),
            gas: '0x989680',
          },
        ])) as `0x${string}`
        expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success')
      } finally {
        await request('anvil_stopImpersonatingAccount', [snapshot.owner])
      }
      const liveQuote = latest[0] / 10n ** 12n
      const deviationBps =
        ((BigInt(snapshot.spotQuote) > liveQuote
          ? BigInt(snapshot.spotQuote) - liveQuote
          : liveQuote - BigInt(snapshot.spotQuote)) *
          10000n) /
        liveQuote
      // This regression exposes the migration blocker, not a successful lifecycle proof.
      expect(deviationBps).toBeGreaterThan(500n)
      await expect(
        client.simulateContract({
          address: engine,
          abi: oldAbi,
          functionName: 'activate',
          account: snapshot.owner as Address,
        })
      ).rejects.toThrow('PoolMarkDeviationExceeded')
      await request('evm_increaseTime', [90001])
      await request('evm_mine', [])
      await expect(
        client.simulateContract({
          address: engine,
          abi: oldAbi,
          functionName: 'activate',
          account: snapshot.owner as Address,
        })
      ).rejects.toThrow('StaleMark')
      await writeEvidence(
        'evals/agentic/ops/live-mark-fork-evidence.json',
        json({
          block,
          feeds,
          moduleHash,
          requiredModuleHash,
          mark,
          engine,
          config,
          snapshot,
          latest,
          deviationBps,
          activation: 'PoolMarkDeviationExceeded',
          staleActivation: 'StaleMark',
          lifecycle: 'blocked: live mark alone does not align pool/range',
          interventions: [
            'test deployment account funded with gas; fresh compatible lifecycle module; no price or feed overrides',
          ],
        }) + '\n'
      )
    } finally {
      await fork?.close()
    }
  },
  300000
)
