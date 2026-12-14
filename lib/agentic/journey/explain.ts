import { contextForAsset } from '../facts/review'
import { AssetVersionSchema, type AssetVersion } from '../domain'
import { ownedDisclosures } from '../launch/owned'
import { ExplanationStatementSchema, PROMPT_VERSION, journeyPrompt } from '../prompts/journey'
import { compose, type ComposerInput, type Section } from '../facts/compose'
import { reviewFactBundle, mandatory, covers } from '../facts/extract'
import { labels, factDisclosures } from '../facts/render'
import { checkFaithful, type Check } from './faithful'
import { readImpact } from '../monitor/repository'
import { notices } from '../monitor/checks'
import { checkNotices } from '../facts/notices'
import { FactSchema } from '../facts/schema'

export interface JourneyProvider {
  explain(input: {
    prompt: string
    asset: AssetVersion
    composition?: ComposerInput
  }): Promise<unknown>
}
export function journeyFixtureProvider(output: unknown): JourneyProvider {
  return {
    async explain() {
      return structuredClone(output)
    },
  }
}
type Rejection = {
  index: number
  fieldIds: string[]
  checks: (Check | 'grounding' | 'schema' | 'typed_fact' | 'framing')[]
}
type Statement = {
  factId?: string
  fieldIds: string[]
  status: 'stated' | 'unknown' | 'conflicting'
  text: string
  fallback: boolean
  sources: { fieldId: string; status: string; value: string | null }[]
}

