import { readFile } from 'node:fs/promises'
import { decisionInputs } from '../../../evals/agentic/facts/decisions'
import { replayDossier, recordings } from '../demo/dossier'
import { automaticReview } from '../facts/extract'
import { applyDecisions, type Decision } from '../facts/review'
import { renderFact } from '../facts/render'
import { agenticChains } from '../chains'
import { marketAdmissions } from '../admissions'
import { writeBundle, BundleSchema, type Bundle } from './bundle'

/** Recorded reviewer decisions and publication are explicitly test data, never live approvals. */
export async function buildBundle(dir: string) {
  const { asset } = await replayDossier(Math.floor(Date.now() / 1000))
  const decisions: { label: string; assets: Record<string, Decision[]> } = JSON.parse(await readFile(`${recordings}/decisions.json`, 'utf8'))
  const recordedDocuments = (await decisionInputs([`${recordings}/run-a`, `${recordings}/run-b`])).map(input => {
    const reviewed = applyDecisions(input.bundle, { ...input.context, decisions: decisions.assets[input.id] ?? [] }, automaticReview(input.bundle))
    return { assetId: input.id, publication: 'documents_only_not_a_published_token', identityBlocked: input.context.identityBlocked,
      bundle: input.bundle, decisions: decisions.assets[input.id] ?? [], sentences: reviewed.verified.map(renderFact), coverage: reviewed.coverage }
  })
  const bundle: Bundle = { label: `${decisions.label}; fixture PAXG publication on Base; other records are documents only, without verified execution identities.`,
    assets: [{ name: 'Pax Gold', symbol: 'PAXG', asset }], recordedDocuments,
    chains: Object.values(agenticChains).map(({ chainId, rpcUrl, marketTrust }) => ({ chainId, rpcUrl, marketTrust })),
    admissions: Object.values(marketAdmissions).flat() }
  await writeBundle(dir, bundle)
  return BundleSchema.parse(bundle)
}
