import type { Address } from 'viem'

export type MarketTrust = {
  engine: Address
  owner: Address
  quoteAsset: Address
  codeHashes: readonly string[]
  ownedCodeHashes: readonly string[]
  /** Owned wrappers have no ENGINE_VERSION getter; version is bound to an approved runtime hash. */
  ownedVersions: Readonly<Record<string, number>>
}
export type FeedPolicy = {
  heartbeatSecs: number
  deviationBps: number
  marketHours: '24_7' | 'precious_metals' | 'us_equities'
  alertAfterSecs: number
}
export type AgenticChain = {
  chainId: number
  name: string
  kind: 'mainnet' | 'testnet' | 'local-fork'
  rpcEnvVar: string
  rpcUrl: string
  explorerUrl: string
  sequencerUptimeFeed: Address | null
  knownTokens: readonly Address[]
  feeds?: Readonly<Record<string, FeedPolicy>>
  ownedLaunch?: { poolManager: Address; quote: Address; quoteDecimals: number; allowCreateFactory: boolean; factories: readonly Address[] }
  /** Market openings: only where DeployMarketOpening.s.sol runs (its PoolManager and quote are pinned there). */
  openingLaunch?: { poolManager: Address; quote: Address; quoteDecimals: number }
  launch?: { asset: Address; quote: Address; assetDecimals: number; quoteDecimals: number; paxgFeed: Address; xauFeed: Address; quoteFeed: Address; poolManager: Address }
  marketTrust: MarketTrust | null
  monitorMarket?: { tokens: readonly string[]; codeHash: string; bandBps: number; poolId: `0x${string}`; manager: string }
}
export const chainIds = { localFork: 31337, base: 8453, baseSepolia: 84532, robinhood: 4663, robinhoodTestnet: 46630 } as const

