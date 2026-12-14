import { readReport, eventsAbi } from '../servicing/report'
import { registry } from '../supervisor/registry'
import { readMarketEngineSnapshot } from '@/lib/gateway/marketEngine'
import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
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
import { cycle } from './cycle'
import { policyFor } from './policy'
import { OpsStore } from './store'
import { readSnapshot, rpcClient, abi } from './state'
import { sqrtAtTick, Q96, sqrt } from './math'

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
        { timeout: 180000, maxBuffer: 8 * 1024 * 1024 },
      )
      const artifact = JSON.parse(
        await readFile('contracts-v4/out/AgenticJourneySwap.sol/AgenticJourneySwap.json', 'utf8'),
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
        args: unknown[],
      ) =>
        receipt(
          await wallet.writeContract({
            address,
            abi: contractAbi,
            functionName,
            args,
            chain: null,
          }),
        )
      const initial = await readSnapshot(chainId, engine, { fork: url })
      async function fund(token: Address, holder: Address, amount: bigint) {
        for (let slot = 0; slot < 64; slot++) {
          const key = keccak256(
            encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, BigInt(slot)]),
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
        }),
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
          before.sqrtPriceX96,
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
          'utf8',
        ),
      )
      const depth = await receipt(
        await wallet.deployContract({
          abi: liquidityArtifact.abi,
          bytecode: liquidityArtifact.bytecode.object,
          args: [manager],
          chain: null,
        }),
      )
      for (const token of initial.balances) {
        await fund(
          token.token as Address,
          account.address,
          1000000n * 10n ** BigInt(token.decimals),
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
      const servicingStart = await client.getBlock()
      const servicingBefore = await readMarketEngineSnapshot(client, engine, servicingStart.number!)
      const seed = 1000n * 10n ** BigInt(initial.balances[0].decimals)
      await fund(initial.balances[0].token as Address, account.address, seed)
      await write(initial.balances[0].token as Address, erc20Abi, 'approve', [engine, seed])
      await write(engine, depositAbi, 'deposit', [seed, 0n, 1n])
      const run = () =>
        cycle({ chainId, engine, fork: url, executeLocal: true, store, findings: [] })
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
        BigInt((await readSnapshot(chainId, engine, { fork: url })).liquidity),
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
          'utf8',
        ),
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
        }),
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
        { snapshot: recenter.snapshot, policy: policyFor(chainId, engine), client },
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
          ])) as `0x${string}`,
        )
      } finally {
        await request('anvil_stopImpersonatingAccount', [owner])
      }
      const afterRebalance = await readSnapshot(chainId, engine, { fork: url })
      const { idleShare, decide, value } = await import('./decide')
      await store.append({
        kind: 'test_rebalance_result',
        before: rebalance.measures.idleShareBeforeBps,
        after: idleShare(afterRebalance),
        target: policyFor(chainId, engine)!.targetIdleBps,
      })
      expect(BigInt(idleShare(afterRebalance)!)).toBeLessThan(
        BigInt(rebalance.measures.idleShareBeforeBps!),
      )
      const rebalancePolicy = policyFor(chainId, engine)!
      const idleValue = afterRebalance.balances.reduce(
        (sum, b, i) => sum + value(afterRebalance, i, BigInt(b.engine) + BigInt(b.idle)),
        0n,
      )
      const targetValue =
        (BigInt(afterRebalance.nav!) * BigInt(rebalancePolicy.targetIdleBps)) / 10000n
      expect(idleValue).toBeGreaterThanOrEqual(targetValue)
      expect(idleValue - targetValue).toBeLessThan(BigInt(rebalancePolicy.minimumDeployQuote))
      expect(
        decide(afterRebalance, rebalancePolicy).some((d) => d.action === 'deployLiquidity'),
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
          ])) as `0x${string}`,
        )
      } finally {
        await request('anvil_stopImpersonatingAccount', [guardian])
      }
      // T33: complete a scripted week and a partial holder withdrawal on this owned loopback fork.
      await request('evm_setNextBlockTimestamp', [Number(servicingStart.timestamp) + 604800])
      await request('evm_mine', [])
      const holderShares = await client.readContract({address:engine,abi:erc20Abi,functionName:'balanceOf',args:[account.address]})
      await write(engine,parseAbi(['function withdraw(uint256,address,uint256,uint256) returns (uint256,uint256,uint256)']),'withdraw',[holderShares/3n,account.address,0n,0n])
      const servicingHead = await client.getBlock()
      const report = await readReport({entry:registry[0],client,fromBlock:servicingStart.number!+1n,throughBlock:servicingHead.number!,wallet:account.address,fork:url,journal:[]})
      const pinned = await readMarketEngineSnapshot(client,engine,servicingHead.number!)
      expect(report.state.value.nav).toBe(pinned.nav)
      expect(report.state.value.supply).toBe(pinned.supply)
      expect(report.activity).not.toBeNull()
      const activity = report.activity!
      expect(activity.deposits.value.count).toBe(1)
      expect(activity.withdrawals.value.count).toBe(1)
      expect(activity.recenters.value).toBe(1)
      expect(activity.pauses.value).toBe(1)
      expect(BigInt(activity.net.value.shares)).toBe(BigInt(pinned.supply)-BigInt(servicingBefore.supply))
      // Entry-time NAV/supply, not the later changed mark, determines minted shares.
      const minted = BigInt(activity.deposits.value.shares)
      expect(minted * BigInt(servicingBefore.nav!) / BigInt(servicingBefore.supply)).toBeGreaterThanOrEqual(seed-1n)
      expect(minted * BigInt(servicingBefore.nav!) / BigInt(servicingBefore.supply)).toBeLessThanOrEqual(seed)
      const feeLogs = await client.getContractEvents({address:engine,abi:eventsAbi,eventName:'FeesCollected',fromBlock:servicingStart.number!+1n,toBlock:servicingHead.number!,strict:true})
      for (const i of [0,1] as const) expect(activity.harvests.value.fees[i].holders).toBe(String(feeLogs.reduce((n,l)=>n+(i===0 ? l.args.amount0:l.args.amount1),0n)))
      expect(activity.harvests.value.count).toBeGreaterThan(0)
      // Later chain movement cannot alter a report requested at the original pinned block.
      await request('evm_mine', [])
      expect(await readReport({entry:registry[0],client,fromBlock:servicingStart.number!+1n,throughBlock:servicingHead.number!,wallet:account.address,fork:url,journal:[]})).toEqual(report)
      if (process.env.AGENTIC_WRITE_EVIDENCE === '1') await writeFile('evals/agentic/servicing/fork-evidence.json',JSON.stringify({report,startingSupply:servicingBefore.supply,endingSupply:pinned.supply,rounding:'Entry value uses entry-time NAV/supply with at most one quote atomic unit of floor rounding. Token net flows cannot equal supply change times a final price after swaps, earnings and a changed mark.',testOnlyOracleReplacement:true},null,2)+'\n')
      const paused = await run()
      expect(paused.decisions[0].reason).toBe('engine_paused')
      expect(paused.measures.actionsTaken).toBe(0)
      const cycles = (await store.entries()).filter((e) => e.kind === 'cycle')
      expect(cycles).toHaveLength(6)
      expect((await store.entries()).filter((e) => e.kind === 'send_intent')).toHaveLength(2)
      expect(paused.snapshot.codeHash).toBe(initial.codeHash)
      console.info(
        'OPS FORK',
        JSON.stringify({
          log: store.root,
          cycles: cycles.map((c) => ({ snapshotHash: c.snapshotHash, measures: c.measures })),
          testOnlyOracleReplacement: true,
        }),
      )
    } finally {
      await fork?.close()
    }
  },
  600000,
)
