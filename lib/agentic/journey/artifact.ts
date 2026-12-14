import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { digest } from '../launch/artifact'
import type { JourneyPlan } from './prepare'
const root = () => {
  const dir = process.env.AGENTIC_JOURNEY_ARTIFACT_DIR
  if (!dir || !path.isAbsolute(dir)) throw Error('private_artifact_directory_required')
  return dir
}
/** Operator-only content-addressed storage; never accepts route uploads. */
export async function storeJourneyPlan(plan: JourneyPlan) {
  const hash = digest(plan)
  await mkdir(root(), { recursive: true, mode: 0o700 })
  await writeFile(path.join(root(), `${hash}.json`), JSON.stringify(plan), {
    flag: 'wx',
    mode: 0o600,
  }).catch((e) => {
    if (e.code !== 'EEXIST') throw e
  })
  return hash
}
export async function readJourneyPlan(hash: string): Promise<JourneyPlan> {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('invalid_digest')
  const bytes = await readFile(path.join(root(), `${hash}.json`), 'utf8')
  if (bytes.length > 64000) throw Error('artifact_too_large')
  const plan = JSON.parse(bytes) as JourneyPlan
  if (digest(plan) !== hash) throw Error('artifact_digest_mismatch')
  return plan
}