/** All agentic chain-specific endpoints and contract identities live here. Admissions are separate. */
export const agenticChains: Readonly<Record<number, AgenticChain>> = {
  get [chainIds.localFork]() { return localForkChain(process.env.AGENTIC_LOCAL_FORK_RPC_URL || 'http://127.0.0.1:8545') },
  [chainIds.base]: {
    chainId: chainIds.base, name: 'Base', kind: 'mainnet', rpcEnvVar: 'BASE_RPC_URL',
    rpcUrl: 'https://mainnet.base.org', explorerUrl: 'https://basescan.org',
    // https://docs.chain.link/data-feeds/l2-sequencer-feeds (checked 2026-12-10)
    sequencerUptimeFeed: '0xBCF85224fc0756B9Fa45aA7892530B47e10b6433',
    knownTokens: ['0xe904aea5e1b110c9174728fa2effc8aed19e98ef','0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'], marketTrust: null,
    // Feed directory checked 2026-12-10; addresses reverified at block 68629036.
    // https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-base-1.json
    feeds: {
      '0xd49c546d32d5472a7f7704ec183128512a1b2fcb': { heartbeatSecs: 86400, deviationBps: 50, marketHours: '24_7', alertAfterSecs: 21600 },
      '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b': { heartbeatSecs: 86400, deviationBps: 30, marketHours: '24_7', alertAfterSecs: 90000 },
      '0x5213ebb69743b85644dbb6e25cdf994afbb8cf31': { heartbeatSecs: 86400, deviationBps: 50, marketHours: 'precious_metals', alertAfterSecs: 21600 },
    },
    // Read-only verification at Base block 68622085; provenance in docs/agentic/tickets/T3-launch-config-paxg-base.md.
    launch: { asset: '0xe904aea5e1b110c9174728fa2effc8aed19e98ef', quote: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      assetDecimals: 18, quoteDecimals: 6, paxgFeed: '0xd49c546d32d5472a7f7704ec183128512a1b2fcb',
      xauFeed: '0x5213ebb69743b85644dbb6e25cdf994afbb8cf31', quoteFeed: '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b',
      poolManager: '0x498581ff718922c3f8e6a244956af099b2652b2b' },
  },
  [chainIds.baseSepolia]: {
    chainId: chainIds.baseSepolia, name: 'Base Sepolia', kind: 'testnet', rpcEnvVar: 'BASE_SEPOLIA_RPC_URL',
    rpcUrl: 'https://base-sepolia-rpc.publicnode.com', explorerUrl: 'https://sepolia.basescan.org',
    // T44 owner broadcast 2026-12-14: verified live-mark runtime and fee-200 pool binding.
    monitorMarket: { tokens: ['0x036cbd53842c5426634e7929541ec2318f3dcf7e', '0x4200000000000000000000000000000000000006'], codeHash: '0x8cc7f27ce99abf45456a24e61ffdd567b702aae0f601b2d6dc5cb05e05339b2f', bandBps: 500,
      poolId: '0x19f6446b131e273224f1ab9ade160960c47e174a3ef7ad1e00276717a377d45f', manager: '0x05e73354cfdd6745c338b50bcfdfa3aa6fa03408' },
    ownedLaunch: { poolManager: '0x05e73354cfdd6745c338b50bcfdfa3aa6fa03408', quote: '0x036cbd53842c5426634e7929541ec2318f3dcf7e', quoteDecimals: 6, allowCreateFactory: true, factories: [] },
    openingLaunch: { poolManager: '0x05e73354cfdd6745c338b50bcfdfa3aa6fa03408', quote: '0x036cbd53842c5426634e7929541ec2318f3dcf7e', quoteDecimals: 6 },
    sequencerUptimeFeed: null, knownTokens: [],
    marketTrust: {
      engine: '0x582eB19E98E6EfA732C1D8065984dF5a8baF2ff6',
      owner: '0x9c646C48a302f4725450669f1218d3FDb3e933AD', quoteAsset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      codeHashes: ['0x8cc7f27ce99abf45456a24e61ffdd567b702aae0f601b2d6dc5cb05e05339b2f'], ownedCodeHashes: [], ownedVersions: {},
    },
  },
  [chainIds.robinhood]: {
    chainId: chainIds.robinhood, name: 'Robinhood Chain', kind: 'mainnet', rpcEnvVar: 'ROBINHOOD_RPC_URL',
    rpcUrl: 'https://rpc.mainnet.chain.robinhood.com', explorerUrl: 'https://explorer.chain.robinhood.com',
    sequencerUptimeFeed: null, knownTokens: [], marketTrust: null,
  },
  [chainIds.robinhoodTestnet]: {
    chainId: chainIds.robinhoodTestnet, name: 'Robinhood Chain Testnet', kind: 'testnet', rpcEnvVar: 'ROBINHOOD_TESTNET_RPC_URL',
    rpcUrl: 'https://rpc.testnet.chain.robinhood.com', explorerUrl: 'https://explorer.testnet.chain.robinhood.com',
    // T9 block 163834266; see evals/agentic/monitor/admission-verification.json.
    monitorMarket: { tokens: ['0x2a8c32e291bc90ceb8ae058b6a684be0312bb848', '0x4494bbcb351a263097978f314057875e5ec5b9a7'],
      codeHash: '0x12265465f22990958531313653ca15a6cc4e355d4bafbfc6ad9117f4abafa5d6', bandBps: 500,
      poolId: '0x07340da7f228f72fd2a624571c34b0f217b5f3a8e2b2826373f4afffe0a0dfa2', manager: '0x8366a39cc670b4001a1121b8f6a443a643e40951' },
    sequencerUptimeFeed: null, knownTokens: [],
    marketTrust: {
      engine: '0xC5d44829a719FC4A87bd29A32839c4d92610D8d8',
      // Privy server wallet since 2026-12-16; console approvals sign with it (console/privy-signing.ts).
      owner: '0x18AE027cF105393BF9Fe6a9F0d06A761D2a0663c', quoteAsset: '0x2A8C32E291BC90CEB8aE058B6A684be0312bb848',
      codeHashes: ['0x12265465f22990958531313653ca15a6cc4e355d4bafbfc6ad9117f4abafa5d6'], ownedCodeHashes: [], ownedVersions: {},
    },
  },
}
/** Compatibility for the document reader's explicit configuration seam. */
export const dossierChains = agenticChains

/** Local execution is deliberately narrower than DNS localhost: no redirects or remote hostnames. */
export function assertLocalForkRpc(rpc: string): string {
  let url: URL
  try { url = new URL(rpc) } catch { throw Error('local_fork_rpc_required') }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error('local_fork_rpc_required')
  return url.href
}
export function localForkChain(rpc: string): AgenticChain {
  return { ...agenticChains[chainIds.base], chainId: chainIds.localFork, name: 'Local Base fork', kind: 'local-fork',
    rpcEnvVar: 'AGENTIC_LOCAL_FORK_RPC_URL', rpcUrl: assertLocalForkRpc(rpc), explorerUrl: '', marketTrust: null }
}
export function journeyChainEnabled(chainId: number): boolean {
  const chain = agenticChains[chainId]
  if (chain?.kind === 'local-fork') assertLocalForkRpc(process.env[chain.rpcEnvVar] || chain.rpcUrl)
  return chain?.kind === 'testnet' || chain?.kind === 'local-fork'
}
