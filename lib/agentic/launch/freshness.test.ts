import { describe, expect, it, vi } from 'vitest'
import type { Address } from 'viem'
import { agenticChains } from '../chains'
import { checkFeedFreshness, readFeedFreshness } from './freshness'
const cfg = agenticChains[8453].launch!
const weekday = Date.parse('2026-12-10T17:00:00Z') / 1000
const status = (address: string, age: number, now = weekday) => checkFeedFreshness(8453, [{ address, updatedAt: now-age }], now)[0]

describe('feed age policy', () => {
  for (const address of [cfg.paxgFeed, cfg.xauFeed]) {
    it.each([[21599,'ok'],[21600,'alert'],[90000,'alert'],[90001,'expired']] as const)(`${address} age %s`, (age, expected) => {
      expect(status(address, age)).toMatchObject({ ageSecs: age, status: expected })
    })
  }
  it.each([[21600,'ok'],[89999,'ok'],[90000,'alert'],[90001,'expired']] as const)('USDC age %s', (age, expected) => {
    expect(status(cfg.quoteFeed, age).status).toBe(expected)
  })
  it.each([
    ['2026-12-11T21:59:59Z','alert'], // Friday 16:59 ET
    ['2026-12-11T22:00:00Z','ok'],
    ['2026-12-12T17:00:00Z','ok'],
    ['2026-12-13T22:59:59Z','ok'],
    ['2026-12-13T23:00:00Z','alert'],
    ['2026-12-10T22:00:00Z','ok'], // daily break
    ['2026-12-10T23:00:00Z','alert'],
    ['2026-07-10T21:00:00Z','ok'], // DST: Friday 17 ET
    ['2026-07-12T22:00:00Z','alert'],
  ])('metals schedule %s', (date, expected) => {
    const now = Date.parse(date)/1000
    expect(status(cfg.xauFeed, 21600, now).status).toBe(expected)
    expect(status(cfg.paxgFeed, 21600, now).status).toBe('alert')
    expect(status(cfg.xauFeed, 90001, now).status).toBe('expired')
  })
  it('does not accept Base identities on Robinhood or invent unknown policies', () => {
    expect(() => checkFeedFreshness(4663,[{address:cfg.paxgFeed,updatedAt:weekday}],weekday)).toThrow('feed_policy_missing')
    expect(() => checkFeedFreshness(999,[],weekday)).toThrow('unsupported_chain')
    expect(() => status(agenticChains[8453].sequencerUptimeFeed!,1)).toThrow('feed_policy_missing')
  })
  it.each([0,-1,weekday+1,NaN,Infinity,1.5])('rejects invalid timestamp %s', updatedAt => {
    expect(() => checkFeedFreshness(8453,[{address:cfg.paxgFeed,updatedAt}],weekday)).toThrow('invalid_feed_timestamp')
  })
  it('normalizes feed addresses and preserves independent results', () => {
    const feeds = [{address:cfg.paxgFeed.toUpperCase(),updatedAt:weekday-21600},{address:cfg.quoteFeed,updatedAt:weekday-21600}]
    expect(checkFeedFreshness(8453, feeds, weekday).map(f=>f.status)).toEqual(['alert','ok'])
    expect(feeds[0].address).toBe(cfg.paxgFeed.toUpperCase())
  })
})

function reader() {
  return {
    getChainId: vi.fn().mockResolvedValue(8453), getBlockNumber: vi.fn().mockResolvedValue(100n),
    getBlock: vi.fn().mockResolvedValue({number:95n,timestamp:BigInt(weekday)}),
    readContract: vi.fn().mockResolvedValue([1n,100n,1n,BigInt(weekday-21600),1n]),
  }
}
const asClient = (rpc: ReturnType<typeof reader>) => rpc as unknown as NonNullable<Parameters<typeof readFeedFreshness>[2]>
it('pins every round to the same confirmed block and uses its timestamp', async () => {
  const rpc=reader();const result=await readFeedFreshness(8453,[cfg.paxgFeed,cfg.quoteFeed],asClient(rpc))
  expect(rpc.getBlock).toHaveBeenCalledWith({blockNumber:95n})
  expect(rpc.readContract).toHaveBeenCalledTimes(2)
  for(const [args] of rpc.readContract.mock.calls)expect(args).toMatchObject({blockNumber:95n,functionName:'latestRoundData'})
  expect(result).toMatchObject({chainId:8453,block:'95',timestamp:weekday})
  expect(result.feeds.map(f=>f.status)).toEqual(['alert','ok'])
})
it('rejects chain mismatch before reads', async () => {
  const rpc=reader();rpc.getChainId.mockResolvedValue(4663)
  await expect(readFeedFreshness(8453,[cfg.paxgFeed],asClient(rpc))).rejects.toThrow('rpc_chain_mismatch')
  expect(rpc.readContract).not.toHaveBeenCalled()
})
it('rejects unknown addresses before RPC access', async () => {
  const rpc=reader()
  await expect(readFeedFreshness(8453,['0x1111111111111111111111111111111111111111' as Address],asClient(rpc))).rejects.toThrow('feed_policy_missing')
  expect(rpc.getChainId).not.toHaveBeenCalled()
})
it.each([[0n,1n,1n,1n,1n],[2n,1n,1n,1n,1n],[1n,0n,1n,1n,1n]])('rejects invalid rounds %s', async (...round) => {
  const rpc=reader();rpc.readContract.mockResolvedValue(round)
  await expect(readFeedFreshness(8453,[cfg.paxgFeed],asClient(rpc))).rejects.toThrow('feed_round_invalid')
})
it('propagates transport failures', async () => {
  const rpc=reader();rpc.readContract.mockRejectedValue(Error('offline'))
  await expect(readFeedFreshness(8453,[cfg.paxgFeed],asClient(rpc))).rejects.toThrow('offline')
})
