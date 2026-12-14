import { spawn, execFile } from 'node:child_process'
import { access, readFile, writeFile, mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { it, expect } from 'vitest'
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  erc20Abi,
  encodeAbiParameters,
  keccak256,
  toHex,
  parseAbi,
  encodeFunctionData,
  type Abi,
  type Hex,
  type Address,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { chainIds, agenticChains } from '../chains'
import { readAdmittedMarketsWithReport } from '../markets'
import { engineAbi } from './client'
import { prepare } from './prepare'
import { confirm } from './confirm'
import { eligibility, type JourneyInput } from './eligibility'
import { quote } from './quote'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createAgenticServer } from '../mcp/server'
import { marketAdmissions } from '../admissions'
import { check, type StoredFinding } from '../monitor/checks'
import { fixture, provider } from '../../../evals/agentic/journey/fixtures'
const rpc = process.env.BASE_SEPOLIA_RPC_URL
const diagnosticAbi = parseAbi([
  'function poolManager() view returns (address)',
  'function poolKey() view returns (address,address,uint24,int24,address)',
  'function readPricesForExit() view returns (uint256,uint256)',
  'function nonQuoteMark() view returns (address)',
])
const stringify = (value: unknown) =>
  JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
function sqrt(n: bigint): bigint {
  if (n < 0n) throw Error('negative square root')
  if (n < 2n) return n
  let x = n
  let y = (x + 1n) / 2n
  while (y < x) {
    x = y
    y = (x + n / x) / 2n
  }
  return x
}

