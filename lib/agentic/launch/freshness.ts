import { createPublicClient, http, parseAbi, type Address, type PublicClient } from 'viem'
import { agenticChains, type FeedPolicy } from '../chains'

export type FeedObservation = { address: string; updatedAt: number }
export type FeedFreshness = FeedObservation & { ageSecs: number; status: 'ok' | 'alert' | 'expired' }
const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
/** Weekly schedule only, DST-aware. Holidays/early closes are not an execution calendar.
 * https://docs.chain.link/data-feeds/selecting-data-feeds#market-hours */
function marketOpen(hours: FeedPolicy['marketHours'], now: number): boolean {
  if (hours === '24_7') return true
  // No equity feeds are configured; refuse to invent their session policy.
  if (hours === 'us_equities') throw Error('market_hours_unsupported')
  const parts = eastern.formatToParts(new Date(now * 1000))
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === name)!.value
  const day = part('weekday'); const hour = Number(part('hour'))
  if (day === 'Sat') return false
  if (day === 'Sun') return hour >= 18
  if (day === 'Fri') return hour < 17
  return hour < 17 || hour >= 18
}

/** Unix seconds. Alert starts at its threshold; expiry is strictly after heartbeat + 1h.
 * Expiry is never suppressed by a closed market. `ok` means no age alert, not safe to trade.
 * Unknown chains/feeds and malformed timestamps fail closed by throwing. */
export function checkFeedFreshness(chainId: number, feeds: readonly FeedObservation[], now: number): FeedFreshness[] {
  if (!agenticChains[chainId]) throw Error('unsupported_chain')
  if (!Number.isSafeInteger(now) || now <= 0) throw Error('invalid_now')
  return feeds.map(feed => {
    const address = feed.address.toLowerCase()
    const policy = agenticChains[chainId].feeds?.[address]
    if (!policy) throw Error('feed_policy_missing')
    if (!Number.isSafeInteger(feed.updatedAt) || feed.updatedAt <= 0 || feed.updatedAt > now) throw Error('invalid_feed_timestamp')
    const ageSecs = now - feed.updatedAt
    const status = ageSecs > policy.heartbeatSecs + 3600 ? 'expired'
      : ageSecs >= policy.alertAfterSecs && marketOpen(policy.marketHours, now) ? 'alert' : 'ok'
    return { address, updatedAt: feed.updatedAt, ageSecs, status }
  })
}

const roundAbi = parseAbi(['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)'])
type FreshnessClient = Pick<PublicClient, 'getChainId' | 'getBlockNumber' | 'getBlock' | 'readContract'>
/** Read-only monitor seam. RPC configuration and optional client are trusted operator dependencies.
 * Sequencer availability remains a separate check in launch validation, not a price-age policy. */
export async function readFeedFreshness(chainId: number, addresses: readonly Address[], client?: FreshnessClient) {
  const chain = agenticChains[chainId]
  if (!chain) throw Error('unsupported_chain')
  for (const address of addresses) if (!chain.feeds?.[address.toLowerCase()]) throw Error('feed_policy_missing')
  const rpc = client ?? createPublicClient({ transport: http(process.env[chain.rpcEnvVar] || chain.rpcUrl, { timeout: 15000, retryCount: 0 }) })
  if (await rpc.getChainId() !== chainId) throw Error('rpc_chain_mismatch')
  const head = await rpc.getBlockNumber()
  const block = await rpc.getBlock({ blockNumber: head > 5n ? head - 5n : head })
  if (block.number === null) throw Error('block_unavailable')
  const feeds = await Promise.all(addresses.map(async address => {
    const [roundId, answer,, updatedAt, answeredInRound] = await rpc.readContract({ address, abi: roundAbi, functionName: 'latestRoundData', blockNumber: block.number! })
    if (roundId <= 0n || answer <= 0n || answeredInRound < roundId) throw Error('feed_round_invalid')
    return { address, updatedAt: Number(updatedAt) }
  }))
  const timestamp = Number(block.timestamp)
  return { chainId, block: String(block.number), timestamp, feeds: checkFeedFreshness(chainId, feeds, timestamp) }
}
