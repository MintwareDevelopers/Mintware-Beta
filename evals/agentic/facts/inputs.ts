import { readSourceFile as readFile } from '../../../lib/agentic/source-cache'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inputs as dossierInputs } from '../explain/inputs'
import { FactBundleSchema } from '../../../lib/agentic/facts/schema'
import { verifyFacts } from '../../../lib/agentic/facts/verify'
import { renderFact } from '../../../lib/agentic/facts/render'
import { compositionJsonSchema } from '../../../lib/agentic/facts/compose'
import { composerPrompt, COMPOSER_PROMPT_VERSION } from '../../../lib/agentic/prompts/journey'
import { AssetVersionSchema } from '../../../lib/agentic/domain'

export async function inputs() {
  const fixture = JSON.parse(await readFile(new URL('./hand-authored.json', import.meta.url), 'utf8'))
  const dossiers = await dossierInputs() // Also validates every saved-source manifest hash.
  return Promise.all(['paxg', 'usdy', 'buidl'].map(async id => {
    const source = JSON.parse(await readFile(new URL(`../dossier/sources/${id}.json`, import.meta.url), 'utf8'))
    const typedFacts = FactBundleSchema.parse({ facts: fixture.assets[id], sources: [source] })
    const result = verifyFacts(typedFacts.facts, typedFacts.sources)
    if (result.dropped.length || result.needsReview.length) throw Error(`${id}: ${JSON.stringify(result)}`)
    const asset = AssetVersionSchema.parse({ ...dossiers.find(d => d.id === id)!.asset, typedFacts })
    const output = { sections: [{ heading: 'Overview', items: result.verified.map(f => f.factId) }] }
    return { id, asset, output, intent: 'deposit', qualification: fixture.qualification }
  }))
}
export async function buildBundles(directory: string) {
  await mkdir(directory, { recursive: true })
  for (const input of await inputs()) {
    await writeFile(join(directory, `${input.id}.json`), JSON.stringify({
      promptVersion: COMPOSER_PROMPT_VERSION, prompt: composerPrompt, schema: compositionJsonSchema,
      qualification: input.qualification, assetId: input.id, assetVersion: input.asset.version,
      intent: input.intent, facts: input.asset.typedFacts!.facts.map(renderFact),
    }, null, 2), { flag: 'wx' })
  }
  return { files: 3, directory }
}
