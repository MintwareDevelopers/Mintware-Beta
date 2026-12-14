import { it, expect } from 'vitest'
import { createWalletClient, parseAbi, toHex } from 'viem'
import { startFork, ForkUnavailable } from '../demo/runtime'
import { rpcClient } from '../ops/state'
import { OpsStore } from '../ops/store'
import { RWA_HOOK_ABI } from '@/lib/web3/artifacts/marketEngine'
import { ENGINE, policy } from './policy'
import { readSnapshot } from './state'
import { cycle } from './cycle'
import { priceWad } from './report'
import { signedReport, fixturePolicy } from '@/evals/agentic/appraisal/fixtures'
it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  'local fork: prepared keeper reports, stepped path, stale deposit refusal and grace exit',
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
      await request('anvil_setBalance', [s.keeper, toHex(10n ** 20n)])
      await request('anvil_impersonateAccount', [s.keeper])
      const wallet = createWalletClient({ account: s.keeper, transport })
      const post = async (value: bigint) => {
        s = await snapshot()
        const report = signedReport(String(value), s.timestamp)
        const entry = await cycle(
          { chainId: 84532, engine: ENGINE, fork: url, store },
          { policy: fixturePolicy, snapshot: s, client, report },
        )
        expect(entry.outcomes[0].status, JSON.stringify(entry)).toBe('prepared')
        const tx = entry.outcomes[0].prepared!
        const hash = await wallet.sendTransaction({
          chain: null,
          to: tx.to,
          data: tx.data,
          value: 0n,
          gas: 1000000n,
        })
        const receipt = await client.waitForTransactionReceipt({ hash })
        expect(receipt.status).toBe('success')
        await store.append({
          kind: 'test_keeper_signed',
          hash,
          block: String(receipt.blockNumber),
          taskId: entry.taskIds[0],
        })
        const after = await snapshot()
        expect(after.appraisalTick).toBe(entry.decisions[0].steps![0].tick)
        const mark = await client.readContract({
          address: after.hook,
          abi: RWA_HOOK_ABI,
          functionName: 'latestMark',
        })
        expect(mark[0]).toBe(
          priceWad(
            after.appraisalTick,
            after.assetDecimals,
            after.quoteDecimals,
            after.quoteIsCurrency0,
          ),
        )
        return entry
      }
      await warp(Math.max(s.timestamp + 1, s.appraisedAt + s.config[3], s.observedAt + 1))
      const current =
        priceWad(s.appraisalTick, s.assetDecimals, s.quoteDecimals, s.quoteIsCurrency0) /
        10n ** BigInt(18 - s.quoteDecimals)
      await post(current)
      s = await snapshot()
      await warp(s.appraisedAt + s.config[3])
      const high = (current * 125n) / 100n
      const first = await post(high)
      expect(first.decisions[0].steps!.length).toBeGreaterThan(1)
      s = await snapshot()
      await warp(Math.max(s.appraisedAt + s.config[3], first.decisions[0].steps![1].earliestAt))
      // Contract requires a NEW observation, so the synthetic issuer signs a newly dated report.
      await post(high)
      s = await snapshot()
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
      await request('anvil_stopImpersonatingAccount', [s.keeper])
    } finally {
      await fork?.close()
    }
  },
  180000,
)
