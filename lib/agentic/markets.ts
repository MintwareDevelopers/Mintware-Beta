import { currentExecution, deadlineClient } from './supervisor/budget'
import { liquidHookAbi } from './monitor/liquid'
import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, createPublicClient, http, keccak256, isAddress, zeroAddress, parseAbi, type PublicClient, type Address } from 'viem'
import { readMarketEngineSnapshot, type EngineVerification } from '@/lib/gateway/marketEngine'
import { computePoolId, type ReadClient, type MarketPoolKey } from '@/lib/gateway/registry'
import { MARKET_ENGINE_ABI, RWA_HOOK_ABI, PERMISSIONS_ADAPTER_ABI, PERMISSIONS_FACTORY_ABI } from '@/lib/web3/artifacts/marketEngine'
import { agenticChains, type AgenticChain, type MarketTrust } from './chains'
import { marketAdmissions, type MarketAdmission } from './admissions'
import type { AdmittedMarket } from './capabilities'

/** Main's verifier requires process-global quote env and hard-codes the owned chain/quote.
 * Equivalent checks below take explicit trust data, preserving main unchanged. Future cleanup:
 * parameterize that verifier and readRwaUnit, then remove this local duplication. */
class MarketRpcError extends Error {
  constructor() { super('market_rpc_unavailable') }
}
function isContractReadFailure(error: unknown) {
  const cause = error instanceof BaseError ? error.walk(e => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError) : error
  return cause instanceof ContractFunctionRevertedError || cause instanceof ContractFunctionZeroDataError
}
async function verifyConfiguredEngine(opts: { client: ReadClient; address: Address; trust: MarketTrust; kind: MarketAdmission['kind']; liquidHook?: MarketAdmission['liquidHook'] }): Promise<EngineVerification> {
  const { client, address } = opts
  const expectedQuote = opts.trust.quoteAsset
  const expectedOwner = opts.trust.owner
  if (!expectedQuote || !isAddress(expectedQuote)) return { ok: false, error: 'engine_quote_unconfigured' }
  if (!client.getCode) return { ok: false, error: 'codehash_unavailable' }
  try {
    const code = await client.getCode({ address })
    if (!code || code === '0x') return { ok: false, error: 'engine_code_missing' }
    const codeHash = keccak256(code).toLowerCase()
    const allow = opts.trust.codeHashes
    const ownedAllow = opts.trust.ownedCodeHashes
    const owned = opts.kind === 'owned_pool'
    if (owned ? !ownedAllow.includes(codeHash) : !allow.includes(codeHash)) return { ok: false, error: 'engine_codehash_not_allowlisted' }
    const [owner, quote, token0, token1, activated, rawKey] = await Promise.all([
      client.readContract({ address, abi: MARKET_ENGINE_ABI, functionName: 'owner' }),
      client.readContract({ address, abi: MARKET_ENGINE_ABI, functionName: 'quoteAsset' }),
      client.readContract({ address, abi: MARKET_ENGINE_ABI, functionName: 'token0' }),
      client.readContract({ address, abi: MARKET_ENGINE_ABI, functionName: 'token1' }),
      client.readContract({ address, abi: MARKET_ENGINE_ABI, functionName: 'activated' }),
      client.readContract({ address, abi: MARKET_ENGINE_ABI, functionName: 'poolKey' }),
    ])
    const key = Array.isArray(rawKey)
      ? { currency0: rawKey[0], currency1: rawKey[1], fee: rawKey[2], tickSpacing: rawKey[3], hooks: rawKey[4] } as MarketPoolKey
      : rawKey as MarketPoolKey
    const normalized = { currency0: key.currency0.toLowerCase() as `0x${string}`, currency1: key.currency1.toLowerCase() as `0x${string}`, fee: Number(key.fee), tickSpacing: Number(key.tickSpacing), hooks: key.hooks.toLowerCase() as `0x${string}` }
    if (!activated) return { ok: false, error: 'engine_inactive' }
    if (!expectedOwner) return { ok: false, error: 'engine_owner_unconfigured' }
    if (String(owner).toLowerCase() !== expectedOwner.toLowerCase()) return { ok: false, error: 'engine_owner_mismatch' }
    if (owned) {
      // An explicitly approved concrete owned wrapper is the trust root; never infer ownership from a hook.
      if (String(quote).toLowerCase() !== expectedQuote.toLowerCase()) return { ok: false, error: 'owned_engine_quote_mismatch' }
      const read = (target: `0x${string}`, abi: typeof MARKET_ENGINE_ABI | typeof RWA_HOOK_ABI | typeof PERMISSIONS_ADAPTER_ABI | typeof PERMISSIONS_FACTORY_ABI, functionName: string, args?: unknown[]) => client.readContract({ address: target, abi, functionName, ...(args ? { args } : {}) })
      const [hook, adapter, mark, manager] = await Promise.all(['appraisalHook','permissionsAdapter','nonQuoteMark','poolManager'].map((name) => read(address, MARKET_ENGINE_ABI, name)))
      const h = String(hook).toLowerCase() as `0x${string}`
      const a = String(adapter).toLowerCase() as `0x${string}`
      if (h === zeroAddress || h !== normalized.hooks || h !== String(mark).toLowerCase() || normalized.fee !== 0x800000) return { ok: false, error: 'owned_engine_hook_mismatch' }
      for (const target of [h, a]) {
        const code = await client.getCode!({ address: target })
        if (!code || code === '0x') return { ok: false, error: 'owned_hook_or_adapter_missing' }
      }
      const [factory, hookAdapter, boundEngine, hookAsset, hookQuote, hookManager, pinnedPool, underlying, adapterManager] = await Promise.all([
        ...['permissionsFactory','permissionsAdapter','vault','asset','quoteAsset','poolManager','expectedPoolId'].map((name) => read(h,RWA_HOOK_ABI,name)),
        read(a,PERMISSIONS_ADAPTER_ABI,'PERMISSIONED_TOKEN'), read(a,PERMISSIONS_ADAPTER_ABI,'POOL_MANAGER'),
      ])
      const verified = await read(String(factory) as `0x${string}`,PERMISSIONS_FACTORY_ABI,'verifiedPermissionsAdapterOf',[a])
      const asset = String(underlying).toLowerCase()
      const q = String(quote).toLowerCase()
      if (asset === zeroAddress || asset === q || String(verified).toLowerCase() !== asset || String(hookAsset).toLowerCase() !== asset
        || String(hookAdapter).toLowerCase() !== a || String(boundEngine).toLowerCase() !== address.toLowerCase()
        || String(hookQuote).toLowerCase() !== q || String(hookManager).toLowerCase() !== String(manager).toLowerCase()
        || String(adapterManager).toLowerCase() !== String(manager).toLowerCase() || String(pinnedPool).toLowerCase() !== computePoolId(normalized).toLowerCase()
        || (normalized.currency0 !== a && normalized.currency1 !== a)
        || String(token0).toLowerCase() !== (normalized.currency0 === a ? asset : q)
        || String(token1).toLowerCase() !== (normalized.currency1 === a ? asset : q)) return { ok: false, error: 'owned_engine_mapping_mismatch' }
    } else {
      if (String(token0).toLowerCase() !== normalized.currency0 || String(token1).toLowerCase() !== normalized.currency1) return { ok: false, error: 'engine_token_mismatch' }
      if (opts.liquidHook) {
        const h = opts.liquidHook.address
        const hookCode = await client.getCode({ address: h })
        if (normalized.hooks !== h.toLowerCase() || normalized.fee !== 0x800000 || !hookCode || keccak256(hookCode) !== opts.liquidHook.codeHash) return { ok: false, error: 'liquid_hook_not_allowlisted' }
        const [mode, manager, pool, mark, engineManager, engineMark] = await Promise.all([
          ...['mode','poolManager','poolId','liquidMark'].map(functionName => client.readContract({ address: h, abi: liquidHookAbi, functionName })),
          ...['poolManager','nonQuoteMark'].map(functionName => client.readContract({ address, abi: MARKET_ENGINE_ABI, functionName })),
        ])
        if (mode !== 1 || String(manager).toLowerCase() !== String(engineManager).toLowerCase() || pool !== computePoolId(normalized) || String(mark).toLowerCase() !== String(engineMark).toLowerCase()) return { ok: false, error: 'liquid_hook_binding_mismatch' }
      } else if (normalized.hooks !== zeroAddress) return { ok: false, error: 'engine_token_mismatch' }
    }
    const q = String(quote).toLowerCase()
    if (q !== normalized.currency0 && q !== normalized.currency1) return { ok: false, error: 'engine_quote_mismatch' }
    if (q !== expectedQuote.toLowerCase()) return { ok: false, error: 'engine_quote_asset_not_allowlisted' }
    return { ok: true, codeHash, owner: String(owner).toLowerCase(), quoteAsset: q as `0x${string}`, token0: String(token0).toLowerCase() as `0x${string}`, token1: String(token1).toLowerCase() as `0x${string}`, poolKey: normalized }
  } catch (error) {
    if (error instanceof MarketRpcError) throw error
    return { ok: false, error: 'engine_onchain_read_failed' }
  }
}


