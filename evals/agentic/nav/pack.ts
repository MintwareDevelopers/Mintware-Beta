import { packFields, packFingerprint, type IssuerPack } from '@/lib/agentic/onboarding/issuer-pack'
import { FactSchema } from '@/lib/agentic/facts/schema'
import { sha256, type Source } from '@/lib/agentic/sources'
/** Fictional signed-pack interpretation. Signature/authority is a fixture reviewer assertion. */
export function filledPack() {
  const values: Record<string, unknown> = {
    issuer: { role: 'issuer', name: 'Fixture issuer' }, administrator: { role: 'administrator', name: 'Fixture administrator' }, custody: { role: 'custodian', name: 'Fixture custodian' },
    backing: { description: 'Ten synthetic non-rebasing units in custody' }, redemption: { via: 'issuer', who: 'verified_customers', payoutAsset: 'USDC' },
    forcedRedemption: { via: 'issuer', who: 'verified_customers', payoutAsset: 'USDC', condition: 'Wrapper frozen: issuer processes forced redemption' },
    notice: { action: 'redeem', within: '30 days', schedule: 'Monthly' }, freeze: { power: 'freeze', present: true }, pause: { power: 'pause', present: true }, allowlisting: { power: 'allowlist', present: true },
    disclosures: { right: 'other', underlying: 'Issuer gives notice of changes to backing and controls' }, risks: { right: 'other', underlying: 'Claim subject to backing loss, blocked exits and dated NAV uncertainty' },
    cadence: { kind: 'nav', publisher: 'Fixture administrator', frequency: 'weekly', appliesTo: 'valuation' }, eligibility: { who: 'verified_customers', only: true, action: 'hold' },
    jurisdiction: { place: 'Fixture jurisdiction', basis: 'governing_law', subject: 'Fixture agreement', role: 'issuer' },
  }
  const rows = Object.entries(values).map(([label, value]) => ({ page: 1, label, value: JSON.stringify(value) }))
  rows.push({ page: 1, label: 'assetId', value: 'wcp7-fixture' }, { page: 1, label: 'signedBy', value: 'Fixture issuer representative' }, { page: 1, label: 'signedAt', value: '2026-12-12T00:00:00.000Z' })
  const text = rows.map(r => `${r.label} ${r.value}`).join('\n')
  const source: Source = { sourceId: 'signed-pack-fixture', url: 'https://evidence.invalid/pack', fetchedAt: '2026-12-12T00:00:00.000Z', contentHash: sha256(text), rows, sections: [{ page: 1, text }] }
  const pack: IssuerPack = { assetId: 'wcp7-fixture', signedBy: 'Fixture issuer representative', signedAt: '2026-12-12T00:00:00.000Z', sourceHash: source.contentHash, fields: {} }
  for (const [field, type] of Object.entries(packFields)) pack.fields[field as keyof typeof packFields] = FactSchema.parse({ factId: field, type, field: type === 'party' ? 'issuer' : 'claim', status: 'stated', value: values[field], citations: [{ sourceId: source.sourceId, page: 1, quote: `${field} ${JSON.stringify(values[field])}` }] })
  return { pack, source, approval: { fingerprint: packFingerprint(pack, source), reviewer: 'Fixture counsel reviewer', approvedAt: 1797033600 } }
}
