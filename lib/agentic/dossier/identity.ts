import type { Source } from '../sources'
import type { OnchainEvidence } from '../onchain'

/** Conservative labeled document facts, independent of model extraction. Supply is whole tokens.
 * Unrecognized prose remains a human-review gap; no symbol/name establishes token identity. */
export function tokenIdentityIssues(sources: Source[], chain: OnchainEvidence) {
  const details = new Set<string>()
  for (const source of sources) for (const section of source.sections) {
    const text = section.text.replace(/\s+/gu, ' ')
    for (const m of text.matchAll(/\bdecimals\s*(?:are|is|:|=)?\s*(\d+)\b/gi)) {
      if (Number(m[1]) !== chain.decimals) details.add(`${source.sourceId}: decimals mismatch`)
    }
    for (const m of text.matchAll(/\b(?:token\s+)?contract(?:\s+address)?\s*(?:is|:|=)?\s*(0x[0-9a-f]{40})\b/gi)) {
      if (m[1].toLowerCase() !== chain.address.toLowerCase()) details.add(`${source.sourceId}: contract address mismatch`)
    }
    for (const m of text.matchAll(/\b(?:total|circulating)\s+supply\s*(?:is|:|=|of)?\s*([\d,]+(?:\.\d+)?)\s*(thousand|million|billion)?/gi)) {
      if (chain.totalSupply === null) continue
      const digits = m[1].replace(/,/g, '').split('.')
      const units = BigInt(digits.join(''))
      const scale = ({ thousand: 3, million: 6, billion: 9 } as Record<string, number>)[m[2]?.toLowerCase()] ?? 0
      const expectedOrder = units === 0n ? -Infinity : units.toString().length - 1 - (digits[1]?.length ?? 0) + scale
      const actual = BigInt(chain.totalSupply)
      const actualOrder = actual === 0n ? -Infinity : actual.toString().length - 1 - chain.decimals
      if (expectedOrder !== actualOrder) details.add(`${source.sourceId}: supply order of magnitude mismatch`)
    }
  }
  return [...details].map(detail => ({ code: 'token_identity_mismatch' as const, blocking: true as const, detail }))
}

export const missingTokenContractReason = 'The documents do not name a token contract; identity cannot be verified.'
/** Document-only intake stays separate from an executable AssetVersion: no placeholder address. */
export function documentIdentity(sources: Source[], chain?: OnchainEvidence) {
  const addresses = [...new Set(sources.flatMap(s => s.sections.flatMap(section =>
    [...section.text.replace(/\s+/gu, ' ').matchAll(/\b(?:token\s+)?contract(?:\s+address)?\s*(?:is|:|=)?\s*(0x[0-9a-f]{40})\b/gi)].map(m => m[1].toLowerCase()))))]
  const verified = addresses.length === 1 && chain?.address.toLowerCase() === addresses[0] && !tokenIdentityIssues(sources, chain).length
  return { status: verified ? 'verified' as const : 'unverified' as const, address: verified ? addresses[0] : null,
    reason: addresses.length ? verified ? 'Document contract matches on-chain evidence.' : 'Document contract requires matching on-chain evidence.' : missingTokenContractReason }
}
