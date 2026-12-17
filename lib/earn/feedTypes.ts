// Shapes shared by the Robinhood Chain feed (server) and the live table (browser). No server imports here.

export type FeedKind = 'stock' | 'crypto'
export type FeedRow = {
  id: string // pool address or v4 pool id, lowercase hex
  symbol: string
  name: string
  kind: FeedKind
  image: string | null
  priceUsd: number
  change24: number | null
  trades24: number
  trades5m: number
  volume24: number
  depth: number
  pairedWith: string
  venue: string
  spark: number[] | null // prices at SPARK_HOURS ago, oldest first
}

/** How many hours ago each point of a row's small chart was. */
export const SPARK_HOURS = [24, 6, 1, 0.5, 0.25, 1 / 12, 0]
