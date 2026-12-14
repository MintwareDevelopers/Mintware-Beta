import { activationTransactions } from '../capital/activation'
import { reconcile, project } from '../supervisor/inbox'
import { normalize } from '../supervisor/adapters'
import { writeEvidence } from '../evidence'
import { capitalForkProof } from '../capital/fork-proof'
import { registry } from '../supervisor/registry'
import { it, expect, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createWalletClient,
  erc20Abi,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  toHex,
  parseAbi,
  parseEventLogs,
  toEventSelector,
  type Address,
  type Abi,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { startFork, ForkUnavailable, forge } from '../demo/runtime'
import { agenticChains, type AgenticChain } from '../chains'
import { marketAdmissions, newLivePriceForkAdmission, type MarketAdmission } from '../admissions'
import policies from '@/config/agentic/ops-policy.json'
import { cycle } from './cycle'
import { policyFor } from './policy'
import { OpsStore, json } from './store'
import { readSnapshot, rpcClient, abi } from './state'
import { sqrtAtTick } from './math'
import { decide, idleShare, value } from './decide'
import { calldata } from './execute'
import { decisionHash } from './keeper'

const exec = promisify(execFile)
it('broadcast guard refuses missing key and any non-exact phrase without running broadcast', async () => {
  const env = { ...process.env, DEPLOYER_PRIVATE_KEY: '' }
  const guard = 'source scripts/agentic/new-live-price-market.sh; confirm_new_market_broadcast'
  await expect(exec('bash', ['-c', guard], { env })).rejects.toMatchObject({ code: 2 })
  // A dummy string is sufficient: the phrase check must fail before anything uses a key.
  await expect(
    exec(
      'bash',
      [
        '-c',
        `source scripts/agentic/new-live-price-market.sh; confirm_new_market_broadcast <<< 'BROADCAST BASE SEPOLIA '`,
      ],
      { env: { ...env, DEPLOYER_PRIVATE_KEY: 'dummy-not-a-key' } }
    )
  ).rejects.toMatchObject({ code: 2 })
})

for (const keeperMode of [false, true]) it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  `new pool: full script → agent lifecycle (keeper=${keeperMode})`,
  async (context) => {
    let fork: Awaited<ReturnType<typeof startFork>> | undefined
    const originalChain = agenticChains[84532]
    const originalAdmissions = marketAdmissions[84532]
    const old = originalChain.marketTrust!.engine
    const owner = originalChain.marketTrust!.owner
    const policy = policyFor(31337, newLivePriceForkAdmission.engine)!
    let engine: Address | undefined
    const directory = await mkdtemp(join(tmpdir(), 'mw-t153-'))
    const store = new OpsStore(`tmp/agentic-new-pool-${Date.now()}`)
    try {
      let block: bigint
      try {
        block = await rpcClient(process.env.BASE_SEPOLIA_RPC_URL!).getBlockNumber()
      } catch (error) {
        console.warn(`not run in sandbox: RPC unavailable: ${error}`)
        context.skip('RPC unavailable')
        return
      }
      try {
        fork = await startFork(process.env.BASE_SEPOLIA_RPC_URL!, Number(block))
      } catch (error) {
        if (!(error instanceof ForkUnavailable)) throw error
        console.warn(`not run in sandbox: ${error.message}`)
        context.skip('not run in sandbox')
        return
      }
      const { client, transport, url } = fork
      const request = (method: string, params: unknown[]) =>
        client.request({ method: method as never, params: params as never })
      const receipt = async (hash: Hex) => {
        const r = await client.waitForTransactionReceipt({ hash })
        expect(r.status).toBe('success')
        return r
      }
      const ownerSend = async (to: Address, data: Hex) => {
        await request('anvil_impersonateAccount', [owner])
        try {
          return await receipt(
            (await request('eth_sendTransaction', [
              { from: owner, to, data, gas: '0x1c9c380' },
            ])) as Hex
          )
        } finally {
          await request('anvil_stopImpersonatingAccount', [owner])
        }
      }
      // Test-only token/gas funding. No mark, feed, pool state or bytecode overrides.
      const funding: unknown[] = []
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
          ) {
            funding.push({ token, holder, amount, slot })
            return
          }
          await request('anvil_setStorageAt', [token, key, previous])
        }
        throw Error('test_token_funding_layout_unavailable')
      }
      const tokens = originalChain.monitorMarket!.tokens as readonly Address[]
      await request('anvil_setBalance', [owner, toHex(100n * 10n ** 18n)])

      const account = privateKeyToAccount(`0x${'3'.repeat(64)}`)
      const wallet = createWalletClient({ account, transport })
      await request('anvil_setBalance', [account.address, toHex(100n * 10n ** 18n)])
      const shares = await client.readContract({
        address: old,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [owner],
      })
      expect(shares).toBeGreaterThan(100n)
      await ownerSend(
        old,
        encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [account.address, shares / 100n],
        })
      )
      const otherShares = await client.readContract({
        address: old,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [account.address],
      })
      const env = {
        ...process.env,
        BASE_SEPOLIA_RPC_URL: url,
        NEW_MARKET_ARTIFACT_DIR: directory,
        DEPLOYER_PRIVATE_KEY: '',
        ANTHROPIC_API_KEY: '',
        NEW_MARKET_SEED_USDC: '20000000',
        NEW_MARKET_SEED_WIDTH_TICKS: '1200',
        NEW_MARKET_KEEPER: keeperMode ? account.address : '0x0000000000000000000000000000000000000000',
      }
      // Read the exact requirements before funding. Failed preflight still prints both amounts.
      let requirements = ''
      try {
        requirements = (
          await exec('bash', ['scripts/agentic/new-live-price-market.sh'], {
            env,
            timeout: 300000,
            maxBuffer: 16 * 1024 * 1024,
          })
        ).stdout
      } catch (error) {
        requirements =
          ((error as { stdout?: string }).stdout ?? '') +
          ((error as { stderr?: string }).stderr ?? '')
      }
      const required = (name: string) => {
        const match = requirements.match(new RegExp(`Seed ${name} raw required\\s+(\\d+)`))
        if (!match) throw Error(`missing seed requirement: ${name}\n${requirements}`)
        return BigInt(match[1])
      }
      const seed0 = required('USDC')
      const seed1 = required('WETH')
      expect(seed0).toBeLessThanOrEqual(20_000_000n)
      expect(seed0).toBeGreaterThanOrEqual(19_999_999n)
      expect(seed1).toBeLessThanOrEqual(30_000_000_000_000_000n)
      await fund(tokens[0], owner, seed0)
      await fund(tokens[1], owner, seed1)
      await request('evm_mine', []) // New block prevents Forge reusing the unfunded preflight cache.
      const simulation = await exec('bash', ['scripts/agentic/new-live-price-market.sh'], {
        env,
        timeout: 300000,
        maxBuffer: 16 * 1024 * 1024,
      }).catch((error) => {
        throw Error(`${error.message}\n${error.stdout}`)
      })
      await writeFile(join(store.root + '-simulation.log'), simulation.stdout + simulation.stderr)
      const plan = JSON.parse(
        await readFile(
          join(directory, 'broadcast/NewLivePriceMarket.s.sol/31337/dry-run/run-latest.json'),
          'utf8'
        )
      )
      engine = plan.transactions.find(
        (t: { contractName: string }) => t.contractName === 'MintwareMarketEngine'
      ).contractAddress as Address
      expect(engine).toMatch(/^0x[0-9a-fA-F]{40}$/)
      // Replay ONLY onto the freshly started local fork. Never invoke forge --broadcast.
      let migrationGas = 0n
      await request('anvil_impersonateAccount', [owner])
      try {
        for (const step of plan.transactions) {
          const t = step.transaction
          expect(t.from.toLowerCase()).toBe(owner.toLowerCase())
          const r = await receipt(
            (await request('eth_sendTransaction', [
              {
                from: owner,
                ...(t.to ? { to: t.to } : {}),
                data: t.input,
                value: t.value,
                nonce: t.nonce,
                gas: '0x1c9c380',
              },
            ])) as Hex
          )
          if (r.logs.some(log => log.address.toLowerCase() === engine!.toLowerCase()
            && log.topics[0] === toEventSelector('EngineActivated(address,address,address)')))
            activationTransactions[engine!.toLowerCase()] = r.transactionHash
          migrationGas += r.gasUsed
          await store.append({
            kind: 'migration_transaction',
            contractName: step.contractName,
            function: step.function,
            hash: r.transactionHash,
            block: r.blockNumber,
          })
        }
      } finally {
        await request('anvil_stopImpersonatingAccount', [owner])
      }
      const feePolicyAddress = await client.readContract({address:engine!,abi:parseAbi(['function policy() view returns(address)']),functionName:'policy'})
      const feeConfigure = (param: number, value: bigint, op: number) => ownerSend(feePolicyAddress,
        encodeFunctionData({abi:parseAbi(['function configure(address,uint8,uint256,uint8)']), functionName:'configure', args:[engine!,param,value,op]}))
      if (keeperMode) {
        await feeConfigure(0, 1000n, 0)
        await feeConfigure(1, BigInt(account.address), 0)
        await request('evm_increaseTime', [48*3600])
        await request('evm_mine', [])
        await feeConfigure(0, 0n, 1)
        await feeConfigure(1, 0n, 1)
        await ownerSend(engine!, encodeFunctionData({abi, functionName:'keeperConfigure',args:[0,0n,1]}))
        const marketPolicy = await client.readContract({address:engine!,abi:parseAbi(['function policy() view returns(address)']),functionName:'policy'})
        for (const param of [2,3,5]) await ownerSend(marketPolicy, encodeFunctionData({abi:parseAbi(['function configure(address,uint8,uint256,uint8)']), functionName:'configure',args:[engine!,param,0n,1]}))
      }
      expect(migrationGas).toBeLessThanOrEqual(22_000_000n)
      await store.append({ kind: 'migration_gas', actual: migrationGas, budget: '22000000' })
      expect(
        await client.readContract({
          address: old,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [owner],
        })
      ).toBe(0n)
      expect(
        await client.readContract({
          address: old,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [account.address],
        })
      ).toBe(otherShares)
      const engineAbi = JSON.parse(
        await readFile(
          'contracts-v4/out/MintwareMarketEngine.sol/MintwareMarketEngine.json',
          'utf8'
        )
      ).abi
      await client.simulateContract({
        address: old,
        abi: engineAbi,
        functionName: 'withdraw',
        args: [otherShares, account.address, 0n, 0n],
        account: account.address,
      })
      await store.append({ kind: 'faucet_seed', seed0, seed1, additionalEngineDeposit: '0' })
      const keyRaw = await client.readContract({ address: engine, abi, functionName: 'poolKey' })
      const poolId = keccak256(
        encodeAbiParameters(
          [
            { type: 'address' },
            { type: 'address' },
            { type: 'uint24' },
            { type: 'int24' },
            { type: 'address' },
          ],
          keyRaw
        )
      )
      expect(poolId).not.toBe(originalChain.monitorMarket!.poolId)
      const codeHash = keccak256((await client.getCode({ address: engine }))!)
      // Explicit, process-local admission only; restore in finally. Public admissions stay unchanged.
      ;(agenticChains as Record<number, AgenticChain>)[84532] = {
        ...originalChain,
        marketTrust: { ...originalChain.marketTrust!, engine, codeHashes: [codeHash] },
        monitorMarket: { ...originalChain.monitorMarket!, poolId, codeHash },
      }
      ;(marketAdmissions as Record<number, readonly MarketAdmission[]>)[84532] = [
        { ...newLivePriceForkAdmission, engine },
      ]
      ;(policies as Record<string, typeof policy>)[`84532:${engine.toLowerCase()}`] = policy
      const snapshot = () => readSnapshot(84532, engine!, { fork: url })
      const run = () =>
        cycle({
          chainId: 84532,
          engine: engine!,
          fork: url,
          executeLocal: true,
          store,
          findings: [],
          operator: keeperMode ? account : undefined,
        })
      const capital = capitalForkProof(client, url, { ...registry[0], address: engine }, owner)
      const capitalBefore = await capital.capture('before_deploy')
      expect(capitalBefore.activity).toBe('idle')
      const initial = await snapshot()
      expect(initial.admitted).toBe(true)
      expect(initial.errors).toEqual([])
      expect(
        (BigInt(initial.spotQuote) * 10000n) / BigInt(initial.markQuote)
      ).toBeGreaterThanOrEqual(9999n)
      expect((BigInt(initial.spotQuote) * 10000n) / BigInt(initial.markQuote)).toBeLessThanOrEqual(
        10001n
      )
      const signPrepared = async (result: Awaited<ReturnType<typeof run>>, action: string) => {
        expect(result.decisions[0].action, json(result)).toBe(action)
        if (keeperMode) {
          expect(result.outcomes[0].status, json(result)).toBe('sent')
          expect(result.outcomes[0].decisionHash).toMatch(/^0x[0-9a-f]{64}$/)
          const mined = await client.getTransactionReceipt({hash:result.outcomes[0].txHash!})
          const events = parseEventLogs({abi:parseAbi(['event KeeperAction(uint8 indexed action,uint256 amount0,uint256 amount1,uint256 valueQuote,bytes32 reasonCode,bytes32 decisionHash)']),logs:mined.logs})
          expect(events).toHaveLength(1)
          expect(events[0].args.decisionHash).toBe(result.outcomes[0].decisionHash)
          // Operator journal is durable before sending; owner signature is not used.
          await request('evm_increaseTime', [60]); await request('evm_mine', [])
          return
        }
        expect(result.outcomes[0].status, json(result)).toBe('prepared')
        const tx = result.outcomes[0].prepared!
        const r = await ownerSend(tx.to, tx.data)
        await store.append({
          kind: 'test_owner_signed_prepared',
          taskId: result.taskIds[0],
          hash: r.transactionHash,
          idleShareAfterBps: idleShare(await snapshot()),
        })
      }
      const checkDepth = async (result: Awaited<ReturnType<typeof run>>) => {
        if (result.decisions[0].reason !== 'rebalance_swap_exceeds_slippage') return false
        expect(result.decisions[0].routing).toBe('escalate')
        expect(result.measures.actionsTaken).toBe(0)
        expect(result.outcomes.every((o) => !o.txHash && !o.prepared)).toBe(true)
        await store.append({ kind: 'depth_escalation', result })
        await writeEvidence(
          keeperMode ? 'evals/agentic/ops/keeper-bounds-fork-evidence.json' : 'evals/agentic/ops/faucet-pool-fork-evidence.json',
          json({
            block,
            engine,
            poolId,
            priceFixtures: false,
            funding,
            seed0,
            seed1,
            additionalEngineDeposit: '0',
            lifecycle: 'depth escalation; subsequent steps not reached',
            fullAgentLog: await store.entries(),
          }) + '\n'
        )
        // T21 must not report a successful capital proof when depth stopped it before settlement.
        expect(
          capital.stages,
          'capital proof incomplete: pool depth stopped the lifecycle'
        ).toHaveLength(3)
        console.info('T15.3 depth escalation before transaction; remaining lifecycle not reached')
        return true
      }
      if (keeperMode) {
        // Tighten instantly, prove the agent escalates, then deliberately simulate the same
        // over-limit calldata against the chain (no transaction sent). Revert this test-only branch.
        const checkpoint = await request('evm_snapshot', [])
        const before = await snapshot()
        const proposed = decide(before, policy)[0]
        expect(proposed.action).toBe('deployLiquidity')
        const marketPolicy = await client.readContract({address:engine!,abi:parseAbi(['function policy() view returns(address)']),functionName:'policy'})
        await ownerSend(marketPolicy, encodeFunctionData({abi:parseAbi(['function configure(address,uint8,uint256,uint8)']),functionName:'configure',args:[engine!,2,1n,0]}))
        const blocked = await run()
        expect(blocked.decisions[0].reason).toBe('keeper_action_limit')
        expect(blocked.measures.actionsTaken).toBe(0)
        await expect(client.call({account:account.address,to:engine!,data:calldata(proposed,decisionHash(before,policy,proposed))})).rejects.toThrow()
        expect(await request('evm_revert', [checkpoint])).toBe(true)
        await request('evm_mine', [])
      }
      const deployment = await run()
      if (await checkDepth(deployment)) return
      await signPrepared(deployment, 'deployLiquidity')
      expect(BigInt((await snapshot()).liquidity)).toBeGreaterThan(0n)
      if (keeperMode) {
        // A separate holder exits the NEW engine between keeper deployment and recenter.
        const newShares=await client.readContract({address:engine!,abi:erc20Abi,functionName:'balanceOf',args:[owner]})
        await ownerSend(engine!,encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[account.address,newShares/100n]}))
        await receipt(await wallet.writeContract({address:engine!,abi:parseAbi(['function withdraw(uint256,address,uint256,uint256) returns(uint256,uint256,uint256)']),functionName:'withdraw',args:[newShares/100n,account.address,0n,0n],chain:null}))
        expect(await client.readContract({address:engine!,abi:erc20Abi,functionName:'balanceOf',args:[account.address]})).toBe(0n)
      }
      const capitalDeployed = await capital.capture('after_deploy')
      expect(capitalDeployed.activity).toBe('deployed')
      expect(capitalDeployed.exit.amounts).not.toEqual(capitalBefore.exit.amounts)
      await exec(
        'bash',
        [
          '-c',
          '"$1" build --offline contracts-v4/test/fork/AgenticJourneySwap.sol',
          'forge',
          forge,
        ],
        { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }
      )
      const artifact = JSON.parse(
        await readFile('contracts-v4/out/AgenticJourneySwap.sol/AgenticJourneySwap.json', 'utf8')
      )
      const helper = (
        await receipt(
          await wallet.deployContract({
            abi: artifact.abi,
            bytecode: artifact.bytecode.object,
            args: [originalChain.monitorMarket!.manager],
            chain: null,
          })
        )
      ).contractAddress!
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
      // External trader inventory is bounded to one seed pair; never deposited into the engine.
      await fund(tokens[0], account.address, seed0)
      await fund(tokens[1], account.address, seed1)
      const key = {
        currency0: keyRaw[0],
        currency1: keyRaw[1],
        fee: keyRaw[2],
        tickSpacing: keyRaw[3],
        hooks: keyRaw[4],
      }
      async function move(target: number) {
        const before = await snapshot()
        const limit = sqrtAtTick(target)
        const zeroForOne = limit < BigInt(before.sqrtPriceX96)
        const token = before.balances[zeroForOne ? 0 : 1]
        const budget = await client.readContract({
          address: token.token as Address,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [account.address],
        })
        await write(token.token as Address, erc20Abi, 'approve', [helper, budget])
        await write(helper, artifact.abi, 'swap', [
          key,
          { zeroForOne, amountSpecified: -budget, sqrtPriceLimitX96: limit },
          { takeClaims: false, settleUsingBurn: false },
          '0x',
        ])
        expect((await snapshot()).sqrtPriceX96).toBe(String(limit))
        await store.append({
          kind: 'real_swap',
          target,
          idleShareAfterBps: idleShare(await snapshot()),
        })
      }
      const position = await snapshot()
      const edge = position.tickUpper - position.edgeTicks + 1
      await move(edge)
      await request('evm_increaseTime', [Number(position.cooldown) + 1])
      await request('evm_mine', [])
      if (keeperMode) await client.call({account:'0x000000000000000000000000000000000000bEEF',to:engine!,data:encodeFunctionData({abi,functionName:'recenter',args:[1n]})})
      const recenter = await run()
      expect(recenter.decisions[0].action, json(recenter)).toBe('recenter')
      expect(recenter.outcomes[0].status, json(recenter)).toBe('sent')
      const capitalRecentered = await capital.capture('after_recenter')
      expect(capitalRecentered.range).not.toEqual(capitalDeployed.range)
      expect(capitalRecentered.exit.amounts).not.toEqual(capitalDeployed.exit.amounts)
      const settlement = await capital.settle(capitalRecentered)
      await writeEvidence(
        'evals/agentic/capital/fork-proof.json',
        json({ stages: capital.stages, settlement, localOnly: true }) + '\n'
      )
      // Recenter may collect fees above threshold. Let the agent harvest before its deploy decision.
      let rebalance = await run()
      if (rebalance.decisions[0].action === 'harvest') {
        expect(rebalance.outcomes[0].status).toBe('sent')
        rebalance = await run()
      }
      if (rebalance.decisions[0].action === 'allocateIdle') {
        await signPrepared(rebalance, 'allocateIdle')
        rebalance = await run()
      }
      if (await checkDepth(rebalance)) return
      await signPrepared(rebalance, 'deployLiquidity')
      const after = await snapshot()
      expect(BigInt(idleShare(after)!)).toBeLessThan(BigInt(rebalance.measures.idleShareBeforeBps!))
      const idleValue = after.balances.reduce(
        (sum, b, i) => sum + value(after, i, BigInt(b.engine) + BigInt(b.idle)),
        0n
      )
      const targetValue = (BigInt(after.nav!) * BigInt(policy.targetIdleBps)) / 10000n
      expect(idleValue).toBeGreaterThanOrEqual(targetValue)
      // Reserve remains intact; residual excess must be below the faucet deploy threshold.
      expect(idleValue - targetValue).toBeLessThan(BigInt(policy.minimumDeployQuote))
      for (let i = 0; i < 3; i++) {
        await move(after.tick + 20)
        await move(after.tick - 20)
      }
      if (keeperMode) await client.call({account:'0x000000000000000000000000000000000000bEEF',to:engine!,data:encodeFunctionData({abi,functionName:'harvest'})})
      const feesBefore = keeperMode ? (await snapshot()).feePolicy! : undefined
      const harvest = await run()
      expect(harvest.decisions[0].action, json(harvest)).toBe('harvest')
      expect(harvest.outcomes[0].status, json(harvest)).toBe('sent')
      if (keeperMode) {
        const accrued = (await snapshot()).feePolicy!
        expect(accrued.effectiveBps).toBe(1000)
        const mined = await client.getTransactionReceipt({hash:harvest.outcomes[0].txHash!})
        const collected = parseEventLogs({abi:parseAbi(['event TradingFeesCollected(uint256 gross0,uint256 gross1,uint256 fee0,uint256 fee1)']), logs:mined.logs})
        expect(collected).toHaveLength(1)
        const event = collected[0].args
        expect(event.gross0 + event.gross1).toBeGreaterThan(0n)
        expect(event.fee0).toBe(event.gross0 / 10n)
        expect(event.fee1).toBe(event.gross1 / 10n)
        expect(BigInt(accrued.owed[0]) - BigInt(feesBefore!.owed[0])).toBe(event.fee0)
        expect(BigInt(accrued.owed[1]) - BigInt(feesBefore!.owed[1])).toBe(event.fee1)
        const walletBalances = () => Promise.all(tokens.map(token => client.readContract({address:token,abi:erc20Abi,functionName:'balanceOf',args:[account.address]})))
        const beforeClaim = await walletBalances()
        await write(engine!, parseAbi(['function claimFees()']), 'claimFees', [])
        const afterClaim = await walletBalances()
        expect(afterClaim.map((v,i) => String(v-beforeClaim[i]))).toEqual(accrued.owed)
        expect((await snapshot()).feePolicy!.owed).toEqual(['0','0'])
        await feeConfigure(0, 1500n, 0)
        const pending = await snapshot()
        expect(pending.feePolicy!.effectiveBps).toBe(1000)
        expect(pending.feePolicy!.pending[0].value).toBe('1500')
        await expect(client.simulateContract({address:feePolicyAddress,abi:parseAbi(['function configure(address,uint8,uint256,uint8)']),functionName:'configure',args:[engine!,0,0n,1],account:owner})).rejects.toThrow()
        const inbox = normalize({...registry[0],address:engine!}, 'ops', {snapshot:pending})
        expect(inbox.conditions.filter(c => c.key === 'fee-policy:0').map(c => c.audience)).toEqual(['operations','owner_signer'])
        const inboxStore = new OpsStore(`${store.root}/fee-inbox`)
        await reconcile(inboxStore, `${registry[0].id}:ops`, inbox.conditions, pending.timestamp * 1000)
        const inboxItems = project(await inboxStore.entries(), pending.timestamp * 1000).filter(item => item.key.startsWith('fee-policy:'))
        expect(inboxItems).toHaveLength(2)
        expect(inboxItems.every(item => item.state === 'open' && item.title.includes(pending.feePolicy!.pending[0].eta))).toBe(true)
        const feeCapital = await capital.capture('after_fee_claim')
        expect(feeCapital.fees.netOfProtocolFee).toBe(true)
        expect(capital.stages.at(-1)!.facts.some(f => f.text.includes('Mintware takes 10% of trading fees earned'))).toBe(true)
        const remaining = await client.readContract({address:engine!,abi:erc20Abi,functionName:'balanceOf',args:[owner]})
        await ownerSend(engine!, encodeFunctionData({abi:engineAbi,functionName:'withdraw',args:[remaining/100n,owner,0n,0n]}))
        await writeEvidence('evals/agentic/ops/fee-fork-proof.json', json({localOnly:true,block,engine,policy:feePolicyAddress,collected:event,owed:accrued.owed,claimed:afterClaim.map((v,i)=>v-beforeClaim[i]),pending:pending.feePolicy,inbox:inboxItems,capital:feeCapital,withdrawal:'settled before ETA'})+'\n')
      }
      await request('evm_increaseTime', [keeperMode ? 4*86400+1 : 90001])
      await request('evm_mine', [])
      const stale = await run()
      expect(stale.decisions[0].routing).toBe('escalate')
      expect(stale.measures.actionsTaken).toBe(0)
      await expect(
        client.simulateContract({
          address: engine,
          abi: engineAbi,
          functionName: 'recenter',
          args: [1n],
          account: account.address,
        })
      ).rejects.toThrow('StaleMark')
      await writeEvidence(
        keeperMode ? 'evals/agentic/ops/keeper-bounds-fork-evidence.json' : 'evals/agentic/ops/faucet-pool-fork-evidence.json',
        JSON.stringify(
          {
            block,
            engine,
            poolId,
            codeHash,
            admission: 'FORK ONLY; no public deployment',
            keeperMode,
            localOnly: true,
            priceFixtures: false,
            seed0,
            seed1,
            additionalEngineDeposit: '0',
            lifecycle: 'complete',
            funding,
            initial,
            afterRebalance: after,
            idleShareAfterRebalance: idleShare(after),
            fullAgentLog: await store.entries(),
            simulation: simulation.stdout,
          },
          (_, v) => (typeof v === 'bigint' ? String(v) : v),
          2
        ) + '\n'
      )
      console.info(
        'T15.3 faucet fixture-free lifecycle passed',
        json({ block, engine, poolId, log: store.root, idleShareAfterRebalance: idleShare(after) })
      )
    } finally {
      ;(agenticChains as Record<number, AgenticChain>)[84532] = originalChain
      ;(marketAdmissions as Record<number, readonly MarketAdmission[]>)[84532] = originalAdmissions
      if (engine) delete activationTransactions[engine.toLowerCase()]
      if (engine)
        delete (policies as Record<string, typeof policy>)[`84532:${engine.toLowerCase()}`]
      vi.restoreAllMocks()
      await fork?.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  600000
)
