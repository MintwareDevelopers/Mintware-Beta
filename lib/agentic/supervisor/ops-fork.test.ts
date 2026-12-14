import { postWeeklyMeasures } from './weekly-delivery'
import { isoWeek, weekBounds, weeklyMeasures, weeklyMarkdown } from './weekly'
import { digest } from '../ops/store'
import { writeEvidence } from '../evidence'
// T20 reuses the T15/T18 local fork setup verbatim; cycles below run through the supervisor.
import { runOnce } from './run'
import { registry } from './registry'
import { normalize } from './adapters'
import { project } from './inbox'
import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import {
  createWalletClient,
  erc20Abi,
  encodeAbiParameters,
  keccak256,
  toHex,
  parseAbi,
  type Address,
  type Abi,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { startFork, ForkUnavailable, forge } from '../demo/runtime'
import { agenticChains } from '../chains'
import { cycle } from '../ops/cycle'
import { policyFor } from '../ops/policy'
import { OpsStore } from '../ops/store'
import { readSnapshot, rpcClient, abi } from '../ops/state'
import { sqrtAtTick, Q96, sqrt } from '../ops/math'

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  'seed → owner signs prepared deploy → agent recenters → harvests → paused escalation, all logged',
  async (context) => {
    let fork: Awaited<ReturnType<typeof startFork>> | undefined
    const chainId = 84532
    const engine = agenticChains[chainId].marketTrust!.engine
    const owner = agenticChains[chainId].marketTrust!.owner
    try {
      const upstream = rpcClient(process.env.BASE_SEPOLIA_RPC_URL!)
      const block = await upstream.getBlockNumber()
      try {
        fork = await startFork(process.env.BASE_SEPOLIA_RPC_URL!, Number(block))
      } catch (e) {
        if (e instanceof ForkUnavailable) {
          console.warn(`not run in sandbox: ${e.message}`)
          context.skip(`not run in sandbox: ${e.message}`)
          return
        }
        throw e
      }
      const { client, transport, url } = fork
      const store = new OpsStore(`tmp/agentic-ops-fork-${Date.now()}`)
      await promisify(execFile)(
        'bash',
        [
          '-c',
          '"$1" build --offline contracts-v4/test/fork/AgenticJourneySwap.sol contracts-v4/test/fork/AgenticOpsMarkFixture.sol',
          'ops-forge',
          forge,
        ],
        { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }
      )
      const artifact = JSON.parse(
        await readFile('contracts-v4/out/AgenticJourneySwap.sol/AgenticJourneySwap.json', 'utf8')
      )
      const account = privateKeyToAccount(`0x${'3'.repeat(64)}`)
      const wallet = createWalletClient({ account, transport })
      const request = async (method: string, params: unknown[]) =>
        client.request({ method: method as never, params: params as never })
      await request('anvil_setBalance', [account.address, toHex(10n ** 20n)])
      await request('anvil_setBalance', [owner, toHex(10n ** 20n)])
      const receipt = async (hash: `0x${string}`) => {
        const r = await client.waitForTransactionReceipt({ hash })
        expect(r.status).toBe('success')
        await store.append({ kind: 'test_setup_receipt', hash, block: String(r.blockNumber) })
        return r
      }
      const write = async (
        address: Address,
        contractAbi: Abi,
        functionName: string,
        args: unknown[]
      ) =>
        receipt(
          await wallet.writeContract({
            address,
            abi: contractAbi,
            functionName,
            args,
            chain: null,
          })
        )
      const initial = await readSnapshot(chainId, engine, { fork: url })
      async function fund(token: Address, holder: Address, amount: bigint) {
        for (let slot = 0; slot < 64; slot++) {
          const key = keccak256(
            encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, BigInt(slot)])
          )
          const previous =
            (await client.getStorageAt({ address: token, slot: key })) ?? toHex(0, { size: 32 })
          await request('anvil_setStorageAt', [token, key, toHex(amount, { size: 32 })])
          if (
            (await client.readContract({
              address: token,
              abi: erc20Abi,
              functionName: 'balanceOf',
              args: [holder],
            })) === amount
          )
            return
          await request('anvil_setStorageAt', [token, key, previous])
        }
        throw Error('test_token_funding_layout_unavailable')
      }
      const manager = await client.readContract({
        address: engine,
        abi,
        functionName: 'poolManager',
      })
      const keyRaw = await client.readContract({ address: engine, abi, functionName: 'poolKey' })
      const key = {
        currency0: keyRaw[0],
        currency1: keyRaw[1],
        fee: keyRaw[2],
        tickSpacing: keyRaw[3],
        hooks: keyRaw[4],
      }
      const helperReceipt = await receipt(
        await wallet.deployContract({
          abi: artifact.abi,
          bytecode: artifact.bytecode.object,
          args: [manager],
          chain: null,
        })
      )
      const helper = helperReceipt.contractAddress!
      async function move(target: number) {
        const before = await readSnapshot(chainId, engine, { fork: url })
        const limit = sqrtAtTick(target)
        const zeroForOne = limit < BigInt(before.sqrtPriceX96)
        const index = zeroForOne ? 0 : 1
        const token = before.balances[index]
        const budget = 100000n * 10n ** BigInt(token.decimals)
        await fund(token.token as Address, account.address, budget)
        await write(token.token as Address, erc20Abi, 'approve', [helper, budget])
        await write(helper, artifact.abi, 'swap', [
          key,
          { zeroForOne, amountSpecified: -budget, sqrtPriceLimitX96: limit },
          { takeClaims: false, settleUsingBurn: false },
          '0x',
        ])
        expect((await readSnapshot(chainId, engine, { fork: url })).sqrtPriceX96).not.toBe(
          before.sqrtPriceX96
        )
      }
      // The public pool is currently out of band. Restore it with actual test swaps first.
      const markSqrt = sqrt((Q96 * Q96 * 10n ** 18n) / BigInt(initial.markQuote))
      let lo = -887271
      let hi = 887271
      while (lo < hi) {
        const mid = Math.floor((lo + hi + 1) / 2)
        if (sqrtAtTick(mid) <= markSqrt) lo = mid
        else hi = mid - 1
      }
      await move(lo)
      const liquidityArtifact = JSON.parse(
        await readFile(
          'contracts-v4/out/AgenticOpsMarkFixture.sol/AgenticOpsLiquidityFixture.json',
          'utf8'
        )
      )
      const depth = await receipt(
        await wallet.deployContract({
          abi: liquidityArtifact.abi,
          bytecode: liquidityArtifact.bytecode.object,
          args: [manager],
          chain: null,
        })
      )
      for (const token of initial.balances) {
        await fund(
          token.token as Address,
          account.address,
          1000000n * 10n ** BigInt(token.decimals)
        )
        await write(token.token as Address, erc20Abi, 'approve', [
          depth.contractAddress!,
          2n ** 256n - 1n,
        ])
      }
      await write(depth.contractAddress!, liquidityArtifact.abi, 'modifyLiquidity', [
        key,
        {
          tickLower: 190000,
          tickUpper: 210000,
          liquidityDelta: 10n ** 16n,
          salt: toHex(0, { size: 32 }),
        },
        '0x',
      ])
      await store.append({
        kind: 'test_counterparty_depth',
        liquidity: '10000000000000000',
        tickLower: 190000,
        tickUpper: 210000,
      })
      const depositAbi = parseAbi([
        'function deposit(uint256,uint256,uint256) returns (uint256)',
        'function pause()',
        'function guardian() view returns (address)',
      ])
      const seed = 1000n * 10n ** BigInt(initial.balances[0].decimals)
      await fund(initial.balances[0].token as Address, account.address, seed)
      await write(initial.balances[0].token as Address, erc20Abi, 'approve', [engine, seed])
      await write(engine, depositAbi, 'deposit', [seed, 0n, 1n])
      const supervisor = new OpsStore(`${store.root}/supervisor`)
      let supervisorTime = Date.now()
      const run = async () => {
        let output: Awaited<ReturnType<typeof cycle>> | undefined
        await runOnce(
          [{ ...registry[0], skills: [{ name: 'ops', cadenceSecs: 1 }] }],
          { fork: url, executeLocal: true },
          {
            store: supervisor,
            now: () => (supervisorTime += 1000),
            runner: async (e, k) => {
              output = await cycle({
                chainId,
                engine,
                fork: url,
                executeLocal: true,
                store,
                findings: [],
              })
              return normalize(e, k, output)
            },
          }
        )
        expect(output).toBeDefined()
        await writeEvidence(
          'evals/agentic/supervisor/ops-supervisor-fork.json',
          JSON.stringify(await supervisor.entries(), null, 2)
        )
        return output!
      }
      const deploy = await run()
      expect(deploy.outcomes[0].status, JSON.stringify(deploy)).toBe('prepared')
      expect(deploy.decisions[0].action).toBe('deployLiquidity')
      const tx = deploy.outcomes[0].prepared!
      await request('anvil_impersonateAccount', [owner])
      try {
        const hash = (await request('eth_sendTransaction', [
          { from: owner, to: tx.to, data: tx.data, value: '0x0', gas: '0x989680' },
        ])) as `0x${string}`
        await receipt(hash)
        await store.append({ kind: 'test_owner_signed_prepared', taskId: deploy.taskIds[0], hash })
      } finally {
        await request('anvil_stopImpersonatingAccount', [owner])
      }
      expect(
        BigInt((await readSnapshot(chainId, engine, { fork: url })).liquidity)
      ).toBeGreaterThan(0n)
      const position = await readSnapshot(chainId, engine, { fork: url })
      // Closest edge minimizes price movement and remains subject to the real mark guard.
      const edge =
        Math.abs(position.tick - position.tickLower) < Math.abs(position.tick - position.tickUpper)
          ? position.tickLower + position.edgeTicks - 1
          : position.tickUpper - position.edgeTicks + 1
      // Fixed live mark and range geometry make both edges unreachable within the 5% bound.
      // Model a moving oracle on this fork only, without changing engine code/configuration.
      const oracleArtifact = JSON.parse(
        await readFile(
          'contracts-v4/out/AgenticOpsMarkFixture.sol/AgenticOpsMarkFixture.json',
          'utf8'
        )
      )
      const markAddress = await client.readContract({
        address: engine,
        abi: parseAbi(['function nonQuoteMark() view returns (address)']),
        functionName: 'nonQuoteMark',
      })
      const edgeSqrt = sqrtAtTick(edge)
      const newMark = ((((10n ** 18n * Q96) / edgeSqrt) * Q96) / edgeSqrt) * 10n ** 12n
      const oracleReceipt = await receipt(
        await wallet.deployContract({
          abi: oracleArtifact.abi,
          bytecode: oracleArtifact.bytecode.object,
          args: [initial.balances[1].token, initial.balances[0].token, newMark],
          chain: null,
        })
      )
      const fixtureCode = await client.getCode({ address: oracleReceipt.contractAddress! })
      await request('anvil_setCode', [markAddress, fixtureCode])
      await store.append({
        kind: 'test_only_oracle_replacement',
        markAddress,
        originalMark: initial.marks,
        newMark: String(newMark),
        reason:
          'Deployed immutable mark makes recenter edges unreachable; model a moving observation on local fork only',
      })
      await move(edge)
      await request('evm_increaseTime', [Number(position.cooldown) + 1])
      await request('evm_mine', [])
      const recenter = await run()
      expect(recenter.decisions[0].action, JSON.stringify(recenter)).toBe('recenter')
      expect(recenter.outcomes[0].status, JSON.stringify(recenter)).toBe('sent')
      const duplicate = await cycle(
        { chainId, engine, fork: url, executeLocal: true, store, findings: [] },
        { snapshot: recenter.snapshot, policy: policyFor(chainId, engine), client }
      )
      expect(duplicate.duplicate).toBe(true)
      expect(duplicate.measures.actionsTaken).toBe(0)
      // A fresh post-recenter snapshot must offer the owner a bounded rebalancing deploy.
      // This legacy mechanics fork retains its explicitly logged mark fixture; live-mark
      // migration readiness is tested separately in live-mark-fork.test.ts.
      const rebalance = await run()
      expect(rebalance.decisions[0].action, JSON.stringify(rebalance)).toBe('deployLiquidity')
      expect(rebalance.outcomes[0].status, JSON.stringify(rebalance)).toBe('prepared')
      const rebalanceTx = rebalance.outcomes[0].prepared!
      expect(BigInt(rebalance.decisions[0].params[3] as string)).toBeGreaterThan(0n)
      await request('anvil_impersonateAccount', [owner])
      try {
        await receipt(
          (await request('eth_sendTransaction', [
            {
              from: owner,
              to: rebalanceTx.to,
              data: rebalanceTx.data,
              value: '0x0',
              gas: '0x989680',
            },
          ])) as `0x${string}`
        )
      } finally {
        await request('anvil_stopImpersonatingAccount', [owner])
      }
      const afterRebalance = await readSnapshot(chainId, engine, { fork: url })
      const { idleShare, decide, value } = await import('../ops/decide')
      await store.append({
        kind: 'test_rebalance_result',
        before: rebalance.measures.idleShareBeforeBps,
        after: idleShare(afterRebalance),
        target: policyFor(chainId, engine)!.targetIdleBps,
      })
      expect(BigInt(idleShare(afterRebalance)!)).toBeLessThan(
        BigInt(rebalance.measures.idleShareBeforeBps!)
      )
      const rebalancePolicy = policyFor(chainId, engine)!
      const idleValue = afterRebalance.balances.reduce(
        (sum, b, i) => sum + value(afterRebalance, i, BigInt(b.engine) + BigInt(b.idle)),
        0n
      )
      const targetValue =
        (BigInt(afterRebalance.nav!) * BigInt(rebalancePolicy.targetIdleBps)) / 10000n
      expect(idleValue).toBeGreaterThanOrEqual(targetValue)
      expect(idleValue - targetValue).toBeLessThan(BigInt(rebalancePolicy.minimumDeployQuote))
      expect(
        decide(afterRebalance, rebalancePolicy).some((d) => d.action === 'deployLiquidity')
      ).toBe(false)
      const recentered = await readSnapshot(chainId, engine, { fork: url })
      // Several bounded round trips create fees without leaving the new range or mark band.
      for (let i = 0; i < 3; i++) {
        await move(recentered.tick + 20)
        await move(recentered.tick - 20)
      }
      const harvest = await run()
      expect(harvest.decisions[0].action, JSON.stringify(harvest)).toBe('harvest')
      expect(harvest.outcomes[0].status, JSON.stringify(harvest)).toBe('sent')
      const guardian = await client.readContract({
        address: engine,
        abi: depositAbi,
        functionName: 'guardian',
      })
      await request('anvil_setBalance', [guardian, toHex(10n ** 18n)])
      await request('anvil_impersonateAccount', [guardian])
      try {
        const { encodeFunctionData } = await import('viem')
        await receipt(
          (await request('eth_sendTransaction', [
            {
              from: guardian,
              to: engine,
              data: encodeFunctionData({ abi: depositAbi, functionName: 'pause', args: [] }),
              gas: '0xf4240',
            },
          ])) as `0x${string}`
        )
      } finally {
        await request('anvil_stopImpersonatingAccount', [guardian])
      }
      const paused = await run()
      expect(paused.decisions[0].reason).toBe('engine_paused')
      expect(paused.measures.actionsTaken).toBe(0)
      const cycles = (await store.entries()).filter((e) => e.kind === 'cycle')
      expect(cycles).toHaveLength(6)
      expect((await store.entries()).filter((e) => e.kind === 'send_intent')).toHaveLength(2)
      expect(paused.snapshot.codeHash).toBe(initial.codeHash)
      const journal = await supervisor.entries()
      const reportingWeek = isoWeek(supervisorTime)
      const report = weeklyMeasures(journal, reportingWeek)
      const skillRows = journal.filter(e => e.kind === 'supervisor_skill')
      const recordedDecisions = skillRows.flatMap(e => (e.evidence as {decisions: {routing: string}[]}).decisions)
      expect(skillRows).toHaveLength(5)
      for (const row of skillRows) expect(row.modelUsage).toEqual({calls: 0, costUsd: 0})
      expect(weeklyMarkdown(report)).toContain('- Model cost: $0.00 / 0 calls')
      for (const route of ['auto', 'ask', 'escalate'])
        expect(report.metrics[`automatic.skill.ops.${route}`].current.value).toBe(recordedDecisions.filter(d => d.routing === route).length)
      expect(report.metrics['automatic.skill.ops.total'].current.entries).toEqual(
        journal.flatMap((e, index) => e.kind === 'supervisor_skill' ? [`${index}:${digest(e)}`] : []))
      expect(report.metrics['cost.all.usdPerDecision'].current.value).toBe(0)
      const idleSamples = skillRows.map(e => Number(e.idleShareBps))
      expect(report.metrics['idleBps.base-engine.average'].current.value).toBe(idleSamples.reduce((a, b) => a + b, 0) / idleSamples.length)
      // Close the reporting clock only; the worker reads the local journal, never RPC.
      await postWeeklyMeasures(supervisor, [registry[0]], weekBounds(reportingWeek).end)
      expect((await supervisor.entries()).filter(e => e.kind === 'weekly_measures').at(-1)).toMatchObject({status: 'ok', report})
      expect(project(await supervisor.entries()).some(i => i.scope === 'weekly-measures' && i.audience === 'operations')).toBe(true)
      await writeEvidence('evals/agentic/supervisor/weekly-fork.json', JSON.stringify(report, null, 2))

      console.info(
        'OPS FORK',
        JSON.stringify({
          log: store.root,
          cycles: cycles.map((c) => ({ snapshotHash: c.snapshotHash, measures: c.measures })),
          testOnlyOracleReplacement: true,
        })
      )
    } finally {
      await fork?.close()
    }
  },
  600000
)
