import { canonicalJson } from '../canonical'
import assert from 'node:assert/strict'
import { decisionInputs } from '../../../evals/agentic/facts/decisions'
import { launchPackage, rationale } from '../../../evals/agentic/launch/fixtures'
import { fixtureProvider, launchFixtureProvider } from '../modelGateway'
import { verify } from '../dossier/verify'
import { mapDraft } from '../dossier/map'
import { AssetVersionSchema } from '../domain'
import { automaticReview } from '../facts/extract'
import { applyDecisions, type Decision } from '../facts/review'
import { renderFact } from '../facts/render'
import { proposeLaunch } from '../launch/propose'
import type { LaunchFacts } from '../launch/facts'
import { validateLaunch } from '../launch/validate'
import { sha256 } from '../sources'
import { chainIds } from '../chains'
import { readJson } from './runtime'

export const recordings = 'evals/agentic/facts/recorded/2026-12-11-extraction-v3'
export async function replayDossier(now: number) {
  const input = (await decisionInputs([`${recordings}/run-a`, `${recordings}/run-b`])).find(
    (i) => i.id === 'paxg',
  )!
  const recorded = await readJson(`${recordings}/decisions.json`)
  assert.match(recorded.label, /test data/)
  const decisions: Decision[] = recorded.assets.paxg
  const reviewed = applyDecisions(
    input.bundle,
    { ...input.context, decisions },
    automaticReview(input.bundle),
  )
  assert(
    reviewed.flags.every((f) => f.reason.startsWith('needs_re_review')),
    JSON.stringify(reviewed.flags),
  )
  assert(reviewed.verified.length > 0)
  const chainEvidence = await readJson('evals/agentic/dossier/sources/paxg.onchain.json')
  const raw = await readJson(
    'evals/agentic/dossier/recorded/2026-12-10-claude-opus-5-5-subscription/paxg.json',
  )
  const extracted = await fixtureProvider(raw).extract(input.sources)
  const verified = verify(extracted.output, input.sources, chainEvidence)
  const draft = mapDraft({
    ...input.context,
    instrument: 'allocated_asset',
    verified,
    sources: input.sources,
    onchain: chainEvidence,
    expiresAt: new Date((now + 3600) * 1000).toISOString(),
  })
  const stamp = {
    reviewerId: 'T10 fixture reviewer (not a live approval)',
    reviewedAt: new Date(now * 1000).toISOString(),
  }
  // Preserve the recorded Ethereum observation as provenance. Base identity is independently read before deployment.
  const policy = {
    sourceId: 'demo-launch-policy',
    url: 'https://evidence.invalid/T10/fixture-policy',
    fetchedAt: stamp.reviewedAt,
    sections: [{ page: 1, text: 'freely_transferable; PAXG_USD_24_7; 24/7' }],
    contentHash: sha256('freely_transferable; PAXG_USD_24_7; 24/7'),
  }
  const dossier = { ...verified }
  for (const [field, value] of Object.entries({
    transferRestrictions: 'freely_transferable',
    markOrNavSource: 'PAXG_USD_24_7',
    marketHours: '24/7',
  })) {
    Object.assign(dossier, {
      [field]: {
        status: 'stated',
        value,
        citations: [{ sourceId: policy.sourceId, page: 1, quote: value }],
        reason: 'verified_quote',
      },
    })
  }
  const asset = AssetVersionSchema.parse({
    ...draft,
    token: launchPackage.asset,
    status: 'published',
    review: stamp,
    dossier,
    evidence: [
      ...draft.evidence.map((e) => ({ ...e, review: stamp })),
      {
        evidenceId: policy.sourceId,
        sourceId: policy.sourceId,
        contentHash: policy.contentHash,
        locator: policy.url,
        observedAt: policy.fetchedAt,
        expiresAt: new Date((now + 3600) * 1000).toISOString(),
        visibility: 'public',
        review: stamp,
      },
    ],
    typedFacts: input.bundle,
    factDecisions: decisions,
  })
  return {
    asset,
    localAsset: AssetVersionSchema.parse({
      ...asset,
      token: { ...asset.token, chainId: chainIds.localFork },
    }),
    evidence: {
      label: recorded.label,
      sourceChain: chainEvidence.chainId,
      executionIdentity: launchPackage.asset,
      qualification:
        'Recorded Ethereum dossier replay, Base identity verified separately. Publication and launch-policy review are local fixtures. Recorded decision timestamps are preserved; chain execution uses the historical fork clock.',
      shown: reviewed.verified.map(renderFact),
      coverage: reviewed.coverage,
      missing: reviewed.missing,
      withheld: reviewed.queue
        .filter((q) => !q.decision && !q.superseded)
        .map((q) => ({ reason: q.reason, explanation: q.explanation })),
      decisions,
      staleDecisions: reviewed.flags,
      originalDossier: verified,
      launchPolicy: policy,
    },
  }
}
export async function launch(
  dossier: Awaited<ReturnType<typeof replayDossier>>['asset'],
  facts: LaunchFacts,
  now: number,
) {
  const result = await proposeLaunch(
    dossier,
    facts,
    launchFixtureProvider({ package: launchPackage, rationale }),
    now,
  )
  assert(result.ok, JSON.stringify(result.reasons))
  assert.equal(launchPackage.mark.maxAge, 90000)
  const weekend = validateLaunch(
    { ...launchPackage, mark: { ...launchPackage.mark, choice: 'XAU_USD_MARKET_HOURS' } },
    dossier,
    facts,
    now,
  )
  assert(weekend.reasons.includes('xau_market_hours_unsupported'))
  return {
    package: launchPackage,
    validation: result,
    reviewerApproval: {
      reviewer: 'T10 fixture reviewer',
      kind: 'test data',
      packageDigest: sha256(canonicalJson(launchPackage)),
      approvedAt: new Date(now * 1000).toISOString(),
    },
    weekendRule: weekend.reasons,
  }
}
