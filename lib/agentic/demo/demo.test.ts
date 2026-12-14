import { sourceDescribe as describe, sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect, vi } from 'vitest'
import { assertLocalForkRpc, chainIds, localForkChain, journeyChainEnabled } from '../chains'
import { marketAdmissions } from '../admissions'
import { demoAdmissions } from './evm'
import { replayDossier, launch } from './dossier'
import { facts } from '../../../evals/agentic/launch/fixtures'
import { eligibility } from '../journey/eligibility'
import { fixture } from '../../../evals/agentic/journey/fixtures'

it.each([
  'https://mainnet.base.org',
  'http://127.0.0.1.evil.test',
  'http://localhost:8545',
  'http://user:pass@127.0.0.1:8545',
  'file:///tmp/rpc',
  'http://0.0.0.0:8545',
  'http://127.0.0.1:8545/?forward=remote',
  'http://127.0.0.1:8545/proxy',
])('refuses nonlocal or ambiguous fork endpoint %s', (rpc) => {
  expect(() => localForkChain(rpc)).toThrow()
})
it('allows only a loopback local fork and testnets; both mainnets remain refused', async () => {
  expect(assertLocalForkRpc('http://127.0.0.1:1234')).toBe('http://127.0.0.1:1234/')
  expect(localForkChain('http://127.0.0.1:1234')).toMatchObject({
    chainId: chainIds.localFork,
    kind: 'local-fork',
    marketTrust: null,
  })
  expect(journeyChainEnabled(chainIds.localFork)).toBe(true)
  for (const chainId of [chainIds.base, chainIds.robinhood]) {
    expect(journeyChainEnabled(chainId)).toBe(false)
    expect(await eligibility({ ...fixture().input, chainId })).toMatchObject({
      ok: false,
      reason: 'mainnet_not_enabled',
    })
  }
  // A local request advances beyond the chain gate and retains the real publication gate.
  const f = fixture().input
  expect(
    await eligibility({
      ...f,
      chainId: chainIds.localFork,
      asset: { ...f.asset, status: 'draft' },
    }),
  ).toMatchObject({ reason: 'asset_not_published' })
  vi.stubEnv('AGENTIC_LOCAL_FORK_RPC_URL', 'https://mainnet.base.org')
  try {
    expect(() => journeyChainEnabled(chainIds.localFork)).toThrow('local_fork_rpc_required')
  } finally {
    vi.unstubAllEnvs()
  }
})
it('keeps admissions isolated from the shared set', () => {
  const before = structuredClone(marketAdmissions)
  const local = demoAdmissions(`0x${'a'.repeat(40)}`)
  expect(local[chainIds.localFork]).toHaveLength(1)
  expect(marketAdmissions).toEqual(before)
  expect(marketAdmissions[chainIds.localFork]).toBeUndefined()
})
describe('recorded PAXG replay', () => {
  it('reruns verification and decisions, preserves stale rejection and validates fixture launch policy', async () => {
    const now = 1796914792
    const d = await replayDossier(now)
    expect(d.evidence.coverage).toEqual({ total: 7, shown: 6, confirmedAbsent: 1 })
    expect(d.evidence.staleDecisions).toHaveLength(1)
    expect(d.evidence.shown.every((f) => f.citations.length > 0)).toBe(true)
    expect(d.localAsset.token.chainId).toBe(chainIds.localFork)
    const result = await launch(d.asset, { ...facts, timestamp: now }, now)
    expect(result.validation.ok).toBe(true)
    expect(result.package.mark.maxAge).toBe(90000)
    expect(result.weekendRule).toContain('xau_market_hours_unsupported')
    expect(result.reviewerApproval.kind).toBe('test data')
  }, 30000)
})
