import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Fork observations contain changing blocks, timings and transaction hashes.
 * Preserve the checked-in proof unless regeneration was explicitly requested.
 */
export async function writeEvidence(path: string, contents: string) {
  if (!/^(evals|docs)\/[\w./-]+$/.test(path) || path.split('/').includes('..')) {
    throw Error('invalid_evidence_path')
  }
  const destination =
    process.env.AGENTIC_WRITE_EVIDENCE === '1' ? path : join('tmp', 'agentic-evidence', path)
  await mkdir(dirname(destination), { recursive: true })
  await writeFile(destination, contents)
  return destination
}
