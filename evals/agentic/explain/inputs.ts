import { readSourceFile as readFile } from '../../../lib/agentic/source-cache'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { AssetVersionSchema } from '../../../lib/agentic/domain'
import { verify } from '../../../lib/agentic/dossier/verify'
import { SourceSchema, sha256 } from '../../../lib/agentic/sources'
import { explanationJsonSchema, journeyPrompt, PROMPT_VERSION } from '../../../lib/agentic/prompts/journey'

const root = fileURLToPath(new URL('../dossier/', import.meta.url))
const recorded = 'recorded/2026-12-10-claude-opus-5-5-subscription'
const read = async (path: string) => JSON.parse(await readFile(join(root, path), 'utf8'))

/** In-memory publication envelopes for explanation testing only. No DB publication,
 * admission or identity override: even the blocked lookalike is explanation-only data. */
export async function inputs() {
  const golden: { id: string; chainId: number; sources: string[]; onchain: string | null; blocked?: boolean; fixtureOnly?: boolean }[] = await read('golden.json')
  const manifest = await read('sources/manifest.json')
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (sha256(await readFile(join(root, 'sources', name))) !== hash) throw Error(`snapshot_hash_mismatch:${name}`)
  }
  return Promise.all(golden.filter(item => !item.fixtureOnly).map(async item => {
    const raw = await read(`${recorded}/${item.id}.json`)
    const sources = await Promise.all(item.sources.map(async id => SourceSchema.parse(await read(`sources/${id}.json`))))
    const onchain = item.onchain ? await read(`sources/${item.onchain}`) : undefined
    const dossier = verify(raw, sources, onchain)
    const stamp = { reviewerId: 'explanation-eval-fixture-not-a-real-review', reviewedAt: new Date(Math.max(...sources.map(source => Date.parse(source.fetchedAt)), onchain ? Date.parse(onchain.source.fetchedAt) : 0)).toISOString() }
    const evidence = [...sources, ...(onchain ? [onchain.source] : [])].map((source, index) => ({
      evidenceId: `source-${index}`, sourceId: source.sourceId, contentHash: source.contentHash,
      locator: source.url, observedAt: source.fetchedAt, expiresAt: '2027-12-10T12:00:00Z', visibility: 'public', review: stamp,
    }))
    const asset = AssetVersionSchema.parse({
      assetId: item.id, tenantId: 'offline-explanation-eval', version: 1, status: 'published', instrument: 'synthetic',
      token: { chainId: item.chainId, address: '0x1111111111111111111111111111111111111111', decimals: 18 },
      facts: Object.fromEntries(['claim', 'backing', 'eligibility', 'redemption'].map(id => [id, { summary: `Explanation-only ${id}`, evidenceIds: evidence.map(e => e.evidenceId) }])),
      evidence, review: stamp, dossier,
    })
    return { id: item.id, asset, identityBlockedInDossierEval: !!item.blocked }
  }))
}

export async function buildBundles(directory: string) {
  await mkdir(directory, { recursive: true })
  const assets = await inputs()
  for (const input of assets) {
    await writeFile(join(directory, `${input.id}.json`), JSON.stringify({
      promptVersion: PROMPT_VERSION, prompt: journeyPrompt, schema: explanationJsonSchema,
      qualification: 'Offline synthetic publication envelope; not published to a repository and not eligible for transactions. Token address is a placeholder.',
      ...input,
    }, null, 2), { flag: 'wx' })
  }
  return { files: assets.length, directory }
}
