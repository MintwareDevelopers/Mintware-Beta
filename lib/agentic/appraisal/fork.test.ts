import { it, expect } from 'vitest'
import { createWalletClient, parseAbi, toHex } from 'viem'
import { startFork, ForkUnavailable } from '../demo/runtime'
import { rpcClient } from '../ops/state'
import { OpsStore } from '../ops/store'
import { ENGINE, policy } from './policy'
import { readSnapshot } from './state'
import { cycle } from './cycle'
import { priceWad } from './report'
import { signedReport, fixturePolicy } from '@/evals/agentic/appraisal/fixtures'
it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  'local fork: unsigned keeper reports refuse preparation; legacy stale deposit and grace exit',
  async (context) => {
    let fork: Awaited<ReturnType<typeof startFork>> | undefined
    try {
      const upstream = rpcClient(process.env.BASE_SEPOLIA_RPC_URL!)
      try {
        fork = await startFork(
          process.env.BASE_SEPOLIA_RPC_URL!,
          Number(await upstream.getBlockNumber()),
        )
      } catch (e) {
        if (e instanceof ForkUnavailable) {
          console.warn(`not run in sandbox: ${e.message}`)
          context.skip('not run in sandbox')
          return
        }
        throw e
      }
      const { client, url, transport } = fork
      expect(new URL(url).hostname).toBe('127.0.0.1')
      expect(await client.getChainId()).toBe(31337)
      expect(
        String(await client.request({ method: 'web3_clientVersion' })).toLowerCase(),
      ).toContain('anvil')
      // Read-only gateway verifier configuration, scoped to this test process.
      process.env.MARKET_ENGINE_QUOTE_ASSET_84532 = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
      process.env.MARKET_ENGINE_OWNER_84532 = policy.expectedKeeper
      process.env.MARKET_OWNED_ENGINE_CODEHASHES_84532 =
        '0x91180765cf267a529f4027840f73239683b8767d1191fd488fb507847079f86b'
      const store = new OpsStore(`tmp/agentic-appraisal-fork-${Date.now()}`)
      const request = (method: string, params: unknown[]) =>
        client.request({ method: method as never, params: params as never })
      const snapshot = () => readSnapshot(84532, ENGINE, { fork: url })
      const warp = async (time: number) => {
        await request('evm_setNextBlockTimestamp', [time])
        await request('evm_mine', [])
      }
      let s = await snapshot()
      await request('anvil_setBalance', [policy.expectedKeeper as `0x${string}`, toHex(10n ** 20n)])
      await request('anvil_impersonateAccount', [policy.expectedKeeper as `0x${string}`])
      const wallet = createWalletClient({ account: policy.expectedKeeper as `0x${string}`, transport })
      const current = priceWad(s.appraisalTick, s.assetDecimals, s.quoteDecimals, s.quoteIsCurrency0) /
        10n ** BigInt(18 - s.quoteDecimals)
      const report = signedReport(String(current), s.timestamp)
      const refused = await cycle(
        { chainId: 84532, engine: ENGINE, fork: url, store },
        { policy: fixturePolicy, snapshot: s, client, report },
      )
      // The historical deployment has no EIP-712 entrypoint. No unsigned fallback is prepared.
      expect(refused.taskIds).toEqual([])
      expect(await store.tasks()).toEqual([])
      await warp(s.observedAt + s.config[4] + 1)
      s = await snapshot()
      expect(s.fresh).toBe(false)
      expect(s.oracleReady).toBe(true)
      const stale = await cycle(
        { chainId: 84532, engine: ENGINE, fork: url, store },
        { policy: fixturePolicy, snapshot: s, client },
      )
      expect(stale.decisions[0].reason).toContain('appraisal_stale')
      const engineAbi = parseAbi([
        'error ExitMarkUnavailable()',
        'function deposit(uint256,uint256,uint256) returns (uint256)',
        'function withdraw(uint256,address,uint256,uint256) returns (uint256,uint256)',
        'function balanceOf(address) view returns (uint256)',
      ])
      await expect(
        client.simulateContract({
          account: s.owner,
          address: ENGINE,
          abi: engineAbi,
          functionName: 'deposit',
          args: [1n, 0n, 1n],
        }),
      ).rejects.toThrow('ExitMarkUnavailable')
      const shares = await client.readContract({
        address: ENGINE,
        abi: engineAbi,
        functionName: 'balanceOf',
        args: [s.owner],
      })
      expect(shares).toBeGreaterThan(0n)
      const exit = await wallet.writeContract({
        chain: null,
        address: ENGINE,
        abi: engineAbi,
        functionName: 'withdraw',
        args: [shares / 100n, s.owner, 0n, 0n],
        gas: 3000000n,
      })
      expect((await client.waitForTransactionReceipt({ hash: exit })).status).toBe('success')
      await store.append({ kind: 'test_grace_exit', hash: exit })
      await warp(s.observedAt + s.config[4] + s.config[8] + 1)
      s = await snapshot()
      expect(s.oracleReady).toBe(false)
      const critical = await cycle(
        { chainId: 84532, engine: ENGINE, fork: url, store },
        { policy: fixturePolicy, snapshot: s, client },
      )
      expect(critical.decisions[0].severity).toBe('critical')
      await request('anvil_stopImpersonatingAccount', [policy.expectedKeeper as `0x${string}`])
    } finally {
      await fork?.close()
    }
  },
  180000,
)
