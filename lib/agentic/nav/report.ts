import { verify } from 'node:crypto'
import { z } from 'zod'
import { canonicalJson } from '../canonical'
import { extractSource, MAX_SOURCE_BYTES, sha256, SourceSchema, type Source } from '../sources'
import { verify as verifyDossier } from '../dossier/verify'
import { fieldNames } from '../dossier/schema'

const text = z.string().trim().min(1).max(400)
const amount = z.string().regex(/^[1-9][0-9]{0,77}$/)
export const NavReportSchema = z.object({
  assetId: text, asOf: z.number().int().positive().safe(), navPerUnit: amount, totalNav: amount,
  units: amount, currency: text, administrator: text, signer: text, methodNotes: text,
  sourceHash: z.string().regex(/^0x[a-f0-9]{64}$/), signature: z.string().regex(/^[a-f0-9]{128}$/),
}).strict()
export type NavReport = z.infer<typeof NavReportSchema>
export const reportBody = (r: NavReport) => {
  const { signature: _signature, ...body } = NavReportSchema.parse(r)
  return canonicalJson(body)
}
export const reviewFingerprint = (report: NavReport, source: Source) => sha256(canonicalJson({ report, source }))
export const ApprovalSchema = z.object({ fingerprint: z.string().regex(/^0x[a-f0-9]{64}$/), reviewer: text, approvedAt: z.number().int().positive().safe() }).strict()
export type Approval = z.infer<typeof ApprovalSchema>
export const labels = ['assetId', 'asOf', 'navPerUnit', 'totalNav', 'units', 'currency', 'administrator', 'signer', 'methodNotes'] as const

/** Deliberately narrow CSV profile: two columns, no embedded commas/newlines or quoting.
 * Other layouts require an operator to supply an administrator-signed supported document. */
export async function navSource(bytes: Uint8Array, kind: 'pdf' | 'csv', meta: { sourceId: string; url: string; fetchedAt: string }): Promise<Source> {
  if (kind === 'pdf') return extractSource(bytes, meta, 'pdf')
  if (bytes.length > MAX_SOURCE_BYTES) throw Error('source_too_large')
  const rows = Buffer.from(bytes).toString('utf8').trim().split(/\r?\n/).map(line => {
    const cells = line.split(',')
    if (cells.length !== 2 || line.includes('"')) throw Error('unsupported_nav_csv')
    return { page: 1, label: cells[0], value: cells[1] }
  })
  return SourceSchema.parse({ ...meta, contentHash: sha256(bytes), rows, sections: [{ page: 1, text: rows.map(r => `${r.label} ${r.value}`).join('\n') }] })
}

/** Same quoted-source dossier verifier; numeric entailment is stricter than quote occurrence:
 * every report field must equal one unique labelled document row. Approval is trusted local
 * reviewer input, never an extraction/model flag. */
export async function intakeNav(raw: unknown, bytes: Uint8Array, kind: 'pdf' | 'csv', meta: Parameters<typeof navSource>[2], publicKey: string, approval?: Approval) {
  if (!raw || typeof raw !== 'object' || !('signature' in raw) || !raw.signature) throw Error('nav_unsigned_report')
  const r = NavReportSchema.parse(raw)
  if (sha256(bytes) !== r.sourceHash) throw Error('nav_hash_mismatch')
  if (!verify(null, Buffer.from(reportBody(r)), publicKey, Buffer.from(r.signature, 'hex'))) throw Error('nav_signature_invalid')
  const source = await navSource(bytes, kind, meta)
  const citations = labels.map(label => {
    const rows = source.rows?.filter(row => row.label === label) ?? []
    if (rows.length !== 1 || rows[0].value !== String(r[label])) throw Error(`nav_document_mismatch:${label}`)
    return { sourceId: source.sourceId, page: rows[0].page, quote: `${label} ${rows[0].value}` }
  })
  const fields = Object.fromEntries(fieldNames.map(field => [field, field === 'markOrNavSource'
    ? { status: 'stated', value: 'Administrator NAV report', citations }
    : { status: 'unknown', value: null, citations: [] }]))
  const verified = verifyDossier(fields, [source]).markOrNavSource
  if (verified.citations.length !== labels.length) throw Error('nav_quotes_unverified')
  const fingerprint = reviewFingerprint(r, source)
  if (!approval) throw Error('nav_review_required')
  const review = ApprovalSchema.parse(approval)
  if (review.fingerprint !== fingerprint) throw Error('nav_review_stale')
  return { report: r, source, approval: review, citations: verified.citations }
}
export type ApprovedNav = Awaited<ReturnType<typeof intakeNav>>
