import { expect, it } from 'vitest'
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

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)('local fork: pre-T6 NAV evidence cannot prepare an unsigned appraisal', async context => {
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
    const store = new OpsStore(root)
    const result = await prepareNav(f.submission, s, fixturePolicy, fork.client, store, backing)
    expect(result.status, JSON.stringify(result)).toBe('escalate')
    expect(await store.tasks()).toEqual([])
    expect((await readSnapshot(84532, ENGINE, { fork: fork.url })).appraisalTick).toBe(s.appraisalTick)

  } finally { await fork?.close(); await rm(root, { recursive: true, force: true }) }
}, 180000)
