import { expect, it, vi } from 'vitest'
import type { PublicClient } from 'viem'
import { fixture } from '@/evals/agentic/cardops/fixtures'
import { readEarnFee } from './fees'
import { assetShares, redeemAssets } from './state'
import { cardPositions } from '../capital/earn'
import { capitalFacts } from '../capital/facts'

it('pins fee reads and accounts for pending share dilution in refill sizing and capital', async () => {
  const s=fixture()
  const fee={policy:s.vault,recipient:s.context.member,bps:1500,highWaterMark:'1000000000000000000000000',mintedShares:'123',pendingShares:'1000000000'}
  const values:Record<string,unknown>={policy:fee.policy,feeTerms:[1500n,fee.recipient],highWaterMark:BigInt(fee.highWaterMark),feeSharesMinted:123n,pendingFeeShares:1000000000n}
  const readContract=vi.fn(async (args:{functionName:string;blockNumber:bigint})=>{expect(args.blockNumber).toBe(123n);return values[args.functionName]})
  s.earnFee=await readEarnFee({readContract} as unknown as PublicClient,s.vault,123n)
  expect(s.earnFee).toEqual(fee)
  const gross=redeemAssets(BigInt(s.shares),{...s,earnFee:null})
  s.earnAssets=String(redeemAssets(BigInt(s.shares),s))
  expect(BigInt(s.earnAssets)).toBeLessThan(gross)
  const shares=assetShares(10000000n,s)
  expect(redeemAssets(shares,s)).toBeLessThanOrEqual(10000000n)
  const facts=capitalFacts({label:'Testnet only',wallet:s.context.member,blocks:{},positions:cardPositions(s),unavailable:[],excluded:[]})
  expect(facts.some(f=>f.text.includes("15% of Earn's yield above its previous high"))).toBe(true)
})
it('does not fabricate a zero rate when the new fee ABI is unavailable',async()=>{
  await expect(readEarnFee({readContract:vi.fn().mockRejectedValue(Error('legacy'))} as unknown as PublicClient,fixture().vault,1n)).rejects.toThrow('legacy')
})
