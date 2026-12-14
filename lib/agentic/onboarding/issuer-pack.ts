import { verifyFacts } from '../facts/verify'
import { FactSchema, type Fact, type FactType } from '../facts/schema'
import { verify as verifyDossier } from '../dossier/verify'
import { fieldNames } from '../dossier/schema'
import { sha256, type Source } from '../sources'
import { canonicalJson } from '../canonical'
import { ApprovalSchema, type Approval } from '../nav/report'

/** Every placeholder in the three counsel templates maps to an existing dossier fact. */
export const packFields = {
  issuer: 'party', backing: 'backing_asset', redemption: 'redemption_route', notice: 'timing',
  freeze: 'issuer_powers', pause: 'issuer_powers', allowlisting: 'issuer_powers',
  forcedRedemption: 'redemption_route', disclosures: 'holder_right', administrator: 'party', cadence: 'price_source',
  custody: 'party', eligibility: 'eligible_holders', jurisdiction: 'jurisdiction', risks: 'holder_right',
} as const satisfies Record<string, FactType>
export type PackField = keyof typeof packFields
export type IssuerPack = { assetId: string; signedBy: string; signedAt: string; sourceHash: string; fields: Partial<Record<PackField, Fact>> }
export const packFingerprint = (pack: IssuerPack, source: Source) => sha256(canonicalJson({ pack, source }))
/** Presence/quoted evidence and reviewer signoff only. This is not a legal-validity opinion.
 * The local reviewer confirms signature/authority against the signed source document. */
export function checkIssuerPack(pack: IssuerPack, source: Source, approval?: Approval) {
  const missing: string[] = [], invalid: string[] = []
  if (!pack.assetId?.trim()) missing.push('assetId')
  if (!pack.signedBy?.trim()) missing.push('signedBy')
  if (!Number.isFinite(Date.parse(pack.signedAt))) missing.push('signedAt')
  if (pack.sourceHash !== source.contentHash || source.trust) invalid.push('sourceHash')
  for (const key of ['assetId', 'signedBy', 'signedAt'] as const) {
    if (pack[key]?.trim() && !source.rows?.some(row => row.label === key && row.value === pack[key]) && !source.sections.some(section => section.text.split('\n').some(line => line.trim() === `${key} ${pack[key]}`))) invalid.push(key)
  }
  for (const [key, type] of Object.entries(packFields)) {
    const raw = pack.fields[key as PackField]
    if (!raw) { missing.push(key); continue }
    const parsed = FactSchema.safeParse(raw)
    if (!parsed.success || parsed.data.type !== type || parsed.data.status !== 'stated') { invalid.push(key); continue }
    const f = parsed.data
    const v = f.value as Record<string, unknown>
    const role = key === 'issuer' ? 'issuer' : key === 'administrator' ? 'administrator' : key === 'custody' ? 'custodian' : null
    if ((role && v.role !== role) || (['freeze', 'pause'].includes(key) && v.power !== key) || (key === 'allowlisting' && (v.power !== 'allowlist' || v.present !== true)) || (key === 'cadence' && (v.kind !== 'nav' || !v.frequency || !v.publisher)) || (key === 'notice' && v.action !== 'redeem') || (['redemption', 'forcedRedemption'].includes(key) && v.via !== 'issuer')) { invalid.push(key); continue }
    const dossier = Object.fromEntries(fieldNames.map(field => [field, field === f.field ? { status: 'stated', value: key, citations: f.citations } : { status: 'unknown', value: null, citations: [] }]))
    if (verifyFacts([f], [source]).dropped.length) { invalid.push(key); continue }
    const checked = verifyDossier(dossier, [source])[f.field]
    if (!f.citations.length || checked.citations.length !== f.citations.length) invalid.push(key)
  }
  const review = ApprovalSchema.safeParse(approval)
  if (!review.success || review.data.fingerprint !== packFingerprint(pack, source)) missing.push('reviewerApproval')
  return { complete: !missing.length && !invalid.length, missing, invalid, counselReviewRequired: true as const }
}