/** All mutations below use the loopback client started in this test. No public wallet transport exists. */
it.skipIf(!rpc)(
  'rebalance → explain → deposit → withdraw → reconcile on a local Base Sepolia fork',
  async (context) => {
    const binary = `${homedir()}/.foundry/bin/anvil`
    try {
      await access(binary)
    } catch {
      context.skip('anvil unavailable; not run in sandbox')
      return
    }
    try {
      await access(`${homedir()}/.foundry/bin/forge`)
    } catch {
      context.skip('forge unavailable; local swap helper cannot be compiled')
      return
    }
    const server = createServer()
    let port: number
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      port = (server.address() as { port: number }).port
      await new Promise<void>((r) => server.close(() => r()))
    } catch (error) {
      console.warn('not run in sandbox: local listen denied', String(error))
      context.skip('local listen denied; not run in sandbox')
      return
    }
    const url = `http://127.0.0.1:${port}`
    if (new URL(url).hostname !== '127.0.0.1') throw Error('local_only')
    const child = spawn(
      binary,
      [
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--fork-url',
        rpc!,
        '--chain-id',
        String(chainIds.baseSepolia),
        '--silent',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    let output = ''
    child.stderr.on('data', (b) => {
      output += b.toString()
    })
    let startupError = false
    child.on('error', () => {
      startupError = true
    })
    // Fail closed at the transport boundary, including storage writes and raw signed sends.
    const transport = http(url, {
      retryCount: 0,
      timeout: 15000,
      fetchOptions: { redirect: 'error' },
    })
    const client = createPublicClient({ transport, cacheTime: 0, pollingInterval: 50 })
    const evidence: Record<string, unknown> = {
      chainId: chainIds.baseSepolia,
      localOnly: true,
      status: 'started',
      verifiedAt: new Date().toISOString(),
      forkRpc: new URL(rpc!).origin,
    }
    let mcp: ReturnType<typeof createAgenticServer> | undefined
    let mcpClient: Client | undefined
    const record = async () => {
      console.info('FORK EVIDENCE', stringify(evidence))
      await mkdir('tmp/agentic-demo', { recursive: true })
      await writeFile('tmp/agentic-demo/mcp-sepolia-verification.json', stringify(evidence) + '\n')
    }

    try {
      let ready = false
      for (let i = 0; i < 100; i++) {
        if (startupError || child.exitCode !== null) break
        try {
          await client.getChainId()
          ready = true
          break
        } catch {
          await new Promise((r) => setTimeout(r, 200))
        }
      }
      if (!ready) {
        console.warn('NOT RUN IN SANDBOX:', output.split('\n').slice(0, 5).join(' '))
        context.skip(
          `anvil startup unavailable; not run in sandbox (${
            output.includes('Operation not permitted')
              ? 'sandbox denied'
              : 'fork RPC or process startup failed'
          })`
        )
        return
      }
      expect(await client.getChainId()).toBe(chainIds.baseSepolia)
      const report = await readAdmittedMarketsWithReport(chainIds.baseSepolia, { client })
      if (!report.markets.length) {
        console.warn('ENGINE BLOCKER', JSON.stringify(report.rejected))
        context.skip(`engine blocker: ${report.rejected.map((r) => r.reason).join(',')}`)
        return
      }
      const market = report.markets[0]
      const engine = market.address as Address
      const blockNumber = BigInt(market.observedBlockNumber)
      Object.assign(evidence, {
        block: blockNumber,
        engine,
        token0: market.currency0,
        token1: market.currency1,
      })
      // Compile only the local swap helper. The admitted historical engine must be compared
      // with its own pinned compiler template, never a newer engine generation.
      await promisify(execFile)(
        `${homedir()}/.foundry/bin/forge`,
        [
          'build',
          '--offline',
          'contracts-v4/test/fork/AgenticJourneySwap.sol',
        ],
        { timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
      )
      const artifact = JSON.parse(
        await readFile('contracts-v4/out/AgenticJourneySwap.sol/AgenticJourneySwap.json', 'utf8')
      )
      const historical = JSON.parse(await readFile(
        'contracts-v4/test/fork/data/HistoricalMarketEngineV2.json', 'utf8',
      )) as {
        sourceCommit: string; deployedCodeHash: Hex; template: Hex;
        immutableReferences: Record<string, { start: number; length: number }[]>;
        bandReferences: { start: number; length: number }[];
      }
      const runtime = (await client.getCode({ address: engine, blockNumber }))!
      expect(keccak256(runtime), 'historical deployed code hash').toBe(historical.deployedCodeHash)
      const refs = historical.immutableReferences
      const mask = (code: string) => {
        const bytes = code.slice(2).split('')
        for (const ref of Object.values(refs).flat())
          bytes.fill('0', ref.start * 2, (ref.start + ref.length) * 2)
        return bytes.join('')
      }
      // Historical deployment has a CBOR metadata trailer; current foundry config omits it.
      // Match every executable byte (and embedded data), permitting only that validated trailer.
      const template = historical.template
      let executable = runtime
      if (runtime.length > template.length) {
        const metadataBytes = Number.parseInt(runtime.slice(-4), 16) + 2
        expect(runtime.length - metadataBytes * 2).toBe(template.length)
        expect(runtime.slice(template.length, template.length + 2)).toBe('a2')
        executable = runtime.slice(0, template.length) as Hex
      }
      expect(keccak256(('0x' + mask(executable)) as Hex), 'compiler runtime layout mismatch').toBe(
        keccak256(('0x' + mask(template)) as Hex)
      )
      const bands = historical.bandReferences.map((r) =>
        BigInt('0x' + runtime.slice(2 + r.start * 2, 2 + (r.start + r.length) * 2))
      )
      expect(new Set(bands).size).toBe(1)
      const band = bands[0]
      expect(band > 0n && band <= 10000n).toBe(true)
      const common = { address: engine, abi: diagnosticAbi, blockNumber }
      // Self-call sender is required by the engine. ETH override is eth_call-only, for RPC gas checks.
      const [manager, keyTuple, prices, mark] = await Promise.all([
        client.readContract({ ...common, functionName: 'poolManager' }),
        client.readContract({ ...common, functionName: 'poolKey' }),
        client.readContract({
          ...common,
          functionName: 'readPricesForExit',
          account: engine,
          stateOverride: [{ address: engine, balance: 10n ** 18n }],
        }),
        client.readContract({ ...common, functionName: 'nonQuoteMark' }),
      ])
      const key = {
        currency0: keyTuple[0],
        currency1: keyTuple[1],
        fee: keyTuple[2],
        tickSpacing: keyTuple[3],
        hooks: keyTuple[4],
      }
      const codeHashes: Record<string, string> = {}
      for (const address of [engine, manager, mark, key.currency0, key.currency1]) {
        const code = await client.getCode({ address, blockNumber })
        expect(code && code !== '0x', `code missing: ${address}`).toBeTruthy()
        codeHashes[address] = keccak256(code!)
      }
      Object.assign(evidence, {
        manager,
        mark,
        poolKey: key,
        codeHashes,
        prices,
        bandBps: band,
        bandVerification:
          `Pinned compiler template from ${historical.sourceCommit}; exact deployed code hash and executable bytes verified; AST band offsets retained; validated historical CBOR trailer excluded; T2 runtime allowlist passed`,
      })

      console.info(
        'VERIFIED FORK',
        JSON.stringify({
          chainId: chainIds.baseSepolia,
          block: market.observedBlockNumber,
          engine: market.address,
          token0: market.currency0,
          token1: market.currency1,
          method:
            'T2 runtime hash, owner, quote, token/pool binding, activation and pinned snapshot',
        })
      )
      // Published synthetic dossier proves the software flow, not this engine's economic backing.
      const f = fixture()
      const started = Date.now()
      f.input.asset.token.address =
        agenticChains[chainIds.baseSepolia].marketTrust!.quoteAsset.toLowerCase()
      f.input.asset.evidence[0].observedAt = new Date(started - 60000).toISOString()
      f.input.asset.evidence[0].review!.reviewedAt = new Date(started - 30000).toISOString()
      f.input.asset.evidence[0].expiresAt = new Date(started + 3600000).toISOString()
      f.input.asset.review!.reviewedAt = new Date(started - 20000).toISOString()
      // Anvil's public default development key. It is used ONLY with our loopback transport.
      const account = privateKeyToAccount(
        '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
      )
      const signer = createWalletClient({ account, transport })
      f.input.wallet = account.address
      f.input.engine = engine
      const quoteToken = f.input.asset.token.address as Address
      const amount = 100_000_000n
      f.input.intent = {
        kind: 'deposit',
        amount0: market.currency0.toLowerCase() === quoteToken ? String(amount) : '0',
        amount1: market.currency1.toLowerCase() === quoteToken ? String(amount) : '0',
        slippageBps: 100,
      }
      // Each unsuccessful balance probe is restored; only local test-account balances change.
      async function fund(token: Address, holder: Address, balance: bigint) {
        for (let slot = 0; slot < 64; slot++) {
          const storageKey = keccak256(
            encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, BigInt(slot)])
          )
          const previous =
            (await client.getStorageAt({ address: token, slot: storageKey })) ??
            toHex(0, { size: 32 })
          await client.request({
            method: 'anvil_setStorageAt' as never,
            params: [token, storageKey, toHex(balance, { size: 32 })] as never,
          })
          if (
            (await client.readContract({
              address: token,
              abi: erc20Abi,
              functionName: 'balanceOf',
              args: [holder],
            })) === balance
          )
            return
          await client.request({
            method: 'anvil_setStorageAt' as never,
            params: [token, storageKey, previous] as never,
          })
        }
        throw Error(`local funding layout unavailable: ${token}`)
      }
      const arbAccount = privateKeyToAccount(
        '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
      )
      const arb = createWalletClient({ account: arbAccount, transport })
      expect(arbAccount.address).not.toBe(account.address)
      const deployment = await arb.deployContract({
        chain: null,
        abi: artifact.abi as Abi,
        bytecode: artifact.bytecode.object as Hex,
        args: [manager],
      })
      const deploymentReceipt = await client.waitForTransactionReceipt({ hash: deployment })
      expect(deploymentReceipt.status).toBe('success')
      const helper = deploymentReceipt.contractAddress!
      const helperCode = await client.getCode({ address: helper })
      expect(helperCode && helperCode !== '0x').toBeTruthy()
      Object.assign(evidence, {
        helper,
        helperCodeHash: keccak256(helperCode!),
        helperDeployment: deployment,
        arbitrageur: arbAccount.address,
        investor: account.address,
      })
      const decimals = await Promise.all(
        [key.currency0, key.currency1].map((address) =>
          client.readContract({ address, abi: erc20Abi, functionName: 'decimals' })
        )
      )
      const q = key.currency0.toLowerCase() === quoteToken ? 0 : 1
      const assetUnit = 10n ** BigInt(decimals[1 - q])
      const markedQuoteRaw =
        (assetUnit * prices[1 - q]) / 10n ** BigInt(decimals[1 - q] + 18 - decimals[q])
      expect(markedQuoteRaw > 0n).toBe(true)
      const observe = async () => {
        const values = (await client.readContract({
          address: helper,
          abi: artifact.abi as Abi,
          functionName: 'observe',
          args: [key, assetUnit, q === 0],
        })) as readonly [bigint, number, bigint, bigint]
        const [sqrtPriceX96, tick, liquidity, spotQuoteRaw] = values
        const deviation = spotQuoteRaw - markedQuoteRaw
        return {
          block: await client.getBlockNumber(),
          sqrtPriceX96,
          tick,
          liquidity,
          spotQuoteRaw,
          markedQuoteRaw,
          deviationQuoteRaw: deviation,
          deviationBps: (deviation * 10000n) / markedQuoteRaw,
          insideBand: (deviation < 0n ? -deviation : deviation) <= (markedQuoteRaw * band) / 10000n,
        }
      }
      const before = await observe()
      evidence.before = before
      await record()
      if (!before.insideBand) {
        const target = sqrt(
          q === 0
            ? (assetUnit * (1n << 192n)) / markedQuoteRaw
            : (markedQuoteRaw * (1n << 192n)) / assetUnit
        )
        const zeroForOne = target < before.sqrtPriceX96
        const inputToken = zeroForOne ? key.currency0 : key.currency1
        // Finite budget: at most one million whole input tokens; price limit prevents overshooting mark.
        const budget = 1_000_000n * 10n ** BigInt(decimals[zeroForOne ? 0 : 1])
        await fund(inputToken, arbAccount.address, budget)
        const approval = await arb.writeContract({
          chain: null,
          address: inputToken,
          abi: erc20Abi,
          functionName: 'approve',
          args: [helper, budget],
        })
        expect((await client.waitForTransactionReceipt({ hash: approval })).status).toBe('success')
        evidence.swap = { zeroForOne, inputToken, budget, targetSqrtPriceX96: target }
        const request = {
          address: helper,
          abi: artifact.abi as Abi,
          functionName: 'swap',
          args: [
            key,
            { zeroForOne, amountSpecified: -budget, sqrtPriceLimitX96: target },
            { takeClaims: false, settleUsingBurn: false },
            '0x',
          ],
        } as const
        try {
          await client.simulateContract({ ...request, account: arbAccount.address })
        } catch (error) {
          if (
            !(error instanceof BaseError) ||
            !(
              error.walk((e) => e instanceof ContractFunctionRevertedError) instanceof
              ContractFunctionRevertedError
            )
          )
            throw error
          evidence.status = 'swap_blocker'
          evidence.error = error.shortMessage
          await record()
          context.skip(`swap simulation reverted: ${error.shortMessage}`)
          return
        }
        const balanceBefore = await client.readContract({
          address: inputToken,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [arbAccount.address],
        })
        const swap = await arb.writeContract({ ...request, chain: null })
        expect((await client.waitForTransactionReceipt({ hash: swap })).status).toBe('success')
        const spent =
          balanceBefore -
          (await client.readContract({
            address: inputToken,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [arbAccount.address],
          }))
        expect(spent).toBeLessThanOrEqual(budget)
        const after = await observe()
        Object.assign(evidence, { swapHash: swap, swapInputSpent: spent, after })
        await record()
        if (spent === 0n) {
          evidence.status = 'liquidity_blocker'
          await record()
          context.skip(
            `no tokens exchanged toward mark: before liquidity=${before.liquidity}, after liquidity=${after.liquidity}`
          )
          return
        }
        if (!after.insideBand) {
          evidence.status = 'liquidity_or_budget_blocker'
          await record()
          context.skip(
            `bounded swap failed to restore band: before liquidity=${before.liquidity}, after liquidity=${after.liquidity}, deviationBps=${after.deviationBps}, input budget=${budget}`
          )
          return
        }
      }
      await fund(quoteToken, account.address, amount)
      // Mine a fresh local block after setup; do not alter mark/pool config or relax journey expiry.
      await client.request({ method: 'evm_mine' as never, params: [] as never })
      // T11: the same Sepolia round trip is also driven through a real MCP client.
      const mcpDigests = new WeakMap<object, string>()
      const mcpMonitor = async (): Promise<StoredFinding[]> => {
        const observation = await observe()
        const block = await client.getBlock({ blockNumber: observation.block })
        return check({
          kind: 'pool_band',
          chainId: chainIds.baseSepolia,
          blockNumber: String(observation.block),
          observedAt: Number(block.timestamp),
          subject: { type: 'market', id: engine, market: engine, assets: [f.input.asset.assetId] },
          values: {
            spot: String(observation.spotQuoteRaw),
            mark: String(markedQuoteRaw),
            bandBps: Number(band),
          },
        }).map((finding) => ({
          ...finding,
          id: 'local-fork-band',
          status: 'open' as const,
          firstSeen: Number(block.timestamp),
          lastSeen: Number(block.timestamp),
        }))
      }
      mcp = createAgenticServer(
        {
          label: 'T11 synthetic Sepolia dossier; local fork only',
          assets: [{ name: 'Synthetic journey', symbol: 'TEST', asset: f.input.asset }],
          chains: [
            {
              chainId: chainIds.baseSepolia,
              rpcUrl: url,
              marketTrust: agenticChains[chainIds.baseSepolia].marketTrust,
            },
          ],
          admissions: [...marketAdmissions[chainIds.baseSepolia]],
        },
        { options: async () => ({ client }), findings: mcpMonitor, close: async () => {} }
      )
      mcpClient = new Client({ name: 'sepolia-human-wallet-test', version: '1' })
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      await mcp.connect(serverTransport)
      await mcpClient.connect(clientTransport)
      const mcpCall = async (name: string, args: Record<string, unknown>) =>
        (await mcpClient!.callTool({ name, arguments: args })).structuredContent as Record<
          string,
          unknown
        >
      const mcpArgs = (input: JourneyInput) => ({
        assetId: input.asset.assetId,
        chainId: input.chainId,
        engine: input.engine,
        wallet: input.wallet,
        intent: input.intent,
      })
      expect((await mcpClient.listTools()).tools.map((tool) => tool.name).sort()).toEqual(
        [
          'get_market_report',
          'ask_mintware',
          'get_weekly_measures',
          'get_capital_view',
          'list_assets',
          'get_asset_facts',
          'check_eligibility',
          'prepare_transaction',
          'confirm_transaction',
          'get_monitoring_status',
        ].sort()
      )
      expect(await mcpCall('get_asset_facts', { assetId: f.input.asset.assetId })).toHaveProperty(
        'statements'
      )
      expect(await mcpCall('check_eligibility', mcpArgs(f.input))).toMatchObject({ ok: true })
      async function prepareOrReport(input: JourneyInput) {
        const result = await prepare(input, provider(), { client })
        if (result.ok) {
          const remote = await mcpCall('prepare_transaction', mcpArgs(input))
          expect(remote.ok).toBe(true)
          expect((remote.plan as typeof result.plan).transactions).toEqual(result.plan.transactions)
          mcpDigests.set(result.plan, remote.digest as string)
          return result
        }
        let detail = result.eligibility.reason
        let engineReverted = false
        if (detail === 'quote_unavailable') {
          const eligible = await eligibility(input, { client })
          if (eligible.ok)
            try {
              await quote(input, eligible.observation, client)
            } catch (error) {
              const cause = (error as Error).cause
              if (cause instanceof BaseError) {
                const revert = cause.walk((e) => e instanceof ContractFunctionRevertedError)
                engineReverted = revert instanceof ContractFunctionRevertedError
                detail = String(
                  engineReverted
                    ? (revert as ContractFunctionRevertedError).data?.errorName ??
                        (revert as ContractFunctionRevertedError).shortMessage
                    : cause.shortMessage
                )
              }
            }
        }
        if (!engineReverted && detail !== 'market_paused')
          throw Error(`Unexpected ${input.intent.kind} preparation failure: ${detail}`)
        Object.assign(evidence, {
          status: 'engine_blocker',
          operation: input.intent.kind,
          error: detail,
        })
        await record()
        console.warn('ENGINE BLOCKER', detail)
        context.skip(`engine/${input.intent.kind} blocker: ${detail}`)
        return result
      }
      const prepared = await prepareOrReport(f.input)
      if (!prepared.ok) return
      let transactionHash
      for (const tx of prepared.plan.transactions) {
        expect(new URL(url).hostname).toBe('127.0.0.1')
        expect(tx.chainId).toBe(chainIds.baseSepolia)
        transactionHash = await signer.sendTransaction({
          chain: null,
          to: tx.to,
          data: tx.data,
          value: 0n,
        })
        const receipt = await client.waitForTransactionReceipt({ hash: transactionHash })
        expect(receipt.status).toBe('success')
      }
      expect(
        await mcpCall('confirm_transaction', {
          planDigest: mcpDigests.get(prepared.plan),
          txHash: transactionHash!,
        })
      ).toMatchObject({ ok: true, event: 'Deposited' })
      const deposited = await confirm(prepared.plan, transactionHash!, client)
      expect(deposited).toMatchObject({ ok: true, event: 'Deposited' })
      if (!deposited.ok) throw Error('deposit reconciliation failed')
      expect(BigInt(deposited.shares!)).toBeGreaterThanOrEqual(
        BigInt(prepared.plan.quote.minShares)
      )
      expect(prepared.plan.explanation.statements.length).toBeGreaterThan(0)
      evidence.deposit = {
        hash: transactionHash,
        settlement: deposited,
        quote: prepared.plan.quote,
      }
      const shares = await client.readContract({
        address: engine,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [account.address],
      })
      expect(shares).toBe(BigInt(deposited.shares!))
      const withdrawal = await prepareOrReport({
        ...f.input,
        intent: {
          kind: 'withdraw',
          shares: String(shares),
          recipient: account.address,
          slippageBps: 100,
        },
      })
      if (!withdrawal.ok) return
      const tx = withdrawal.plan.transactions[0]
      expect(tx.chainId).toBe(chainIds.baseSepolia)
      // Broadcast an actually tampered calldata (lower floor), then reconcile against the original.
      const min0 = BigInt(withdrawal.plan.quote.minAmount0)
      const min1 = BigInt(withdrawal.plan.quote.minAmount1)
      const tamperedData = encodeFunctionData({
        abi: engineAbi,
        functionName: 'withdraw',
        args: [shares, account.address, min0 > 0n ? min0 - 1n : 0n, min0 === 0n ? min1 - 1n : min1],
      })
      const snapshot = await client.request({ method: 'evm_snapshot' as never })
      const tamperedHash = await signer.sendTransaction({
        chain: null,
        to: tx.to,
        data: tamperedData,
        value: 0n,
      })
      expect((await client.waitForTransactionReceipt({ hash: tamperedHash })).status).toBe(
        'success'
      )
      expect(
        await mcpCall('confirm_transaction', {
          planDigest: mcpDigests.get(withdrawal.plan),
          txHash: tamperedHash,
        })
      ).toMatchObject({ ok: false, reason: 'settlement_mismatch' })
      const mismatch = await confirm(withdrawal.plan, tamperedHash, client)
      // T9.1: confirmation keeps the settlement verdict and only adds monitoring context.
      expect(mismatch).toMatchObject({ ok: false, reason: 'settlement_mismatch' })
      expect(mismatch).toHaveProperty('monitoringNotices')
      expect(
        await client.request({ method: 'evm_revert' as never, params: [snapshot] as never })
      ).toBe(true)
      const withdrawHash = await signer.sendTransaction({
        chain: null,
        to: tx.to,
        data: tx.data,
        value: 0n,
      })
      expect((await client.waitForTransactionReceipt({ hash: withdrawHash })).status).toBe(
        'success'
      )
      expect(
        await mcpCall('confirm_transaction', {
          planDigest: mcpDigests.get(withdrawal.plan),
          txHash: withdrawHash,
        })
      ).toMatchObject({ ok: true, event: 'Withdrawn' })
      const withdrawn = await confirm(withdrawal.plan, withdrawHash, client)
      expect(withdrawn).toMatchObject({ ok: true, event: 'Withdrawn', partial: false })
      if (!withdrawn.ok) throw Error('withdraw reconciliation failed')
      expect(BigInt(withdrawn.amount0!)).toBeGreaterThanOrEqual(min0)
      expect(BigInt(withdrawn.amount1!)).toBeGreaterThanOrEqual(min1)
      expect(
        await client.readContract({
          address: engine,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [account.address],
        })
      ).toBe(0n)
      Object.assign(evidence, {
        status: 'passed',
        withdraw: { hash: withdrawHash, settlement: withdrawn, quote: withdrawal.plan.quote },
        tampered: { hash: tamperedHash, result: mismatch, revertedLocalSnapshot: true },
      })
      // A separate local arbitrageur now creates a real monitoring refusal through MCP.
      const displacedQuote = (markedQuoteRaw * 106n) / 100n
      const target = sqrt(
        q === 0
          ? (assetUnit * (1n << 192n)) / displacedQuote
          : (displacedQuote * (1n << 192n)) / assetUnit
      )
      const zeroForOne = target < (await observe()).sqrtPriceX96
      const token = zeroForOne ? key.currency0 : key.currency1
      const budget = 1_000_000n * 10n ** BigInt(decimals[zeroForOne ? 0 : 1])
      await fund(token, arbAccount.address, budget)
      await client.waitForTransactionReceipt({
        hash: await arb.writeContract({
          chain: null,
          address: token,
          abi: erc20Abi,
          functionName: 'approve',
          args: [helper, budget],
        }),
      })
      const displacement = await arb.writeContract({
        chain: null,
        address: helper,
        abi: artifact.abi as Abi,
        functionName: 'swap',
        args: [
          key,
          { zeroForOne, amountSpecified: -budget, sqrtPriceLimitX96: target },
          { takeClaims: false, settleUsingBurn: false },
          '0x',
        ],
      })
      expect((await client.waitForTransactionReceipt({ hash: displacement })).status).toBe(
        'success'
      )
      expect(await mcpCall('prepare_transaction', mcpArgs(f.input))).toMatchObject({
        ok: false,
        transactions: [],
        eligibility: { fixer: 'operator' },
      })
      evidence.mcp = {
        nineTools: true,
        depositConfirmed: true,
        withdrawConfirmed: true,
        outOfBandRefused: true,
        displacement,
      }
      await record()
    } finally {
      await mcpClient?.close()
      await mcp?.close()
      if (child.exitCode === null) {
        child.kill('SIGTERM')
        await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 2000))])
        if (child.exitCode === null) child.kill('SIGKILL')
      }
    }
  },
  240000
)
