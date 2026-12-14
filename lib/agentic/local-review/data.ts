import { readSourceFile as readFile } from '../source-cache'
import assert from 'node:assert/strict'

import { AssetVersionSchema } from '../domain'
import { SourceSchema, sha256 } from '../sources'
import { prepareFactSources } from '../facts/chrome'
import { FactBundleSchema } from '../facts/schema'
import { mandatory, covers } from '../facts/extract'
import type { createFactRepository } from '../facts/repository'
import { renderFact } from '../facts/render'
import { chainIds } from '../chains'
import { localScope } from './session'

export const recordingDirectory = 'evals/agentic/facts/recorded/2026-12-11-extraction-real'
const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
export async function localReviewAsset() {
  const manifest = await read('evals/agentic/dossier/sources/manifest.json')
  for (const name of ['martelinvest.html', 'martelinvest.json']) {
    assert.equal(sha256(await readFile(`evals/agentic/dossier/sources/${name}`)), manifest.files[name], 'snapshot_hash_mismatch')
  }
  const source = SourceSchema.parse(await read('evals/agentic/dossier/sources/martelinvest.json'))
  const [runA, runB] = await Promise.all(['runA', 'runB'].map(run => read(`${recordingDirectory}/${run}/martelinvest.json`)))
  // Match the recorded decision replay bundle exactly, without reading an answer key or fixture decisions.
  const bundle = FactBundleSchema.parse({ schemaVersion: 2, sources: prepareFactSources([source]),
    facts: [{ factId: 'placeholder', field: 'claim', type: 'holder_right', status: 'unknown', value: null, citations: [] }],
    extraction: { promptVersion: 'facts-extract-v3', runA, runB } })
  return AssetVersionSchema.parse({ ...localScope, status: 'draft', instrument: 'unknown', review: null,
    // Required schema slot only. NOT an extracted address, NOT MIFT1, never published or used for a transaction.
    token: { chainId: chainIds.localFork, address: '0x0000000000000000000000000000000000000001', decimals: 0 },
    facts: Object.fromEntries(['claim', 'backing', 'eligibility', 'redemption'].map(field => [field,
      { summary: 'Unreviewed document extraction. Token identity is unverified; local schema placeholder only.', evidenceIds: [source.sourceId] }])),
    evidence: [{ evidenceId: source.sourceId, sourceId: source.sourceId, contentHash: source.contentHash, locator: source.url,
      observedAt: source.fetchedAt, expiresAt: new Date(Date.parse(source.fetchedAt) + 86400000).toISOString(), visibility: 'public', review: null }],
    typedFacts: bundle,
  })
}
// Format the repository result; never rebuild an asset or replay decisions for export.
export function reviewExport(result: Awaited<ReturnType<ReturnType<typeof createFactRepository>['queue']>>) {
  const decisions = result.history
  const dates = decisions.map(d => Date.parse(d.createdAt))
  const byKind = Object.fromEntries(['approve', 'edit', 'reject', 'pick', 'add', 'confirm_absent'].map(kind => [kind, decisions.filter(d => d.decision === kind).length]))
  return {
    decisions: { label: 'Local human review — test data, not production approval.', assets: { [localScope.assetId]: decisions } },
    summary: { scope: localScope, decisionsByKind: byKind, firstDecisionAt: dates.length ? new Date(Math.min(...dates)).toISOString() : null,
      lastDecisionAt: dates.length ? new Date(Math.max(...dates)).toISOString() : null,
      elapsedMs: dates.length ? Math.max(...dates) - Math.min(...dates) : null,
      coverage: result.coverage, requiredItems: mandatory.map(item => ({ ...item, shown: result.verified.some(f => covers(f, item)),
        confirmedAbsent: result.missing.some(m => m.type === item.type && m.reviewed) })),
      documentsStale: result.documentsStale, flags: result.flags, investorSentences: result.verified.map(f => renderFact(f).text),
      disclosures: [...new Set(result.verified.flatMap(f => renderFact(f).disclosures))],
      tokenIdentity: 'Unverified. Local document-review draft only; no MIFT1 contract address is asserted.' },
  }
}
