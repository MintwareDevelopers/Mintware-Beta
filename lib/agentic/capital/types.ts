import type { VenueState } from '../ops/venues'
import type { FeePolicy } from '../ops/fee-policy'
import type { ReserveState } from '../ops/reserve-policy'
import type { Fact } from '../facts/schema'
import type { Item } from '../supervisor/inbox'

export type Amount = { token: string; decimals: number; amount: string }
export type Exit = {
  status: 'simulated' | 'unavailable' | 'empty'
  burned: string | null
  amounts: Amount[]
  partial: boolean
  reason: string | null
}
export type Position = {
  id: string
  chainId: number
  address: string
  kind: 'market' | 'rwa' | 'earn' | 'card' | 'wallet' | 'wrapper'
  block: string
  shares: string
  value: Amount | null
  transferable: boolean
  activity:
    | 'deployed'
    | 'out_of_range'
    | 'idle'
    | 'price_stopped'
    | 'trading_disabled'
    | 'paused'
    | 'no_source'
    | 'buffer'
    | 'wallet'
  source: 'trading_fees' | 'none' | 'unverified_adapter'
  balances: {
    token: string
    decimals: number
    cash: string
    idle: string
    deployed: string | null
  }[]
  range: { lower: number; upper: number; tick: number } | null
  venueAdapters?: (VenueState | null)[]
  wrapper?: import('../monitor/wrapper').WrapperState
  liquidFee?: import('../monitor/liquid').LiquidFeeState | null
  earnFee?: import('../cardops/fees').EarnFee | null
  feePolicy?: FeePolicy
  reserve?: ReserveState | null
  fees: {
    amounts: Amount[] | null
    fromBlock: string | null
    throughBlock: string
    netOfProtocolFee?: boolean
    scope: 'engine_lifetime'
    reason: string | null
  }
  appraisal: { fresh: boolean; ready: boolean; observedAt: number; exitDeadline: number } | null
  liquidity: { cash: string; adapterAvailable: string; adapterDependent: string } | null
  target: string | null
  exit: Exit
  blockers: Item[]
  monitoring: 'available' | 'unavailable'
  dossier: { assetId: string; version: number; facts: Fact[] } | null
  prepareHref: string | null
}
export type Snapshot = {
  label: 'Testnet only'
  wallet: string
  blocks: Record<string, { number: string; hash: string; timestamp: number }>
  credit?: import('../credit/state').Snapshot[]
  positions: Position[]
  unavailable: { id: string; reason: string }[]
  excluded: string[]
}
export type CapitalFact = {
  id: string
  positionId: string | null
  category: 'what' | 'doing' | 'earns' | 'exit' | 'risk'
  text: string
  fields: string[]
}
