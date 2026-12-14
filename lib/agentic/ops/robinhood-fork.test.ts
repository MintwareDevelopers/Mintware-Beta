import { writeEvidence } from '../evidence'
import { it, expect } from 'vitest'
import { createPublicClient, http, toHex, type Hex } from 'viem'
import { startFork, ForkUnavailable } from '../demo/runtime'
import { agenticChains, assertLocalForkRpc } from '../chains'
import { readSnapshot } from './state'
import { decide } from './decide'
import { calldata } from './execute'
import { policyFor } from './policy'
import { json } from './store'
import evidence from '../../../evals/agentic/ops/robinhood-trace.json'

it.skipIf(!process.env.ROBINHOOD_TESTNET_RPC_URL)(
  'traces and executes the fresh depth-sized Robinhood deployment on local anvil',
  async (context) => {
    let fork: Awaited<ReturnType<typeof startFork>> | undefined
    try {
      // The old revert remains recorded; public RPCs may prune its historical state.
      // Pin this proof to a fresh upstream head, then perform all execution locally.
      const upstream = createPublicClient({ transport: http(process.env.ROBINHOOD_TESTNET_RPC_URL!, { retryCount: 0 }) })
      const block = Number(await upstream.getBlockNumber())
      try {
        fork = await startFork(process.env.ROBINHOOD_TESTNET_RPC_URL!, block)
      } catch (error) {
        if (!(error instanceof ForkUnavailable)) throw error
        console.warn(`not run in sandbox: ${error.message}`)
        context.skip('not run in sandbox')
        return
      }
      // Every mutating RPC below uses our own local transport, never the upstream RPC.
      const url = assertLocalForkRpc(fork.url)
      expect(new URL(url).hostname).toBe('127.0.0.1')
      const client = createPublicClient({
        transport: http(url, { timeout: 120000, retryCount: 0, fetchOptions: { redirect: 'error' } }),
        cacheTime: 0,
      })
      expect(await client.getChainId()).toBe(31337)
      expect(String(await client.request({ method: 'web3_clientVersion' })).toLowerCase()).toContain('anvil')
      const request = (method: string, params: unknown[]) =>
        client.request({ method: method as never, params: params as never })
      // Arbitrum headers omit EIP-4844 fields; a local child block supplies the execution header.
      await request('evm_mine', [])
      const engine = agenticChains[46630].marketTrust!.engine
      const fresh = await readSnapshot(46630, engine, { fork: url })
      const policy = policyFor(46630, engine)!
      const decision = decide(fresh, policy)[0]
      expect(decision).toMatchObject({ action: 'deployLiquidity', mode: 'prepare' })
      const fitting = BigInt(String(decision.evidence.fittingQuote))
      const shortfall = BigInt(String(decision.evidence.depthShortfallQuote))
      expect(fitting).toBeGreaterThanOrEqual(BigInt(policy.minimumDeployQuote))
      expect(shortfall).toBeGreaterThan(0n)
      expect(fitting + shortfall).toBe(BigInt(String(decision.evidence.proposedQuote)))
      const call = { from: fresh.owner, to: engine, data: calldata(decision), gas: '0x989680' }
      const trace = await request('debug_traceCall', [call, toHex(BigInt(fresh.block)), { tracer: 'callTracer' }]) as unknown as { error?: string; output?: Hex }
      expect(trace.error).toBeUndefined()
      expect(trace.output).toBeDefined()
      await request('anvil_setBalance', [fresh.owner, toHex(10n ** 20n)])
      await request('anvil_impersonateAccount', [fresh.owner])
      const hash = await request('eth_sendTransaction', [call]) as Hex
      const receipt = await client.waitForTransactionReceipt({ hash })
      expect(receipt.status).toBe('success')
      const after = await readSnapshot(46630, engine, { fork: url })
      expect(BigInt(after.liquidity)).toBeGreaterThan(BigInt(fresh.liquidity))
      // Compare squared sqrt prices with integer cross multiplication (no rounded bps).
      // This legacy engine has no active keeper: use its configured keeper-policy bound.
      const slippageBps = Math.min(policy.swapSlippageBps, fresh.keeper?.slippageBps ?? policy.swapSlippageBps)
      const beforePrice = BigInt(fresh.sqrtPriceX96) ** 2n
      const afterPrice = BigInt(after.sqrtPriceX96) ** 2n
      const priceDelta = afterPrice > beforePrice ? afterPrice - beforePrice : beforePrice - afterPrice
      expect(priceDelta * 10000n).toBeLessThanOrEqual(beforePrice * BigInt(slippageBps))
      const limit = BigInt(String(decision.params[5]))
      expect(decision.params[2] ? BigInt(after.sqrtPriceX96) >= limit : BigInt(after.sqrtPriceX96) <= limit).toBe(true)
      await writeEvidence('evals/agentic/ops/robinhood-trace.json', json({
        historicalFullSizeRevert: evidence.historicalFullSizeRevert,
        sizedDeployment: { status: 'passed', block, fresh, decision, trace, receipt, after,
          priceBound: { slippageBps, beforeSquared: String(beforePrice), afterSquared: String(afterPrice), delta: String(priceDelta) } },
      }) + '\n')
      console.info('ROBINHOOD SIZED DEPLOYMENT', json({ block, fittingQuote: String(fitting), depthShortfallQuote: String(shortfall), status: receipt.status, liquidityBefore: fresh.liquidity, liquidityAfter: after.liquidity }))
    } finally {
      await fork?.close()
    }
  },
  240000,
)
