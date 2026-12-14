import type { z } from 'zod/v4'
import type { Source } from '../sources'
import type { FactCitationSchema, SpanSchema, Fact } from './schema'

type Citation = z.infer<typeof FactCitationSchema>
type Span = z.infer<typeof SpanSchema>
// Offsets are UTF-16, end-exclusive, into this stable projection of the saved JSON.
// Rows are appended verbatim as label + space + value, including rows absent from section text.
export function sourceParts(source: Source) {
  let offset = 0
  return [...source.sections.map(s => ({ ...s, row: false })),
    ...(source.rows ?? []).map(r => ({ page: r.page, text: `${r.label} ${r.value}`, row: true }))]
    .map(part => { const start = offset; offset += part.text.length + 1; return { ...part, start } })
}
export const snapshotText = (source: Source) => sourceParts(source).map(p => p.text).join('\n')
function normalizedMap(text: string) {
  let normalized = ''
  const starts: number[] = [], ends: number[] = []
  for (let i = 0; i < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(i)!)
    const end = i + char.length
    const mapped = char.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'").replace(/[‐‑–—]/g, '-').replace(/\s/gu, ' ')
    for (const c of mapped) {
      if (c === ' ' && normalized.endsWith(' ')) { ends[ends.length - 1] = end; continue }
      normalized += c
      for (let n = 0; n < c.length; n++) { starts.push(i); ends.push(end) }
    }
    i = end
  }
  return { text: normalized, starts, ends }
}
// Reuse immutable text projections while anchoring many facts from long filings.
const projections = new Map<string, { map: ReturnType<typeof normalizedMap>; sentences: { index: number; segment: string }[] }>()
function projection(text: string) {
  let cached = projections.get(text)
  if (!cached) {
    if (projections.size >= 32) projections.delete(projections.keys().next().value!)
    cached = { map: normalizedMap(text), sentences: [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)] }
    projections.set(text, cached)
  }
  return cached
}
export const normalize = (text: string) => normalizedMap(text).text.trim()
const sameSpan = (a: Span, b: Span) => a.sourceId === b.sourceId && a.start === b.start && a.end === b.end

/** Code computes the containing sentence(s), never trusts a model-supplied short scope. */
export function anchorCitation(citation: Citation, sources: Source[]): Citation {
  const source = sources.find(s => s.sourceId === citation.sourceId)
  if (!source) throw Error('citation_not_verified')
  const needle = normalize(citation.quote)
  const parts = sourceParts(source)
  const matches: Citation[] = []
  // Prefer complete rows; their scope is exactly the whole row.
  const rows = parts.filter(p => p.row && p.page === citation.page && normalize(p.text) === needle)
  for (const part of rows.length ? rows : parts.filter(p => !p.row && (citation.page === null || p.page === citation.page))) {
    if (!part.row && (needle.length < 30 || needle.split(' ').length < 6)) continue
    const { map, sentences } = projection(part.text)
    let at = map.text.indexOf(needle)
    while (at >= 0) {
      const start = map.starts[at], end = map.ends[at + needle.length - 1]
      let scopeStart = start, scopeEnd = end
      if (part.row) { scopeStart = 0; scopeEnd = part.text.length }
      else {
        for (const sentence of sentences) {
          const last = sentence.index + sentence.segment.trimEnd().length
          if (sentence.index <= start && last > start) scopeStart = sentence.index
          if (sentence.index < end && last >= end) scopeEnd = last
        }
      }
      const span = { sourceId: source.sourceId, start: part.start + start, end: part.start + end }
      const scope = { sourceId: source.sourceId, start: part.start + scopeStart, end: part.start + scopeEnd }
      matches.push({ ...citation, span, scope, normalized: part.text.slice(start, end) !== citation.quote })
      at = map.text.indexOf(needle, at + 1)
    }
  }
  const matching = citation.span ? matches.filter(m => sameSpan(m.span!, citation.span!)) : matches
  if (!matching.length) throw Error('citation_not_verified')
  // Repeated passages with different surrounding conditions require an explicit location.
  if (!citation.span && new Set(matching.map(m => normalize(snapshotText(source).slice(m.scope!.start, m.scope!.end)))).size > 1) throw Error('scope_ambiguous')
  const result = matching[0]
  if (citation.scope && !sameSpan(citation.scope, result.scope!)) throw Error('scope_mismatch')
  if (citation.normalized !== undefined && citation.normalized !== result.normalized) throw Error('normalization_mismatch')
  return result
}
export function anchorFact(fact: Fact, sources: Source[]): Fact {
  const result = structuredClone(fact)
  const anchor = (side: { citations: Citation[]; scope?: Span }) => {
    side.citations = side.citations.map(c => anchorCitation(c, sources))
    const scope = side.citations[0]?.scope
    if (side.scope && (!scope || !sameSpan(side.scope, scope))) throw Error('scope_mismatch')
    if (scope) side.scope = scope
  }
  if (result.status !== 'conflicting' || result.citations.length) anchor(result)
  if (result.status === 'conflicting') {
    result.sides.forEach(anchor)
    const scope = result.sides[0].scope
    if (result.scope && scope && !sameSpan(result.scope, scope)) throw Error('scope_mismatch')
    if (!result.scope) result.scope = scope
  }
  return result
}
