import { readSourceFile as readFile } from '../source-cache'
import assert from 'node:assert/strict'

const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
import { SourceSchema, sha256 } from '../sources'
import { fixtureProvider } from '../modelGateway'
import { verify } from '../dossier/verify'
import { documentIdentity } from '../dossier/identity'
import { automaticReview } from '../facts/extract'
import { FactBundleSchema } from '../facts/schema'
import {
  buildQueue,
  validateDecision,
  applyDecisions,
  type Decision,
  type ReviewContext,
} from '../facts/review'
import { renderFact } from '../facts/render'
import { AssetVersionSchema } from '../domain'
import { landPackage } from '../../../evals/agentic/launch/land-note'
import { OwnedLaunchPackageSchema } from '../launch/types'
import { check } from '../monitor/checks'

export const standInLabel = 'STAND-IN — not MIFT1'
export const martelDisclosures = [
  'This is a synthetic STAND-IN — not MIFT1; no real issuer token is deployed or traded.',
  'The preliminary circular describes LLC membership units, not direct property ownership.',
  'The Units are not redeemable. Pool-share withdrawal in this demo is not issuer redemption.',
  'Managing Members may refuse transfers; subscription onboarding requires a whitelist, KYC/AML and accreditation information.',
  'The investor pays a perpetual 10% resale royalty; the stand-in does not implement that royalty.',
  'Valuations are generally quarterly and manager-valued; independent appraisal is optional. The fixed offering price was not appraisal-based.',
  'The Company pays 1% acquisition, 1% annual asset management and 1% disposition fees on the stated investment bases; these are not pool transaction fees.',
] as const
export const fixtureContext = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  assetId: 'martelinvest-document',
  version: 1,
}
export async function replayMartelinvest() {
  const manifest = await readJson('evals/agentic/dossier/sources/manifest.json')
  for (const id of ['martelinvest', 'martelinvest-v1'])
    for (const ext of ['html', 'json']) {
      assert.equal(
        sha256(await readFile(`evals/agentic/dossier/sources/${id}.${ext}`)),
        manifest.files[`${id}.${ext}`],
        'snapshot_hash_mismatch',
      )
    }
  const source = SourceSchema.parse(
    await readJson('evals/agentic/dossier/sources/martelinvest.json'),
  )
  const key = await readJson('evals/agentic/facts/martelinvest-key.json')
  const raw = (await readJson('evals/agentic/dossier/fixtures.json')).martelinvest
  const output = await fixtureProvider(raw).extract([source])
  const dossier = verify(output.output, [source])
  assert.equal(dossier.redemption.status, 'stated')
  const identity = documentIdentity([source])
  assert.equal(identity.status, 'unverified')
  const bundle = FactBundleSchema.parse({ schemaVersion: 3, facts: key.facts, sources: [source] })
  const { decisions, reviewed } = reviewMartelFixtures(bundle, fixtureContext)
  assert.equal(reviewed.verified.length, key.facts.length)
  return {
    source,
    dossier,
    identity,
    bundle,
    decisions,
    reviewed,
    shown: reviewed.verified.map(renderFact),
    uncertainties: key.uncertainties,
  }
}
function reviewMartelFixtures(
  bundle: import('../facts/schema').FactBundle,
  context: ReviewContext,
) {
  context = { ...context, conflictFields: [] }
  const decisions: Decision[] = []
  for (const item of buildQueue(bundle, context)) {
    if (item.missing) continue
    const candidate = item.runA[0]
    assert(!candidate.blocked, `${candidate.fact?.factId}: ${candidate.blocked}`)
    const valid = validateDecision(
      bundle,
      { ...context, decisions },
      {
        fingerprint: item.fingerprint,
        decision: 'approve',
        reason: 'T13 answer-key-backed fixture decision; not a real reviewer approval.',
      },
    )
    decisions.push({
      tenantId: context.tenantId,
      assetId: context.assetId,
      version: context.version,
      ...valid,
      reviewer: `0x${'1'.repeat(40)}`,
      createdAt: bundle.sources[0].fetchedAt,
      timeToDecisionMs: 0,
    })
  }
  const reviewed = applyDecisions(bundle, { ...context, decisions }, automaticReview(bundle))
  assert.equal(reviewed.flags.length, 0, JSON.stringify(reviewed.flags))
  return { decisions, reviewed }
}
export function martelPackage(
  replay: Awaited<ReturnType<typeof replayMartelinvest>>,
  token: string,
  checker: string,
  now: number,
) {
  const reportText = `${standInLabel}. Synthetic price 50 USDC, not a current MartelInvest appraisal. 90-day cadence approximates the filing's generally quarterly manager valuation. 100-day age and 7-day exit grace are demo policy, not issuer commitments.`
  const reportHash = sha256(reportText)
  const p = OwnedLaunchPackageSchema.parse({
    ...landPackage,
    asset: { ...landPackage.asset, address: token },
    permissions: { ...landPackage.permissions, propertyToken: token, allowlistChecker: checker },
    hookConfig: {
      ...landPackage.hookConfig,
      maxAppraisalAge: 100 * 86400,
      oracleGraceSecs: 7 * 86400,
    },
    initialAppraisal: {
      priceQuoteAtomic: '50000000',
      observedAt: now,
      reportHash,
      reportEvidenceId: 'stand-in-policy',
    },
    exitMode: 'secondary_only',
  })
  const stamp = {
    reviewerId: 'T13 fixture reviewer; not issuer approval',
    reviewedAt: new Date(now * 1000).toISOString(),
  }
  const policy = {
    kind: 'appraisal',
    valuationCadenceSecs: 90 * 86400,
    exitProcessingSecs: null,
    volatilityClass: 'medium',
    allowlistChecker: checker,
    reportEvidenceId: 'stand-in-policy',
    priceQuoteAtomic: p.initialAppraisal.priceQuoteAtomic,
  }
  const policySource = {
    sourceId: 'stand-in-policy',
    contentHash: reportHash,
    fetchedAt: stamp.reviewedAt,
    url: 'https://evidence.invalid/T13/stand-in-policy',
    sections: [{ page: 1, text: reportText }],
  }
  const field = (value: string) => ({
    status: 'stated' as const,
    value,
    citations: [{ sourceId: policySource.sourceId, page: 1, quote: reportText }],
    reason: 'verified_quote' as const,
  })
  const asset = AssetVersionSchema.parse({
    ...fixtureContext,
    assetId: 'martelinvest-stand-in',
    instrument: 'synthetic',
    status: 'published',
    token: p.asset,
    review: stamp,
    evidence: [replay.source, policySource].map((s) => ({
      evidenceId: s.sourceId,
      sourceId: s.sourceId,
      contentHash: s.contentHash,
      locator: s.url,
      observedAt: s.fetchedAt,
      expiresAt: new Date((now + 366 * 86400) * 1000).toISOString(),
      visibility: 'public',
      review: stamp,
    })),
    facts: Object.fromEntries(
      ['claim', 'backing', 'eligibility', 'redemption'].map((k) => [
        k,
        {
          summary: `${standInLabel}: ${replay.dossier[k as 'claim'].value}`,
          evidenceIds: [replay.source.sourceId, policySource.sourceId],
        },
      ]),
    ),
    dossier: {
      ...replay.dossier,
      transferRestrictions: field('permissioned'),
      markOrNavSource: field(JSON.stringify(policy)),
      redemption: { ...replay.dossier.redemption, value: 'not_redeemable' },
    },
    typedFacts: replay.bundle,
    factDecisions: reviewMartelFixtures(replay.bundle, {
      ...fixtureContext,
      assetId: 'martelinvest-stand-in',
    }).decisions,
  })
  return { package: p, asset, reportText, disclosures: martelDisclosures, label: standInLabel }
}
export async function changedMartelDocument(
  replay: Awaited<ReturnType<typeof replayMartelinvest>>,
  chainId: number,
  blockNumber: string,
  observedAt: number,
) {
  const older = SourceSchema.parse(
    await readJson('evals/agentic/dossier/sources/martelinvest-v1.json'),
  )
  // Same logical document, different immutable bytes. Do not synthesize a changed sentence or re-date evidence.
  const bundle = { ...replay.bundle, sources: [{ ...older, sourceId: replay.source.sourceId }] }
  const reviewed = applyDecisions(
    bundle,
    { ...fixtureContext, conflictFields: [], decisions: replay.decisions },
    automaticReview(bundle),
  )
  assert.equal(reviewed.flags.length, replay.decisions.length)
  assert(reviewed.flags.every((f) => f.reason.startsWith('needs_re_review')))
  const findings = check({
    kind: 'documents',
    chainId,
    blockNumber,
    observedAt,
    subject: { type: 'asset', id: fixtureContext.assetId, assetId: fixtureContext.assetId },
    values: {
      changed: [
        {
          sourceId: replay.source.sourceId,
          before: replay.source.contentHash,
          after: older.contentHash,
        },
      ],
    },
  })
  assert(findings[0].route.includes('reviewer'))
  return {
    findings,
    flags: reviewed.flags,
    approvedFactsAfterChange: reviewed.verified.filter(
      (f) => reviewed.provenance[f.factId]?.kind === 'reviewer',
    ).length,
  }
}