export type MarketReadClient = Pick<PublicClient, 'readContract' | 'getCode' | 'getChainId' | 'getBlockNumber'>
export type MarketRejection = { chainId: number; engine: Address; reason: string }
type ReaderOptions = {
  operation?: 'deposit' | 'withdraw'
  chains?: Readonly<Record<number, AgenticChain>>
  admissions?: Readonly<Record<number, readonly MarketAdmission[]>>
  client?: MarketReadClient
  env?: Record<string, string | undefined>
  onRejected?: (rejection: MarketRejection) => void
}
const stateAbi = parseAbi(['function paused() view returns (bool)', 'function ENGINE_VERSION() view returns (uint16)'])

/** Diagnostic result is local to one call; no mutable global or last-read cache. RPC errors throw. */
export async function readAdmittedMarketsWithReport(chainId: number, options: ReaderOptions = {}) {
  const rejected: MarketRejection[] = []
  const markets: AdmittedMarket[] = []
  const reject = (entry: MarketAdmission, reason: string) => {
    const item = { chainId, engine: entry.engine, reason }
    rejected.push(item); options.onRejected?.(item)
  }
  const admissions = (options.admissions ?? marketAdmissions)[chainId] ?? []
  if (!admissions.length) return { markets, rejected }
  const chain = (options.chains ?? agenticChains)[chainId]
  if (!chain || chain.chainId !== chainId) throw new Error('unsupported_chain')
  const client = options.client ?? deadlineClient(createPublicClient({ transport: http((options.env ?? process.env)[chain.rpcEnvVar] || chain.rpcUrl, { retryCount: 0, timeout: 15_000, fetchOptions: { signal: currentExecution()?.signal } }) }))
  if (await client.getChainId() !== chainId) throw new Error('rpc_chain_mismatch')
  const blockNumber = await client.getBlockNumber()
  let rpcFailed = false
  const pendingReads: Promise<unknown>[] = []
  // The snapshot helper deliberately catches NAV failures. Remember transport failure even if swallowed.
  const pinned = {
    readContract: async (args: Parameters<MarketReadClient['readContract']>[0]) => {
      const request = client.readContract({ ...args, blockNumber })
      pendingReads.push(request)
      try { return await request }
      catch (error) {
        if (isContractReadFailure(error)) throw error
        rpcFailed = true; throw new MarketRpcError()
      }
    },
    getCode: async (args: { address: Address }) => {
      const request = client.getCode({ ...args, blockNumber })
      pendingReads.push(request)
      try { return await request }
      catch { rpcFailed = true; throw new MarketRpcError() }
    },
  } as Pick<PublicClient, 'readContract' | 'getCode'>
  for (const admission of admissions) {
    if (admission.chainId !== chainId) { reject(admission, 'admission_chain_mismatch'); continue }
    if (!chain.marketTrust) { reject(admission, 'market_trust_unconfigured'); continue }
    try {
      const verification = await verifyConfiguredEngine({ client: pinned, address: admission.engine, trust: chain.marketTrust, kind: admission.kind, liquidHook: admission.liquidHook })
      if (!verification.ok) { reject(admission, verification.error); continue }
      const snapshot = await readMarketEngineSnapshot(pinned, admission.engine, blockNumber)
      if (rpcFailed) throw new MarketRpcError()
      const paused = await pinned.readContract({ address: admission.engine, abi: stateAbi, functionName: 'paused', blockNumber })
      let engineVersion: number
      let hookPaused = false
      if (admission.kind === 'owned_pool') {
        engineVersion = chain.marketTrust.ownedVersions[verification.codeHash]
        if (!Number.isSafeInteger(engineVersion) || engineVersion <= 0) { reject(admission, 'owned_engine_version_unconfigured'); continue }
        const hook = verification.poolKey.hooks
        // Equivalent to readRwaUnit's block-pinned hook/permission reads, without its fixed chain.
        const [mark, band, config, oracleReady, tradingPaused, adapter] = await Promise.all([
          pinned.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'latestMark', blockNumber }),
          pinned.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'bandStatus', blockNumber }),
          pinned.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'config', blockNumber }),
          pinned.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'oracleReady', blockNumber }),
          pinned.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'tradingPaused', blockNumber }),
          pinned.readContract({ address: hook, abi: RWA_HOOK_ABI, functionName: 'permissionsAdapter', blockNumber }),
        ])
        const [wrapper, liquidity] = await Promise.all([
          pinned.readContract({ address: adapter, abi: PERMISSIONS_ADAPTER_ABI, functionName: 'allowedWrappers', args: [admission.engine], blockNumber }),
          pinned.readContract({ address: adapter, abi: PERMISSIONS_ADAPTER_ABI, functionName: 'isAllowed', args: [admission.engine, '0x0002'], blockNumber }),
          pinned.readContract({ address: adapter, abi: PERMISSIONS_ADAPTER_ABI, functionName: 'swappingEnabled', blockNumber }),
        ])
        if (!wrapper || !liquidity) { reject(admission, 'owned_engine_permission_unavailable'); continue }
        if (!oracleReady || (!band[5] && options.operation !== 'withdraw') || mark[0] <= 0n || config[4] <= 0) { reject(admission, 'owned_mark_unavailable'); continue }
        hookPaused = tradingPaused
      } else {
        if (admission.liquidHook) hookPaused = await pinned.readContract({ address: admission.liquidHook.address, abi: liquidHookAbi, functionName: 'tradingPaused', blockNumber })
        engineVersion = Number(await pinned.readContract({ address: admission.engine, abi: stateAbi, functionName: 'ENGINE_VERSION', blockNumber }))
      }
      if (!Number.isSafeInteger(engineVersion) || engineVersion <= 0) { reject(admission, 'engine_version_invalid'); continue }
      if (!snapshot.activated) { reject(admission, 'engine_inactive'); continue }
      markets.push({ chainId, address: admission.engine.toLowerCase(), currency0: verification.token0, currency1: verification.token1,
        paused: paused || hookPaused, observedBlockNumber: blockNumber.toString(), engineVersion })
    } catch (error) {
      if (!isContractReadFailure(error)) throw error
      reject(admission, 'engine_onchain_read_failed')
    }
  }
  // A concurrent contract revert must not hide a slower RPC failure from the same read batch.
  await Promise.allSettled(pendingReads)
  if (rpcFailed) throw new MarketRpcError()
  return { markets, rejected }
}

export async function readAdmittedMarkets(chainId: number, options: ReaderOptions = {}): Promise<AdmittedMarket[]> {
  return (await readAdmittedMarketsWithReport(chainId, options)).markets
}
