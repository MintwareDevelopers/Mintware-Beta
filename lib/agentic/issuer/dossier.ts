import { AssetVersionSchema, type AssetVersion } from '../domain'
import { fieldNames } from '../dossier/schema'
import { verify } from '../dossier/verify'
import { extractSource, sha256, type Source } from '../sources'
import type { IssuerRecord } from './model'
/** No network or model invocation. Labelled statements retain exact quotations; all other fields
 * remain unknown. This conservative intake draft never asserts token verification or publication. */
export async function intakeDossier(record: IssuerRecord, bytes: Uint8Array, format: 'text' | 'pdf', id: string,
  instrument: AssetVersion['instrument'] = 'unknown') {
  const now = new Date().toISOString()
  const meta = { sourceId: id, url: `https://evidence.invalid/private/${id}`, fetchedAt: now }
  const source: Source = format === 'pdf' ? await extractSource(bytes, meta, 'pdf') : {
    ...meta, contentHash: sha256(bytes), sections: [{ page: 1, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }],
  }
  const extraction = Object.fromEntries(fieldNames.map(field => {
    const matches = source.sections.flatMap(s => s.text.split('\n').filter(line => line.startsWith(`${field}: `)).map(line => ({ sourceId: id, page: s.page, quote: line.slice(0, 2000) }))).slice(0, 20)
    return [field, matches.length ? { status: matches.length > 1 ? 'conflicting' : 'stated', value: matches.map(m => m.quote).join('\n').slice(0, 3000), citations: matches }
      : { status: 'unknown', value: null, citations: [] }]
  }))
  const dossier = verify(extraction, [source])
  const evidence = { evidenceId: id, sourceId: id, contentHash: source.contentHash, locator: meta.url, observedAt: now,
    expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(), visibility: 'issuer_private', review: null }
  const asset = AssetVersionSchema.parse({ tenantId: record.tenantId, assetId: record.assetId,
    version: (record.dossier?.version ?? 0) + 1, status: 'draft', instrument, token: record.token,
    facts: Object.fromEntries(['claim', 'backing', 'eligibility', 'redemption'].map(field => [field, {
      summary: dossier[field as keyof typeof dossier].value ?? 'Not established in the submitted document.', evidenceIds: [id],
    }])), evidence: [evidence], review: null, dossier })
  return { asset, questions: [
    { id: 'token_identity', text: 'Provide independent evidence of token identity, chain and decimals. The submitted identity is unverified.' },
    ...fieldNames.filter(field => dossier[field].status !== 'stated').map(field => ({ id: field, text: `Provide evidence for ${field}; the submitted document leaves it ${dossier[field].status}.` })),
  ] }
}
