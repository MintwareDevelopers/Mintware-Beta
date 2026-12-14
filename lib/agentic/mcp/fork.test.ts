import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { runDemo } from '../demo/run'
import { ForkUnavailable } from '../demo/runtime'
import { chainIds, assertLocalForkRpc } from '../chains'
import { loadBundle } from './bundle'
import type { JourneyPlan } from '../journey/prepare'

it.skipIf(!process.env.BASE_RPC_URL)('T10 fork: real stdio MCP deposit, confirmation and out-of-band refusal', async context => {
  try {
    await runDemo(process.env.BASE_RPC_URL!, `tmp/agentic-demo/mcp-e2e-${Date.now()}`, async ({ evm, bundleDir, monitor }) => {
      assertLocalForkRpc(evm.chain.rpcUrl)
      const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'scripts/agentic-mcp.ts', '--data', bundleDir], stderr: 'pipe' })
      const client = new Client({ name: 'local-human-wallet-test', version: '1' })
      const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })).structuredContent as Record<string, unknown>
      try {
        await client.connect(transport)
        const bundle = await loadBundle(bundleDir)
        const asset = bundle.assets[0].asset
        expect(await call('list_assets', {})).toMatchObject({ assets: [{ symbol: 'PAXG' }] })
        expect(await call('get_asset_facts', { assetId: asset.assetId })).toHaveProperty('statements')
        const quote = evm.chain.launch!.quote
        await evm.fund(quote, evm.investor.account.address, 100_000000n)
        const args = { assetId: asset.assetId, chainId: chainIds.localFork, engine: evm.engine, wallet: evm.investor.account.address,
          intent: { kind: 'deposit', amount0: quote === evm.key.currency0 ? '100000000' : '0', amount1: quote === evm.key.currency1 ? '100000000' : '0', slippageBps: 100 } }
        expect(await call('check_eligibility', args)).toMatchObject({ ok: true })
        const prepared = await call('prepare_transaction', args)
        expect(prepared.ok).toBe(true)
        const plan = prepared.plan as JourneyPlan
        let hash: `0x${string}` | undefined
        // Only this test wallet sends, using the transport created by the local-only demo harness.
        for (const tx of plan.transactions) {
          expect(tx.chainId).toBe(chainIds.localFork)
          hash = await evm.investor.sendTransaction({ chain: null, to: tx.to, data: tx.data, value: 0n })
          await evm.receipt(hash)
        }
        expect(await call('confirm_transaction', { planDigest: prepared.digest, txHash: hash })).toMatchObject({ ok: true, event: 'Deposited' })
        await evm.move(evm.quoteRaw * 106n / 100n)
        await monitor()
        expect(await call('prepare_transaction', args)).toMatchObject({ ok: false, transactions: [], eligibility: { fixer: 'operator' } })
        expect(await call('get_monitoring_status', { assetId: asset.assetId })).toMatchObject({ findings: expect.arrayContaining([expect.objectContaining({ reason: 'out_of_band' })]) })
      } finally { await client.close(); await transport.close() }
    })
  } catch (error) {
    if (error instanceof Error && error.message.includes('could not create shared memory segment: Operation not permitted')) {
      context.skip('not run in sandbox: real Postgres shared memory denied')
      return
    }
    if (!(error instanceof ForkUnavailable)) throw error
    console.warn(error.message)
    context.skip('not run in sandbox: local Anvil fork unavailable')
  }
}, 600000)
