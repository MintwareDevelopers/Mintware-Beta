import { errorClass } from '../supervisor/errors'
import { currentExecution, deadlineClient } from '../supervisor/budget'
import { readWrapperState, wrapperChanges, type WrapperWatch } from './wrapper'
import { readLiquidFeeState, liquidHookAbi } from './liquid'
import { createPublicClient, http, parseAbi, erc20Abi, keccak256, encodeAbiParameters, type Address, type PublicClient } from 'viem'
import { agenticChains } from '../chains'
import { marketAdmissions } from '../admissions'
import { readAdmittedMarketsWithReport } from '../markets'
import { RWA_HOOK_ABI } from '@/lib/web3/artifacts/marketEngine'
import { engineAbi } from '../journey/client'
import type { AssetVersion } from '../domain'
import { type Source, sha256 } from '../sources'
import { check, checkKey, type Snapshot, type StoredFinding } from './checks'

const abi = parseAbi(['function poolManager() view returns (address)', 'function poolKey() view returns (address,address,uint24,int24,address)',
  'function activated() view returns (bool)', 'function quoteAsset() view returns (address)', 'function readPricesForExit() view returns (uint256,uint256)',
  'function extsload(bytes32) view returns (bytes32)', 'function owner() view returns (address)'])
export type MonitorContext = { assets: AssetVersion[]; plans: { wallet: string; digest: string; assetId: string; market?: string }[]; findings: StoredFinding[]; previous: { snapshots?: Snapshot[] } }
export type MonitorConfig = { wrappers?: WrapperWatch[]; liquidPools?: { engine: Address; hook: Address; fromBlock: string }[]; watches?: Record<string, string[]>; identities?: Record<string, Source>; documents?: Record<string, Source[]>; supplyPolicies?: Record<string, Source> }
export async function readMonitor(chainId: number, context: MonitorContext, config: MonitorConfig = {}, client?: PublicClient) {
  const chain = agenticChains[chainId]; if (!chain) throw Error('unsupported_chain')
  const rpc = client ?? deadlineClient(createPublicClient({ transport: http(process.env[chain.rpcEnvVar] || chain.rpcUrl, { retryCount: 0, timeout: 15000, fetchOptions: { signal: currentExecution()?.signal } }) }))
  if (await rpc.getChainId() !== chainId) throw Error('rpc_chain_mismatch')
  const blockNumber = await rpc.getBlockNumber(), block = await rpc.getBlock({ blockNumber })
  const observedAt = Number(block.timestamp), snapshots: Snapshot[] = [], errors: { check: string; reason: string }[] = []
  const observe = async (kind: Snapshot['kind'], subject: Snapshot['subject'], read: () => Promise<Snapshot['values']>) => {
    try { const s = { kind, subject, chainId, blockNumber: String(blockNumber), observedAt, values: await read() }; check(s); snapshots.push(s) }
    catch (e) { errors.push({ check: checkKey({ kind, subject, chainId }), reason: currentExecution() ? errorClass(e) : e instanceof Error ? e.message.split('\n')[0] : 'read_unavailable' }) }
  }
  for (const address of Object.keys(chain.feeds ?? {}) as Address[]) await observe('feed_freshness', { type: 'feed', id: address, assets: context.assets.filter(a => a.token.address === chain.launch?.asset && [chain.launch.paxgFeed, chain.launch.quoteFeed].includes(address)).map(a => a.assetId) }, async () => {
    const [round, answer,, updatedAt, answered] = await rpc.readContract({ address, abi: parseAbi(['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)']), functionName: 'latestRoundData', blockNumber })
    if (!round || answer <= 0n || answered < round) throw Error('invalid_feed_round')
    return { updatedAt: Number(updatedAt), policy: chain.feeds![address] }
  })
  for (const admission of marketAdmissions[chainId] ?? []) {
    const engine = admission.engine, subject = { type: 'market' as const, id: engine, market: engine, assets: context.assets.filter(a => chain.monitorMarket?.tokens.includes(a.token.address)).map(a => a.assetId) }
    await observe('market_state', subject, async () => {
      const result = await readAdmittedMarketsWithReport(chainId, { admissions: { [chainId]: [admission] }, client: { ...rpc, getBlockNumber: async () => blockNumber } })
      if (result.rejected.some(r => r.reason === 'engine_onchain_read_failed')) throw Error('market_read_unavailable')
      if (chain.monitorMarket && !result.rejected.length) {
        const key = await rpc.readContract({ address: engine, abi, functionName: 'poolKey', blockNumber })
        const poolId = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], key))
        const manager = await rpc.readContract({ address: engine, abi, functionName: 'poolManager', blockNumber })
        if (poolId !== chain.monitorMarket.poolId || manager.toLowerCase() !== chain.monitorMarket.manager) result.rejected.push({ chainId, engine, reason: 'pool_binding_changed' })
      }
      return { paused: result.markets.length ? result.markets.some(m => m.paused) : null, activated: result.markets.length ? true : result.rejected.some(r => r.reason === 'engine_inactive') ? false : null, changes: result.rejected.map(r => r.reason), trust: chain.marketTrust }
    })
    await observe('pool_band', subject, async () => {
      const baseline = chain.monitorMarket
      const code = await rpc.getCode({ address: engine, blockNumber })
      if (!baseline || !code || keccak256(code) !== baseline.codeHash) throw Error('band_evidence_unavailable')
      const common = { address: engine, abi, blockNumber }
      const [manager, key, quote, prices] = await Promise.all([
        rpc.readContract({ ...common, functionName: 'poolManager' }), rpc.readContract({ ...common, functionName: 'poolKey' }),
        rpc.readContract({ ...common, functionName: 'quoteAsset' }), rpc.readContract({ ...common, functionName: 'readPricesForExit', account: engine, stateOverride: [{ address: engine, balance: 10n ** 18n }] }),
      ])
      const poolId = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], key))
      if (poolId !== baseline.poolId || manager.toLowerCase() !== baseline.manager) throw Error('pool_binding_changed')
      const slot = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n]))
      const packed = await rpc.readContract({ address: manager, abi, functionName: 'extsload', args: [slot], blockNumber })
      const sqrt = BigInt(packed) & ((1n << 160n) - 1n), q = key[0].toLowerCase() === quote.toLowerCase() ? 0 : 1
      const decimals = await Promise.all([key[0], key[1]].map(address => rpc.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber })))
      if (!sqrt || decimals.some(d => d > 18)) throw Error('invalid_pool_price')
      const unit = 10n ** BigInt(decimals[1 - q])
      const numerator = q === 0 ? 1n << 96n : sqrt, denominator = q === 0 ? sqrt : 1n << 96n
      const spot = (unit * numerator / denominator) * numerator / denominator // engine's two-stage floor
      return { spot: String(spot), mark: String(prices[1 - q] * 10n ** BigInt(decimals[q]) / 10n ** 18n), bandBps: baseline.bandBps, poolId, manager, sqrtPriceX96: String(sqrt) }
    })
    if (admission.kind !== 'owned_pool') continue
    const hook = await rpc.readContract({ address: engine, abi: parseAbi(['function appraisalHook() view returns (address)']), functionName: 'appraisalHook', blockNumber })
    await observe('appraisal', subject, async () => {
      const [mark, c] = await Promise.all([rpc.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'latestMark', blockNumber }), rpc.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'config', blockNumber })])
      return { appraisedAt: Number(mark[1]), maxAge: c[4], grace: c[8] }
    })
    const plans = context.plans.filter(p => p.market?.toLowerCase() === engine.toLowerCase())
    for (const wallet of new Set([...(config.watches?.[engine.toLowerCase()] ?? []), ...plans.map(p => p.wallet)])) {
      const who = { type: 'wallet' as const, id: wallet, wallet, market: engine }
      await observe('permissions', who, async () => {
        const adapter = await rpc.readContract({ address: engine, abi: engineAbi, functionName: 'permissionsAdapter', blockNumber })
        const previous = context.previous.snapshots?.find(s => checkKey(s) === checkKey({ kind: 'permissions', chainId, subject: who }))
        return { allowed: await rpc.readContract({ address: adapter, abi: engineAbi, functionName: 'isAllowed', args: [wallet as Address, '0x0002'], blockNumber }), previous: previous?.values.allowed ?? null,
          removalOpen: context.findings.some(f => f.dedupeKey === checkKey({ kind: 'permissions', chainId, subject: who }) && f.status !== 'resolved'), plans: plans.filter(p => p.wallet.toLowerCase() === wallet.toLowerCase()).map(p => p.digest) }
      })
    }
  }
  for (const watch of config.wrappers ?? []) {
    await observe('market_state', {type:'asset', id:watch.wrapper, assetId:watch.assetId}, async () => {
      const wrapper = await readWrapperState(rpc, watch, blockNumber)
      return {paused:wrapper.paused, activated:true, changes:wrapperChanges(wrapper), wrapper}
    })
  }
  for (const binding of config.liquidPools ?? []) {
    const subject = { type: 'market' as const, id: binding.hook, market: binding.engine }
    await observe('market_state', subject, async () => {
      const key = await rpc.readContract({ address: binding.engine, abi, functionName: 'poolKey', blockNumber })
      const manager = await rpc.readContract({ address: binding.engine, abi, functionName: 'poolManager', blockNumber })
      const poolId = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], key))
      const [hookManager, hookPool] = await Promise.all([
        rpc.readContract({ address: binding.hook, abi: liquidHookAbi, functionName: 'poolManager', blockNumber }),
        rpc.readContract({ address: binding.hook, abi: liquidHookAbi, functionName: 'poolId', blockNumber }),
      ])
      if (key[4].toLowerCase() !== binding.hook.toLowerCase() || hookManager.toLowerCase() !== manager.toLowerCase() || hookPool !== poolId) throw Error('liquid_pool_binding_mismatch')
      const liquidFee = await readLiquidFeeState(rpc, binding.hook, blockNumber, BigInt(binding.fromBlock))
      const changes = [
        ...(!liquidFee.fresh ? ['liquid_mark_unavailable'] : []),
        ...(liquidFee.blocked.some(Boolean) ? ['liquid_swaps_blocked'] : []),
        ...(liquidFee.unavailableEvents ? ['liquid_mark_unavailable_events'] : []),
      ]
      const activated = await rpc.readContract({ address: binding.engine, abi, functionName: 'activated', blockNumber })
      return { paused: liquidFee.paused, activated, changes, liquidFee }
    })
  }
  for (const asset of context.assets.filter(a => a.token.chainId === chainId)) {
    const subject = { type: 'asset' as const, id: asset.assetId, assetId: asset.assetId }
    await observe('token_identity', subject, async () => {
      const source = config.identities?.[asset.assetId] ?? asset.typedFacts?.sources.find(s => s.sourceId.startsWith('onchain-'))
      if (!source || !asset.evidence.some(e => e.sourceId === source.sourceId && e.contentHash === source.contentHash && e.review) || sha256(source.sections[0].text) !== source.contentHash) throw Error('identity_baseline_missing')
      const prior = JSON.parse(source.sections[0].text)
      if (prior.chainId !== chainId || prior.address.toLowerCase() !== asset.token.address || !prior.codeHash) throw Error('identity_baseline_incomplete')
      const address = asset.token.address as Address
      const code = await rpc.getCode({ address, blockNumber })
      if (!code || code === '0x' || keccak256(code) !== prior.codeHash) return { changes: ['codeHash'], supplyChanged: false, documentedSupply: false, codeHash: code ? keccak256(code) : null, baseline: prior }
      const [decimals, supply, owner] = await Promise.all([rpc.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber }), rpc.readContract({ address, abi: erc20Abi, functionName: 'totalSupply', blockNumber }),
        prior.probes?.owner ? rpc.readContract({ address, abi, functionName: 'owner', blockNumber }) : Promise.resolve(null)])
      const changes = [decimals !== prior.decimals && 'decimals', (!code || keccak256(code) !== prior.codeHash) && 'codeHash', owner?.toLowerCase() !== prior.probes?.owner?.toLowerCase() && 'owner'].filter(Boolean)
      let admin: string | null = null
      if (prior.probes?.admin) {
        admin = await rpc.getStorageAt({ address, slot: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103', blockNumber }) ?? null
        if (admin === null) throw Error('admin_unavailable')
        if (admin !== prior.probes.admin) changes.push('admin')
      }
      let documentedSupply = false
      const policy = config.supplyPolicies?.[asset.assetId]
      if (policy && !changes.length) {
        if (!asset.evidence.some(e => e.sourceId === policy.sourceId && e.contentHash === policy.contentHash && e.review) || sha256(policy.sections[0].text) !== policy.contentHash) throw Error('supply_policy_unreviewed')
        const range = JSON.parse(policy.sections[0].text)
        if (range.kind !== 'supply_range' || !/^[0-9]+$/.test(range.minimumSupply) || !/^[0-9]+$/.test(range.maximumSupply) || BigInt(range.minimumSupply) > BigInt(range.maximumSupply)) throw Error('supply_policy_invalid')
        documentedSupply = supply >= BigInt(range.minimumSupply) && supply <= BigInt(range.maximumSupply)
      }
      return { changes, supplyChanged: String(supply) !== prior.totalSupply, documentedSupply, decimals, totalSupply: String(supply), codeHash: code ? keccak256(code) : null, owner, admin, baseline: prior }
    })
    const supplied = config.documents?.[asset.assetId]
    if (supplied) await observe('documents', subject, async () => {
      if (new Set(supplied.map(s => s.sourceId)).size !== supplied.length) throw Error('duplicate_source')
      const before = asset.typedFacts?.sources.filter(s => !s.sourceId.startsWith('onchain-')) ?? asset.evidence.filter(e => !e.sourceId.startsWith('onchain-') && e.sourceId !== 'dossier-coverage')
      const ids = new Set([...before, ...supplied].map(s => s.sourceId))
      return { changed: [...ids].filter(id => before.find(s => s.sourceId === id)?.contentHash !== supplied.find(s => s.sourceId === id)?.contentHash), version: asset.version, sources: supplied.map(s => ({ sourceId: s.sourceId, contentHash: s.contentHash })), reviewUrl: `/app/agentic/review/${encodeURIComponent(asset.assetId)}` }
    })
  }
  return { chainId, blockNumber: String(blockNumber), observedAt, snapshots, checked: snapshots.map(checkKey), findings: snapshots.flatMap(check), errors }
}
