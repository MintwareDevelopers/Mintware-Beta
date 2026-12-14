import type { Address } from 'viem'
import { agenticChains, chainIds } from './chains'
export type MarketAdmission = {
  chainId: number
  engine: Address
  kind: 'hookless' | 'owned_pool'
  /** Explicit reviewed hook binding for MarketEngine liquid mode; never discovered or auto-admitted. */
  liquidHook?: { address: Address; codeHash: `0x${string}` }
  admittedBy: string
  admittedAt: string
  note: string
}
/** Reviewed data only. Never enumerate deployments or discover admissions from events/RPCs. */
export const marketAdmissions: Readonly<Record<number, readonly MarketAdmission[]>> = {
  [chainIds.baseSepolia]: [{
    chainId: chainIds.baseSepolia, engine: agenticChains[chainIds.baseSepolia].marketTrust!.engine, kind: 'hookless',
    admittedBy: 'T44 / Nic owner broadcast', admittedAt: '2026-12-14T00:00:00Z',
    note: 'config/deployments.json testnet.base-sepolia.MintwareMarketEngine; receipt and runtime verified live-price market; testnet, internal-audit-only.',
  }],
  [chainIds.robinhoodTestnet]: [{
    chainId: chainIds.robinhoodTestnet, engine: agenticChains[chainIds.robinhoodTestnet].marketTrust!.engine, kind: 'hookless',
    admittedBy: 'T2 ticket / Nic', admittedAt: '2026-12-10T00:00:00Z',
    note: 'config/deployments.json testnet.robinhood-testnet.MintwareMarketEngine; test-only planning.',
  }],
}

/** T15.2 FORK ONLY evidence entry, deliberately excluded from marketAdmissions.
 * The local test binds a freshly deployed address and runtime hash in its own process.
 * This simulated address is never a public admission; T44 admits the separate owner-broadcast engine above. */
export const newLivePriceForkAdmission: MarketAdmission = {
  engine: '0xef8bf7aa674074150c7547b215d74951bf611239',
  chainId: chainIds.baseSepolia, kind: 'hookless', admittedBy: 'T15.2 local fork rehearsal only',
  admittedAt: '2026-12-12T00:00:00Z', note: 'FORK ONLY: live Chainlink mark; address from local simulation evidence, never public admission.',
}
