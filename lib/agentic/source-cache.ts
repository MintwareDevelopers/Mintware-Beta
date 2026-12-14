import { createHash } from 'node:crypto'
import { readFile, access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, relative, join } from 'node:path'
import manifest from '../../evals/agentic/sources.manifest.json'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
export const sourceEntries = manifest.sources
export const sourceCacheRoot = join(root, 'tmp/agentic-sources')
const entries = new Map(sourceEntries.map(entry => [entry.id, entry]))
export class SourceCacheMissing extends Error {
  constructor(id: string) { super(`SKIP: source cache missing: ${id}. Run node scripts/agentic/fetch-sources.mjs`); this.name = 'SourceCacheMissing' }
}
export function verifySourceBytes(bytes: Uint8Array, entry: { id: string; sha256: string; byteLength: number }) {
  if (bytes.length !== entry.byteLength || createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    throw Error(`source_cache_hash_mismatch:${entry.id}`)
  return bytes
}
/** Only manifest-listed files are redirected. A missing or changed capture never falls back to the network. */
export function readSourceFile(path: string | URL): Promise<Buffer>
export function readSourceFile(path: string | URL, encoding: 'utf8'): Promise<string>
export async function readSourceFile(path: string | URL, encoding?: 'utf8'): Promise<Buffer | string> {
  const absolute = path instanceof URL ? fileURLToPath(path) : resolve(path)
  const id = relative(root, absolute)
  const entry = entries.get(id)
  const bytes = entry ? await readCacheEntry(entry) : await readFile(absolute)
  return encoding ? bytes.toString(encoding) : bytes
}
export async function readCacheEntry(entry: { id: string; sha256: string; byteLength: number }, directory = sourceCacheRoot) {
  if (entry.id.startsWith('/') || entry.id.split('/').includes('..')) throw Error('invalid_source_cache_id')
  let bytes: Buffer
  try { bytes = await readFile(join(directory, entry.id)) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new SourceCacheMissing(entry.id)
    throw error
  }
  verifySourceBytes(bytes, entry)
  return bytes
}
export async function missingSources() {
  return (await Promise.all(sourceEntries.map(async entry =>
    await access(join(sourceCacheRoot, entry.id)).then(() => null, () => entry.id)))).filter((id): id is string => id !== null)
}
/** Development answer keys remain private; a public checkout can still compile and run other suites. */
export async function unavailableEvalInputs() {
  const privateInputs = ['evals/agentic/dossier/golden.json', 'evals/agentic/facts/golden.json', 'evals/agentic/facts/martelinvest-key.json']
  return [...await missingSources(), ...(await Promise.all(privateInputs.map(async id =>
    await access(join(root, id)).then(() => null, () => id)))).filter((id): id is string => id !== null)]
}
