#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
const { sourceEntries, sourceCacheRoot, readSourceFile, verifySourceBytes } = await tsImport('../../lib/agentic/source-cache.ts', import.meta.url)
const { extractSource } = await tsImport('../../lib/agentic/sources.ts', import.meta.url)
const { snapshotText } = await tsImport('../../lib/agentic/facts/spans.ts', import.meta.url)
const ordered = (keys, object) => Object.fromEntries(keys.map(key => [key, object[key]]))
const failures = []
// Raw captures first, then normalized documents, then recorded inputs. Never update a pinned hash.
for (const entry of [...sourceEntries].sort((a, b) => rank(a) - rank(b))) {
  try {
    try { await readSourceFile(entry.id); console.log(`Verified cache: ${entry.id}`); continue }
    catch (error) { if (error.name !== 'SourceCacheMissing') throw error }
    let bytes
    const recipe = entry.recipe
    if (!recipe) {
      const url = new URL(entry.url)
      if (url.protocol !== 'https:' || url.username || url.password) throw Error('https_source_required')
      const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000) })
      if (!response.ok) throw Error(`http_${response.status}`)
      const chunks = []; let length = 0
      for await (const chunk of response.body) {
        length += chunk.length
        if (length > 5000000) throw Error('source_too_large')
        chunks.push(chunk)
      }
      bytes = Buffer.concat(chunks)
    } else {
      let value
      if (recipe.kind === 'extract') {
        const extracted = await extractSource(await readSourceFile(recipe.raw),
          { sourceId: recipe.meta.sourceId, url: entry.url, fetchedAt: entry.fetchedAt }, recipe.raw.endsWith('.pdf') ? 'pdf' : 'html')
        value = ordered(recipe.keys, { ...extracted, ...recipe.meta })
      } else {
        const sources = await Promise.all(recipe.sources.map(async ref => ordered(ref.keys,
          { ...JSON.parse(await readSourceFile(ref.path, 'utf8')), ...ref.meta })))
        value = ordered(recipe.keys, { ...recipe.template, sources,
          snapshotTexts: sources.map((source, i) => ordered(recipe.snapshotKeys[i], { sourceId: source.sourceId, text: snapshotText(source) })) })
      }
      bytes = Buffer.from(JSON.stringify(value, null, 2) + (recipe.newline ? '\n' : ''))
    }
    verifySourceBytes(bytes, entry)
    const target = join(sourceCacheRoot, entry.id)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes, { flag: 'wx' })
    console.log(`Cached: ${entry.id}`)
  } catch (error) { failures.push(entry.id); console.error(`Unavailable: ${entry.id}: ${error.message}`) }
}
function rank(entry) { return !entry.recipe ? 0 : entry.recipe.kind === 'extract' ? 1 : 2 }
if (failures.length) { console.error(`${failures.length} pinned sources unavailable; dependent tests/evals explicitly skip missing cache. Changed bytes fail verification.`); process.exitCode = 1 }
