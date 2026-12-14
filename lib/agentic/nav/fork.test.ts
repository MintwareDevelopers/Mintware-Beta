import { expect, it } from 'vitest'
import { createWalletClient, toHex } from 'viem'
import { startFork, ForkUnavailable } from '../demo/runtime'
import { readSnapshot } from '../appraisal/state'
import { ENGINE, policy } from '../appraisal/policy'
import { priceWad } from '../appraisal/report'
import { prepareNav } from './service'
import { fixturePolicy } from '@/evals/agentic/nav/fixtures'
import { navFixture } from '@/evals/agentic/nav/fixtures'
import { OpsStore } from '../ops/store'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)('local fork: approved NAV prepares exact hook update for a human; fixture backing is explicit', async context => {
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  const root = await mkdtemp(join(tmpdir(), 'nav-fork-'))
  try {
    try { fork = await startFork('https://base-sepolia-rpc.publicnode.com', 70826494) }
    catch (error) {
      if (!(error instanceof ForkUnavailable)) throw error
      console.warn(`not run in sandbox: ${error.message}`)
      context.skip('not run in sandbox'); return
    }
    expect(new URL(fork.url).hostname).toBe('127.0.0.1')
    expect(await fork.client.getChainId()).toBe(31337)
    expect(String(await fork.client.request({ method: 'web3_clientVersion' }))).toMatch(/anvil/i)
    process.env.MARKET_ENGINE_QUOTE_ASSET_84532 = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
    process.env.MARKET_ENGINE_OWNER_84532 = policy.expectedKeeper
    process.env.MARKET_OWNED_ENGINE_CODEHASHES_84532 = '0x91180765cf267a529f4027840f73239683b8767d1191fd488fb507847079f86b'
    const s = await readSnapshot(84532, ENGINE, { fork: fork.url })
    const value = priceWad(s.appraisalTick, s.assetDecimals, s.quoteDecimals, s.quoteIsCurrency0) / 10n ** BigInt(18 - s.quoteDecimals)
    const f = await navFixture({ asOf: s.timestamp, navPerUnit: String(value), totalNav: String(value * 10n) })
    f.submission.approval.approvedAt = s.timestamp
    const backing = { ...f.backing, block: s.block, blockHash: s.blockHash }
    const result = await prepareNav(f.submission, s, fixturePolicy, fork.client, new OpsStore(root), backing)
    expect(result.status, JSON.stringify(result)).toBe('accepted')
    if (result.status !== 'accepted') return
    await fork.client.request({ method: 'anvil_setBalance' as never, params: [s.keeper, toHex(10n ** 20n)] as never })
    await fork.client.request({ method: 'anvil_impersonateAccount' as never, params: [s.keeper] as never })
    // Test-only human keeper stand-in; this is the only sending path in this ticket.
    const wallet = createWalletClient({ account: s.keeper, transport: fork.transport })
    const hash = await wallet.sendTransaction({ chain: null, to: result.prepared.to, data: result.prepared.data, value: 0n, gas: 1000000n })
    expect((await fork.client.waitForTransactionReceipt({ hash })).status).toBe('success')
    expect((await readSnapshot(84532, ENGINE, { fork: fork.url })).appraisalTick).toBe(result.tick)
  } finally { await fork?.close(); await rm(root, { recursive: true, force: true }) }
}, 180000)