export async function explain(
  asset: AssetVersion,
  owned: boolean,
  provider: JourneyProvider,
  intent = 'understand',
  monitor = readImpact,
) {
  if (asset.status !== 'published' || asset.issues?.some((issue) => issue.blocking))
    throw Error('asset_not_published')
  AssetVersionSchema.parse(asset)
  const findings = await monitor({
    tenantId: asset.tenantId,
    assetId: asset.assetId,
    chainId: asset.token.chainId,
  })
  const monitoringNotices = [
    ...new Set(
      findings
        .filter((f) => f.severity === 'critical' || f.kind === 'documents')
        .map(
          (f) =>
            `${notices[f.kind]}. Contact: ${f.route
              .filter((r) => r !== 'investor_notice')
              .join(' / ')}.`,
        ),
    ),
  ]
  if (findings.some((f) => f.kind === 'documents')) asset = { ...asset, factDecisions: [] }
  if (!asset.dossier) throw Error('dossier_unavailable')
  if (asset.typedFacts) {
    const verified = reviewFactBundle(asset.typedFacts, contextForAsset(asset))
    const composed = await compose(
      verified.verified.filter(
        (f) =>
          f.status !== 'unknown' ||
          !verified.verified.some(
            (other) =>
              other.status !== 'unknown' && other.type === f.type && other.field === f.field,
          ),
      ),
      intent,
      {
        compose: (composition) =>
          provider.explain({ prompt: composition.prompt, asset, composition }),
      },
    )
    const statements: Statement[] = composed.sections.flatMap((section) =>
      section.items.flatMap((item) => {
        if (!('fact' in item)) return []
        const fact = item.fact
        return [
          {
            factId: fact.factId,
            fieldIds: [fact.field],
            status: fact.status,
            text: fact.text,
            fallback: false,
            sources: fact.citations.map((c, index) => ({
              fieldId: `${c.sourceId}:${c.page ?? 'all'}:${index}`,
              status: fact.status,
              value: c.quote,
            })),
          },
        ]
      }),
    )
    const shown = verified.verified.filter((f) => statements.some((s) => s.factId === f.factId))
    const omittedStatuses = Object.entries(asset.dossier).filter(
      ([field, value]) => value.status !== 'stated' && !shown.some((f) => f.field === field),
    )
    const disclosures = [
      'Testnet only. Experimental, pre-audit software.',
      'Risk of loss, illiquidity, issuer or custody failure, stale valuations and smart-contract failure. A quote is not guaranteed settlement.',
      ...verified.missing
        .filter(
          (m) =>
            !shown.some((f) => f.status !== 'unknown' && f.type === m.type && f.field === m.field),
        )
        .map((m) => m.text),
      ...new Set(shown.flatMap(factDisclosures)),
      ...verified.conflicts.map(
        (field) =>
          `The documents disagree about ${labels[field]}; see the conflict and both source versions in review.`,
      ),
      ...(verified.agreementReview.length
        ? [
            'Some extracted facts need review because the two runs do not agree or verification failed.',
          ]
        : []),
      ...omittedStatuses.map(
        ([field, value]) =>
          `${labels[field as keyof typeof labels].replace(/^./, (c) => c.toUpperCase())}: ${
            value.status
          }. See the reviewed dossier.`,
      ),
      ...new Set(
        [...verified.dropped, ...verified.needsReview].flatMap((d) => {
          const parsed = FactSchema.safeParse(d.fact)
          if (!parsed.success) return []
          const field = parsed.data.field
          return [
            shown.some((f) => f.field === field && f.status !== 'unknown')
              ? `Another version of a fact about ${labels[field]} is awaiting review.`
              : `A fact about ${labels[field]} needs review and is not shown.`,
          ]
        }),
      ),
      ...(owned ? ownedDisclosures : []),
    ]
    if (checkNotices(shown, [...disclosures, ...statements.map((s) => s.text)]).length)
      throw Error('contradictory_explanation_notice')
    return {
      ...composed,
      monitoringNotices,
      statements,
      fullyExtractive: false,
      compositionRejections: composed.rejected,
      rejected: [...verified.dropped, ...verified.needsReview].map((d, index) => ({
        index,
        fieldIds: [d.factId],
        checks: ['typed_fact'] as Rejection['checks'],
      })),
      coverage:
        'coverage' in verified
          ? {
              ...verified.coverage,
              topics: mandatory.map((topic) => ({
                ...topic,
                shown: verified.verified.some((f) => covers(f, topic)),
                confirmedAbsent: verified.missing.some(
                  (m) => m.type === topic.type && 'reviewed' in m && m.reviewed,
                ),
              })),
            }
          : null,
      factProvenance: verified.provenance,
      factDiagnostics: {
        dropped: verified.dropped,
        needsReview: verified.needsReview,
        agreement: verified.agreementReview,
      },
      disclosures,
    }
  }
  const fields = asset.dossier
  type Id = keyof typeof fields
  const ids = Object.keys(fields) as Id[]
  const source = (id: Id) => ({ fieldId: id, status: fields[id].status, value: fields[id].value })
  const fallback = (id: Id): Statement => ({
    fieldIds: [id],
    status: fields[id].status,
    fallback: true,
    text:
      fields[id].status === 'stated'
        ? fields[id].value!
        : `${fields[id].status}${fields[id].value ? `: ${fields[id].value}` : ''}`,
    sources: [source(id)],
  })
  const raw = await provider.explain({ prompt: journeyPrompt, asset })
  const validEnvelope = Array.isArray(raw) && raw.length <= 30
  const candidates: unknown[] = validEnvelope ? raw : [null]
  const rejected: Rejection[] = []
  const accepted: Statement[] = []
  const fallbackIds = new Set<Id>()
  for (const [index, candidate] of candidates.entries()) {
    const parsed = ExplanationStatementSchema.safeParse(candidate)
    if (!parsed.success) {
      const rawIds =
        candidate &&
        typeof candidate === 'object' &&
        'fieldIds' in candidate &&
        Array.isArray(candidate.fieldIds)
          ? candidate.fieldIds
          : []
      const knownIds = rawIds.filter(
        (id): id is Id => typeof id === 'string' && Object.hasOwn(fields, id),
      )
      knownIds.forEach((id) => fallbackIds.add(id))
      rejected.push({ index, fieldIds: knownIds, checks: ['schema'] })
      continue
    }
    const statement = parsed.data
    const referenced = statement.fieldIds.filter((id): id is Id => Object.hasOwn(fields, id))
    const checks: Rejection['checks'] =
      referenced.length !== statement.fieldIds.length
        ? ['grounding']
        : checkFaithful(
            statement.plain,
            statement.status,
            referenced.map((id) => fields[id]),
          )
    if (checks.length) {
      rejected.push({ index, fieldIds: statement.fieldIds, checks })
      referenced.forEach((id) => fallbackIds.add(id))
    } else {
      accepted.push({
        fieldIds: statement.fieldIds,
        status: statement.status,
        text: statement.plain,
        fallback: false,
        sources: referenced.map(source),
      })
    }
  }
  const fullyExtractive =
    !validEnvelope || candidates.length === 0 || rejected.length > candidates.length / 2
  // Return the rejection log with the artifact, without logging model prose or documents.
  const statements = fullyExtractive
    ? ids.map(fallback)
    : [
        ...accepted.filter(
          (statement) => !statement.fieldIds.some((id) => fallbackIds.has(id as Id)),
        ),
        ...ids
          .filter(
            (id) =>
              fallbackIds.has(id) || !accepted.some((statement) => statement.fieldIds.includes(id)),
          )
          .map(fallback),
      ]
  const disclosures = [
    'Testnet only. Experimental, pre-audit software.',
    'Risk of loss, illiquidity, issuer or custody failure, stale valuations and smart-contract failure. A quote is not guaranteed settlement.',
    ...Object.entries(fields)
      .filter(([, field]) => field.status !== 'stated')
      .map(([id, field]) => `${id}: ${field.status}.`),
    ...(owned ? ownedDisclosures : []),
  ]
  return {
    promptVersion: PROMPT_VERSION,
    monitoringNotices,
    statements,
    disclosures,
    rejected,
    fullyExtractive,
    sections: undefined as Section[] | undefined,
  }
}
