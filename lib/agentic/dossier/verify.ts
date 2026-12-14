import { ExtractionSchema, fieldNames, type Verified } from './schema'
import { SourceSchema, type Source } from '../sources'
import type { OnchainEvidence } from '../onchain'
const normalise = (text: string) => text.replace(/\s+/gu, ' ').trim()
/** Quote occurrence verifies provenance, not entailment. Semantic correctness still needs human review. */
export function verify(input: unknown, sources: Source[], onchain?: OnchainEvidence): Verified {
  const extracted = ExtractionSchema.parse(input)
  const parsed = sources.map(s => SourceSchema.parse(s))
  if (new Set(parsed.map(s => s.sourceId)).size !== parsed.length) throw new Error('duplicate_source')
  const result = {} as Verified
  for (const name of fieldNames) {
    const field = extracted[name]
    const citations: Verified[typeof name]['citations'] = []
    const droppedCitations: NonNullable<Verified[typeof name]['droppedCitations']> = []
    for (const c of field.citations) {
      const source = parsed.find(s => s.sourceId === c.sourceId)
      const quote = normalise(c.quote)
      const row = source?.rows?.find(row => c.page === row.page && normalise(`${row.label} ${row.value}`) === quote)
      const textMatch = quote.length >= 30 && quote.split(' ').length >= 6
        && source?.sections.some(s => (c.page === null || c.page === s.page) && normalise(s.text).includes(quote))
      const validationRule = row ? 'complete_row' : textMatch ? 'text_quote' : null
      if (validationRule) citations.push({ ...c, validationRule })
      else droppedCitations.push({ ...c, reason: quote.length < 30 || quote.split(' ').length < 6 ? 'below_length_floor' : 'citation_not_found' })
    }
    // Formatting variants of the same citation cannot establish a document conflict.
    const distinct = new Set(citations.map(c => JSON.stringify([c.sourceId,c.page,normalise(c.quote)]))).size
    if (field.status === 'unknown') result[name] = { status: 'unknown', value: null, citations: [], droppedCitations, reason: 'not_stated' }
    else if (!citations.length || !field.value?.trim() || (field.status === 'conflicting' && distinct < 2))
      result[name] = { status: 'unknown', value: null, citations: [], droppedCitations, reason: 'citation_not_found' }
    else result[name] = { ...field, citations, droppedCitations, reason: field.status === 'conflicting' ? 'document_conflict' : 'verified_quote' }
  }
  if (onchain) {
    // A successful positive probe is evidence of a surface, never proof that transfers are unrestricted.
    const detected = Object.entries(onchain.probes).filter(([key, value]) =>
      value !== null && (key === 'paused' ? value === true : typeof value === 'string' && !/^0x0+$/.test(value))
      && ['identityRegistry','compliance','paused'].includes(key)).map(([key]) => key)
    if (detected.length) {
      const previous = result.transferRestrictions
      result.transferRestrictions = {
        status: previous.status === 'conflicting' || /\b(unrestricted|freely transferable|no (?:transfer )?restrictions)\b/i.test(previous.value ?? '') ? 'conflicting' : 'stated',
        value: `Observed onchain surfaces: ${detected.join(', ')}. Transfer eligibility is not established.${previous.value ? ` Document: ${previous.value}` : ''}`,
        droppedCitations: previous.droppedCitations,
        citations: [...previous.citations, { sourceId: onchain.source.sourceId, page: 1, quote: onchain.source.sections[0].text, validationRule: 'onchain' }],
        reason: previous.status === 'stated' && detected.every(key => new RegExp(key === 'identityRegistry' ? 'identity\\s*registry' : key === 'paused' ? 'paus' : 'compliance', 'i').test(previous.value ?? '')) && !/unrestricted|freely transferable|no (?:transfer )?restrictions/i.test(previous.value ?? '') ? 'onchain_confirmed' : 'onchain_override',
      }
    }
  }
  return result
}
