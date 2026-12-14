import { afterEach, it, expect, vi } from 'vitest'
import { keccak256, type PublicClient } from 'viem'
import { chainIds, agenticChains } from '../chains'
import { sha256 } from '../sources'
import { fixture } from '../../../evals/agentic/journey/fixtures'
import { readMonitor, type MonitorContext } from './read'
const mocks = vi.hoisted(() => ({ markets: vi.fn() }))
vi.mock('../markets', () => ({ readAdmittedMarketsWithReport: mocks.markets }))
afterEach(() => vi.resetAllMocks())
const empty = (): MonitorContext => ({ assets: [], plans: [], findings: [], previous: {} })
function client(chainId = chainIds.base as number) {
  const readContract = vi.fn(async () => [1n, 100n, 1n, 100000n, 1n])
  return { getChainId: vi.fn(async () => chainId), getBlockNumber: vi.fn(async () => 42n), getBlock: vi.fn(async () => ({ number: 42n, timestamp: 100001n })), readContract, getCode: vi.fn(async () => '0x12'), getStorageAt: vi.fn() }
}
it.each([chainIds.base, chainIds.robinhood])('one pinned block per chain %s, no unsolicited reads', async chainId => {
  const rpc = client(chainId), run = await readMonitor(chainId, empty(), {}, rpc as unknown as PublicClient)
  expect(run.errors).toEqual([])
  expect(run.checked).toHaveLength(Object.keys(agenticChains[chainId].feeds ?? {}).length)
  for (const [args] of rpc.readContract.mock.calls as unknown as [Record<string, unknown>][]) expect(args.blockNumber).toBe(42n)
  expect(rpc.getBlockNumber).toHaveBeenCalledTimes(1)
})
it('wrong chain is refused and feed failures do not enter checked keys', async () => {
  const rpc = client(); rpc.getChainId.mockResolvedValueOnce(chainIds.robinhood)
  await expect(readMonitor(chainIds.base, empty(), {}, rpc as unknown as PublicClient)).rejects.toThrow('rpc_chain_mismatch')
  rpc.readContract.mockRejectedValueOnce(Error('offline'))
  const run = await readMonitor(chainIds.base, empty(), {}, rpc as unknown as PublicClient)
  expect(run.errors).toHaveLength(1); expect(run.checked).toHaveLength(2)
})
it('token identity requires source/hash binding, reports changed decimals and supplied document hashes', async () => {
  const rpc = client(chainIds.robinhood), { input: { asset } } = fixture()
  asset.token.chainId = chainIds.robinhood
  const text = JSON.stringify({ chainId: chainIds.robinhood, address: asset.token.address, decimals: 6, totalSupply: '1000', codeHash: keccak256('0x12'), probes: { owner: null } })
  const source = { sourceId: 'onchain-test', contentHash: sha256(text), url: 'https://example.test', fetchedAt: asset.evidence[0].observedAt, sections: [{ page: 1, text }] }
  asset.evidence.push({ ...asset.evidence[0], evidenceId: 'chain', sourceId: source.sourceId, contentHash: source.contentHash, locator: source.url })
  rpc.readContract.mockImplementation(async (...args: unknown[]) => { const f = (args[0] as { functionName: string }).functionName; return (f === 'decimals' ? 7 : 1000n) as never })
  const config = { identities: { [asset.assetId]: source }, documents: { [asset.assetId]: [{ ...source, sourceId: 's', contentHash: sha256('changed') }] } }
  const run = await readMonitor(chainIds.robinhood, { ...empty(), assets: [asset] }, config, rpc as unknown as PublicClient)
  expect(run.errors).toEqual([])
  expect(run.findings.map(f => f.reason)).toEqual(['identity_changed', 'documents_changed'])
  expect(run.findings[0].values.changes).toEqual(['decimals'])
  rpc.getCode.mockResolvedValueOnce('0x34'); rpc.readContract.mockRejectedValueOnce(Error('metadata broken after upgrade'))
  const upgraded = await readMonitor(chainIds.robinhood, { ...empty(), assets: [asset] }, config, rpc as unknown as PublicClient)
  expect(upgraded.findings.find(f => f.kind === 'token_identity')?.values.changes).toEqual(['codeHash'])
  config.identities[asset.assetId].contentHash = sha256('tampered')
  expect((await readMonitor(chainIds.robinhood, { ...empty(), assets: [asset] }, config, rpc as unknown as PublicClient)).errors[0].reason).toBe('identity_baseline_missing')
})
it('RPC failure on market state cannot become a clean result; baseline absence is reported', async () => {
  const rpc = client(chainIds.robinhoodTestnet); mocks.markets.mockRejectedValue(Error('market_rpc_unavailable'))
  const result = await readMonitor(chainIds.robinhoodTestnet, empty(), {}, rpc as unknown as PublicClient)
  expect(result.checked).toEqual([]); expect(result.errors).toHaveLength(2)
})
it.each([chainIds.baseSepolia, chainIds.robinhoodTestnet])('market pool arithmetic and identity are pinned on %s', async chainId => {
  const chain = agenticChains[chainId], baseline = chain.monitorMarket!, original = baseline.codeHash
  baseline.codeHash = keccak256('0x12')
  try {
    const rpc = client(chainId), { input: { asset } } = fixture(chainId)
    const key = [baseline.tokens[0], baseline.tokens[1], chainId === chainIds.baseSepolia ? 2500 : 3000, chainId === chainIds.baseSepolia ? 50 : 60, '0x0000000000000000000000000000000000000000']
    const values: Record<string, unknown> = { poolKey: key, poolManager: baseline.manager, quoteAsset: key[0], readPricesForExit: [10n ** 18n, 2000n * 10n ** 18n], extsload: '0x' + (1n << 96n).toString(16), decimals: 6 }
    rpc.readContract.mockImplementation(async (...args: unknown[]) => values[(args[0] as { functionName: string }).functionName] as never)
    mocks.markets.mockResolvedValue({ markets: [{ paused: false }], rejected: [] })
    const run = await readMonitor(chainId, { ...empty(), assets: [asset] }, {}, rpc as unknown as PublicClient)
    expect(run.findings.find(f => f.kind === 'pool_band')).toMatchObject({ reason: 'out_of_band', subject: { assets: [asset.assetId] } })
    const pool = run.snapshots.find(s => s.kind === 'pool_band')!
    expect(pool.values).toMatchObject({ spot: '1000000', mark: '2000000000', bandBps: 500 })
    for (const [args] of rpc.readContract.mock.calls as unknown as [Record<string, unknown>][]) expect(args.blockNumber).toBe(42n)
    values.poolManager = '0x1111111111111111111111111111111111111111'
    const changed = await readMonitor(chainId, empty(), {}, rpc as unknown as PublicClient)
    expect(changed.findings.find(f => f.kind === 'market_state')?.values.changes).toContain('pool_binding_changed')
    expect(changed.checked.some(k => k.includes('pool_band'))).toBe(false)
  } finally { baseline.codeHash = original }
})
it('owned watch set includes issuer wallets and open plans, and compares previous allowed state', async () => {
  const { marketAdmissions } = await import('../admissions')
  const chainId = chainIds.baseSepolia, admission = marketAdmissions[chainId][0], original = admission.kind
  admission.kind = 'owned_pool'
  try {
    const rpc = client(chainId), { input } = fixture(), wallet = input.wallet, issuerWatch = `0x${'b'.repeat(40)}`
    mocks.markets.mockResolvedValue({ markets: [], rejected: [{ chainId, engine: admission.engine, reason: 'owned_mark_unavailable' }] })
    const values: Record<string, unknown> = { appraisalHook: input.engine, latestMark: [1n, 99000n], config: [1, 2, 3, 4, 1000, 6, 7, 8, 100], permissionsAdapter: input.engine, isAllowed: false }
    rpc.readContract.mockImplementation(async (...args: unknown[]) => values[(args[0] as { functionName: string }).functionName] as never)
    const context = { ...empty(), plans: [{ wallet, digest: 'digest', assetId: input.asset.assetId, market: input.engine }] }
    const run = await readMonitor(chainId, context, { watches: { [input.engine.toLowerCase()]: [issuerWatch] } }, rpc as unknown as PublicClient)
    expect(run.snapshots.filter(s => s.kind === 'permissions')).toHaveLength(2)
    expect(run.findings.find(f => f.kind === 'permissions')).toMatchObject({ severity: 'critical', subject: { wallet }, values: { plans: ['digest'] } })
    expect(run.findings.find(f => f.kind === 'appraisal')?.reason).toBe('appraisal_expired')
  } finally { admission.kind = original }
})
it('reviewed issuer supply range suppresses only the expected supply info', async () => {
  const rpc = client(chainIds.robinhood), { input: { asset } } = fixture()
  asset.token.chainId = chainIds.robinhood
  const source = (id: string, data: unknown) => { const text = JSON.stringify(data); return { sourceId: id, contentHash: sha256(text), url: 'https://example.test', fetchedAt: asset.evidence[0].observedAt, sections: [{ page: 1, text }] } }
  const identity = source('identity', { chainId: chainIds.robinhood, address: asset.token.address, decimals: 6, totalSupply: '900', codeHash: keccak256('0x12'), probes: { owner: null } })
  const policy = source('supply', { kind: 'supply_range', minimumSupply: '800', maximumSupply: '1100' })
  asset.evidence.push(...[identity, policy].map(s => ({ ...asset.evidence[0], evidenceId: s.sourceId, sourceId: s.sourceId, contentHash: s.contentHash })))
  rpc.readContract.mockImplementation(async (...args: unknown[]) => ((args[0] as { functionName: string }).functionName === 'decimals' ? 6 : 1000n) as never)
  const context = { ...empty(), assets: [asset] }, config = { identities: { [asset.assetId]: identity } }
  expect((await readMonitor(chainIds.robinhood, context, config, rpc as unknown as PublicClient)).findings[0].severity).toBe('info')
  expect((await readMonitor(chainIds.robinhood, context, { ...config, supplyPolicies: { [asset.assetId]: policy } }, rpc as unknown as PublicClient)).findings).toEqual([])
})
