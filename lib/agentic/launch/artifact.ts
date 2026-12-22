import { canonicalJson } from '../canonical'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { LaunchProposalSchema } from './types'
import type { AssetVersion } from '../domain'
export const LaunchArtifactSchema = z.object({ tenantId:z.string().uuid(), assetId:z.string().min(1), assetVersion:z.number().int().positive(),
  dossierDigest:z.string().regex(/^[a-f0-9]{64}$/), proposal:LaunchProposalSchema,
  // Openings only: the issuer wallet the operator recorded. Digest-bound, so review checks the same wallet.
  issuerWallet:z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional() }).strict()
export type LaunchArtifact = z.infer<typeof LaunchArtifactSchema>
export const digest = (value:unknown):string => createHash('sha256').update(canonicalJson(value)).digest('hex')
export const dossierDigest = (dossier:AssetVersion) => digest(dossier)
const root = () => { const directory=process.env.AGENTIC_LAUNCH_ARTIFACT_DIR; if(!directory || !path.isAbsolute(directory))throw Error('private_artifact_directory_required'); return directory }
/** Trusted operator storage, never a route upload. Digest binds package AND rationale to the task plan. */
export async function storeLaunchArtifact(input:LaunchArtifact) {
  const artifact=LaunchArtifactSchema.parse(input); const hash=digest(artifact)
  await mkdir(root(),{recursive:true,mode:0o700})
  await writeFile(path.join(root(),`${hash}.json`),JSON.stringify(artifact),{mode:0o600,flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error})
  return hash
}
export async function readLaunchArtifact(hash:string) {
  if (!/^[a-f0-9]{64}$/.test(hash))throw Error('invalid_digest')
  const bytes=await readFile(path.join(root(),`${hash}.json`),'utf8')
  if(bytes.length>64000)throw Error('artifact_too_large')
  const artifact=LaunchArtifactSchema.parse(JSON.parse(bytes))
  if(digest(artifact)!==hash)throw Error('artifact_digest_mismatch')
  return artifact
}
