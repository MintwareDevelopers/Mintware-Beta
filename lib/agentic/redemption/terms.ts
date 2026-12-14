import { FieldSchema, type Extraction } from '../dossier/schema'
import { SourceSchema, type Source } from '../sources'

export type RedemptionTerms = {
  mode: 0 | 1
  noticeSeconds: number
  citations: { sourceId: string; contentHash: string; page: number | null; quote: string }[]
}
/** Deliberately narrow grammar: business calendars, cutoffs and conditional terms need review.
 * Interpret the cited field itself, never a model's paraphrase or an unrelated matching number.
 */
export function redemptionTerms(raw: Extraction['redemption'] | undefined, sources: Source[]): RedemptionTerms {
  const f = FieldSchema.parse(raw)
  if (f.status !== 'stated' || !f.value || !f.citations.length) throw Error('redemption_terms_required')
  const value = f.value.trim()
  const normalized = value.toLowerCase().replace(/[.]$/, '')
  const instant = /^(?:instant|instant redemption|redemption is instant)$/.test(normalized)
  const notice = /^(?:redemption requires )?([1-9][0-9]*) (calendar days?|hours?|seconds?)(?: of)? notice$/.exec(normalized)
  if (!instant && !notice) throw Error('redemption_terms_ambiguous')
  const noticeSeconds = notice ? Number(notice[1]) * (notice[2].startsWith('calendar') ? 86400 : notice[2].startsWith('hour') ? 3600 : 1) : 0
  if (!Number.isSafeInteger(noticeSeconds)) throw Error('redemption_notice_invalid')
  const parsed = sources.map(s => SourceSchema.parse(s))
  if (new Set(parsed.map(s=>s.sourceId)).size !== parsed.length) throw Error('duplicate_redemption_source')
  if (parsed.some(s=>s.rows?.some(r=>r.label === 'redemption' && r.value.trim() !== value))) throw Error('redemption_terms_conflicting')
  const citations = f.citations.map(c => {
    const s = parsed.find(s => s.sourceId === c.sourceId && !s.trust)
    const row = s?.rows?.some(r => r.label === 'redemption' && r.page === c.page && r.value.trim() === value && c.quote.trim() === `redemption ${r.value}`)
    const exact = c.quote.trim() === value && s?.sections.some(p => (c.page === null || p.page === c.page) && p.text.split(/\n/).some(line => line.trim() === value || line.trim() === `redemption: ${value}`))
    if (!s || (!row && !exact)) throw Error('redemption_citation_unverified')
    return { ...c, contentHash: s.contentHash }
  })
  return { mode: instant ? 0 : 1, noticeSeconds, citations }
}
