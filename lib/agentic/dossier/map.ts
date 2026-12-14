import { canonicalJson } from '../canonical'
import { tokenIdentityIssues } from './identity'
import { AssetVersionSchema, type AssetVersion } from '../domain'
import { sha256, type Source } from '../sources'
import type { OnchainEvidence } from '../onchain'
import { VerifiedSchema, type Verified } from './schema'
export function mapDraft(input: { tenantId: string; assetId: string; version: number; instrument: AssetVersion['instrument'];
  verified: Verified; sources: Source[]; onchain: OnchainEvidence; expiresAt: string }): AssetVersion {
  const dossier = VerifiedSchema.parse(input.verified)
  const sources = [...input.sources, input.onchain.source]
  if (new Set(sources.map(s => s.sourceId)).size !== sources.length) throw new Error('duplicate_source')
  const evidence = sources.map((s, i) => ({ evidenceId: `source-${i}`, sourceId: s.sourceId, contentHash: s.contentHash,
    locator: s.url, observedAt: s.fetchedAt, expiresAt: input.expiresAt, visibility: 'public' as const, review: null }))
  // Unknowns reference a coverage manifest: evidence of what was examined, not proof of a missing fact.
  const manifest = { sources: sources.map(s => ({ sourceId: s.sourceId, contentHash: s.contentHash })), dossier }
  evidence.push({ evidenceId: 'coverage', sourceId: 'dossier-coverage', contentHash: sha256(canonicalJson(manifest)),
    locator: 'https://evidence.invalid/dossier/coverage', observedAt: input.onchain.observedAt,
    expiresAt: input.expiresAt, visibility: 'public', review: null })
  const fact = (name: 'claim' | 'backing' | 'eligibility' | 'redemption') => {
    const field = dossier[name]
    return { summary: `${field.status.toUpperCase()}: ${field.value ?? 'Not established in the examined sources.'}`,
      evidenceIds: field.citations.length ? [...new Set(field.citations.map(c => {
        const e = evidence.find(e => e.sourceId === c.sourceId)
        if (!e) throw new Error('unmapped_citation')
        return e.evidenceId
      }))] : ['coverage'] }
  }
  return AssetVersionSchema.parse({ assetId: input.assetId, tenantId: input.tenantId, version: input.version,
    status: 'draft', instrument: input.instrument, token: { chainId: input.onchain.chainId, address: input.onchain.address, decimals: input.onchain.decimals },
    facts: { claim: fact('claim'), backing: fact('backing'), eligibility: fact('eligibility'), redemption: fact('redemption') }, evidence, review: null, dossier, issues: tokenIdentityIssues(input.sources, input.onchain) })
}

/** Reviews change stamps, not artifact contents. Recovery must survive subsequent review/publication. */
export function draftArtifactDigest(asset: AssetVersion) {
  const draft = AssetVersionSchema.parse({ ...asset, status: 'draft', review: null, evidence: asset.evidence.map(e => ({ ...e, review: null })) })
  return sha256(canonicalJson(draft)).slice(2)
}
