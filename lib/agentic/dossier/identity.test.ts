import { expect, it } from 'vitest'
import { tokenIdentityIssues } from './identity'
import { mapDraft } from './map'
import { verify } from './verify'
import { fieldNames } from './schema'
import { AssetVersionSchema } from '../domain'
import type { OnchainEvidence } from '../onchain'
const source = { sourceId: 'official', url: 'https://example.org/token', fetchedAt: '2026-12-10T00:00:00Z', contentHash: `0x${'a'.repeat(64)}`, sections: [{ page: 1, text: '' }] }
it.each([8453,46630])('blocks mismatched identity on chain %s', chainId => {
  const chain: OnchainEvidence = { chainId, address: `0x${'a'.repeat(40)}`, decimals: 6, totalSupply: '1000000000000000', name: 'PAXG', symbol: 'PAXG', observedAt: source.fetchedAt, blockNumber: '42', probes: {}, source: { ...source, sourceId: 'chain' } }
  const sources = [{ ...source, sections: [{ page: 1, text: `Decimals: 18. Contract address: 0x${'b'.repeat(40)}. Total supply: 250,000 tokens.` }] }]
  expect(tokenIdentityIssues(sources,chain)).toHaveLength(3)
  const verified = verify(Object.fromEntries(fieldNames.map(k=>[k,{status:'unknown',value:null,citations:[]}])), sources, chain)
  const draft = mapDraft({ tenantId:'tenant',assetId:'lookalike',version:1,instrument:'allocated_asset',sources,onchain:chain,verified,expiresAt:'2026-12-11T00:00:00Z' })
  expect(draft.issues).toHaveLength(3)
  for (const status of ['reviewed','published']) expect(AssetVersionSchema.safeParse({ ...draft, status, review:{reviewerId:'reviewer',reviewedAt:source.fetchedAt},evidence:draft.evidence.map(e=>({...e,review:{reviewerId:'reviewer',reviewedAt:source.fetchedAt}})) }).success).toBe(false)
  expect(tokenIdentityIssues([{...source,sections:[{page:1,text:`Decimals: 6. Contract: ${chain.address}. Total supply: 1 billion tokens.`}]}],chain)).toEqual([])
})
