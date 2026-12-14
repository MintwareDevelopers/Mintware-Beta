import { readSourceFile as readFile } from '../source-cache'

import { dossier, facts, launchPackage, now } from '../../../evals/agentic/launch/fixtures'
import {
  landDossier,
  landFacts,
  landPackage,
  reportText,
} from '../../../evals/agentic/launch/land-note'
import { SourceSchema, sha256, type Source } from '../sources'
import { ExtractionSchema, fieldNames } from '../dossier/schema'
import { FactBundleSchema } from '../facts/schema'
import type { OnchainEvidence } from '../onchain'
import type { BuildEvidence } from './build'
import { AssetIntakeSchema, type Answer, type AssetIntake } from './types'
const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
export const fixtureAssets = [
  'paxg',
  'synthetic-land-note',
  'synthetic-wrapper',
  'martelinvest',
  'lookalike-gold',
] as const
/** Explicit offline catalog. Historical fixtures are never represented as current issuer/on-chain evidence. */
export async function loadFixture(assetId: string, answers?: Answer[]): Promise<{intake: AssetIntake; evidence: BuildEvidence}> {
  if (!(fixtureAssets as readonly string[]).includes(assetId)) throw Error('unknown_fixture_asset')
  if (assetId === 'synthetic-wrapper') {
    const fixture = await (await import('./wrapper-fixtures')).wrapperFixture()
    fixture.intake.answers = answers
    return fixture
  }
  if (assetId === 'martelinvest') {
    const source = SourceSchema.parse(await json('evals/agentic/dossier/sources/martelinvest.json'))
    const key = await json('evals/agentic/facts/martelinvest-key.json')
    const extraction = ExtractionSchema.parse(
      (await json('evals/agentic/dossier/fixtures.json')).martelinvest,
    )
    const bundle = FactBundleSchema.parse({ schemaVersion: 3, facts: key.facts, sources: [source] })
    const intake = AssetIntakeSchema.parse({
      assetId,
      chainId: 84532,
      tokenAddresses: [],
      documents: [{ sourceId: source.sourceId, contentHash: source.contentHash }],
      answers,
    })
    const evidence: BuildEvidence = {
      sources: [source],
      bundle,
      extraction,
      now,
      fixture: true,
      knownImplementations: [],
    }
    return { intake, evidence }
  }
  const land = assetId === 'synthetic-land-note'
  const d = structuredClone(land ? landDossier : dossier)
  const proposal = structuredClone(land ? landPackage : launchPackage)
  // T3/T4 policy vocabulary is a saved synthetic policy, not a new extraction prompt.
  const text = `SYNTHETIC T17 replay of T3/T4 policy fixtures. Token contract: ${
    d.token.address
  }. Decimals: ${d.token.decimals}. ${
    land
      ? reportText
      : 'PAXG Base identity from T3 pinned observations; freely_transferable means no ordinary holder allowlist.'
  }`
  const policyText = fieldNames
    .map((name) => `${name}: ${d.dossier![name].value ?? 'unknown'}`)
    .join('\n')
  const source: Source = {
    sourceId: 'onboarding-fixture-policy',
    url: 'https://evidence.invalid/T17/policy',
    fetchedAt: d.evidence[0].observedAt,
    contentHash: sha256(text + policyText),
    sections: [{ page: 1, text: `${text}\n${policyText}` }],
    rows: fieldNames.map((name) => ({
      page: 1,
      label: name,
      value: d.dossier![name].value ?? 'unknown',
    })),
  }
  const extraction = ExtractionSchema.parse(
    Object.fromEntries(
      fieldNames.map((name) => [
        name,
        {
          status: d.dossier![name].status,
          value: d.dossier![name].value,
          citations:
            d.dossier![name].status === 'unknown'
              ? []
              : [
                  {
                    sourceId: source.sourceId,
                    page: 1,
                    quote: `${name} ${d.dossier![name].value}`,
                  },
                ],
        },
      ]),
    ),
  )
  const token =
    assetId === 'lookalike-gold' ? '0x3333333333333333333333333333333333333333' : d.token.address
  const chainSource: Source = {
    sourceId: 'onboarding-fixture-chain',
    url: 'https://evidence.invalid/T17/onchain',
    fetchedAt: source.fetchedAt,
    contentHash: sha256(token),
    sections: [
      { page: 1, text: `Fixture on-chain identity ${token}; decimals ${d.token.decimals}.` },
    ],
  }
  const onchain: OnchainEvidence = {
    chainId: d.token.chainId,
    address: token as `0x${string}`,
    blockNumber: (land ? landFacts : facts).block,
    observedAt: source.fetchedAt,
    name: land ? 'Synthetic land note' : 'Pax Gold',
    symbol: land ? 'LAND' : 'PAXG',
    decimals: d.token.decimals,
    totalSupply: null,
    probes: { implementation: '0x' + '0'.repeat(64) },
    source: chainSource,
  }
  const bundle = land
    ? FactBundleSchema.parse({
        sources: [source],
        facts: [
          {
            factId: 'land-backing',
            field: 'backing',
            type: 'backing_asset',
            status: 'stated',
            value: { description: 'Synthetic land collateral' },
            citations: [
              { sourceId: source.sourceId, page: 1, quote: 'backing Synthetic land collateral' },
            ],
          },
        ],
      })
    : FactBundleSchema.parse({
        sources: [source],
        facts: [
          {
            factId: 'paxg-standard-unknown',
            field: 'claim',
            type: 'token_standard',
            status: 'unknown',
            value: null,
            citations: [],
          },
        ],
      })
  // Include the actual recorded typed PAXG facts and document snapshot as additional provenance.
  const sources = [source]
  if (!land) {
    const real = SourceSchema.parse(await json('evals/agentic/dossier/sources/paxg.json'))
    const raw = await json('evals/agentic/facts/recorded/2026-12-11-extraction-v3/run-a/paxg.json')
    sources.push(real)
    bundle.sources.push(real)
    const parsed = FactBundleSchema.safeParse({ sources, facts: raw.facts })
    if (parsed.success) bundle.facts = parsed.data.facts
  }
  const intake = AssetIntakeSchema.parse({
    assetId,
    chainId: d.token.chainId,
    tokenAddresses: [token],
    documents: sources.map(({ sourceId, contentHash }) => ({ sourceId, contentHash })),
    answers,
  })
  const evidence: BuildEvidence = {
    sources,
    bundle,
    extraction,
    onchain,
    dossier: d,
    proposal,
    launchFacts: structuredClone(land ? landFacts : facts),
    now,
    fixture: true,
    knownImplementations: [],
  }
  return { intake, evidence }
}
