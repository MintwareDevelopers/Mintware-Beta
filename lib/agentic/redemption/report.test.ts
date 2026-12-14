import { it, expect, vi } from 'vitest'
import type { PublicClient } from 'viem'
import { fixture, entry } from '@/evals/agentic/servicing/fixtures'
vi.mock('../capital/read',async original=>({...await original<typeof import('../capital/read')>(),readEngine:vi.fn(async()=>fixture().capital!.value.positions[0])}))
vi.mock('@/lib/gateway/marketEngine',async original=>({...await original<typeof import('@/lib/gateway/marketEngine')>(),readMarketEngineSnapshot:vi.fn(async()=>({nav:'100',supply:'10'}))}))
vi.mock('./read',async original=>({...await original<typeof import('./read')>(),readRedemption:vi.fn()}))
import { readReport } from '../servicing/report'
import { readRedemption, type RedemptionWatch } from './read'
it('weekly report binds wrappers to engine assets and fails on unavailable queue evidence',async()=>{
  const c={getChainId:async()=>84532,getBlock:async()=>({number:20n,hash:`0x${'a'.repeat(64)}`,timestamp:1000n}),getContractEvents:async()=>[],readContract:async()=>fixture().state.value.quoteAsset} as unknown as PublicClient
  const watch={market:entry.address,wrapper:fixture().capital!.value.positions[0].balances[0].token} as RedemptionWatch
  const summary={value:{mode:1,pendingShares:'100'},citations:[]} as never
  vi.mocked(readRedemption).mockResolvedValueOnce(summary)
  const r=await readReport({entry,client:c,fromBlock:10n,redemptionWatches:[watch]})
  expect(r.redemptions).toEqual([summary])
  vi.mocked(readRedemption).mockRejectedValueOnce(Error('unavailable queue history'))
  await expect(readReport({entry,client:c,fromBlock:10n,redemptionWatches:[watch]})).rejects.toThrow('unavailable queue history')
  await expect(readReport({entry,client:c,fromBlock:10n,redemptionWatches:[{...watch,wrapper:'0x9999999999999999999999999999999999999999'}]})).rejects.toThrow('market_binding')
})
